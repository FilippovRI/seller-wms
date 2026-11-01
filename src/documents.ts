import { randomUUID } from "node:crypto";
import { scanBarcodes } from "./catalog.js";
import { resolveCompany } from "./companies.js";
import { allocateOwn, post, StockError, type Command } from "./domain/stock.js";
import type { Queryable } from "./db.js";
import { asJson, asObject, HttpError, requiredInt, requiredString } from "./http.js";
import {
  applyToDocument,
  createReceiptTask,
  loadState,
  receiptTaskText,
  ownItem,
  ownLocation,
  receivingLocation,
  reverseLedger,
  rollbackTaskShipment,
  warehouseTracksQuantity,
  transitWarehouseId,
} from "./store.js";

export const JOURNAL_TYPES = [
  "purchase_order",
  "receipt",
  "supplier_return",
  "transfer_order",
  "transfer",
  "inventory",
  "customer_order",
  "sale",
  "customer_return",
] as const;

export type JournalType = (typeof JOURNAL_TYPES)[number];

const NEXT: Partial<Record<JournalType, JournalType>> = {
  purchase_order: "receipt",
  receipt: "supplier_return",
  transfer_order: "transfer",
  customer_order: "sale",
  sale: "customer_return",
};

export interface GoodsLine {
  itemId: string;
  qty: number;
  locationId: string | null;
  targetLocationId: string | null;
  countedOnHand: number | null;
  markingCodes: string[];
}

export interface MarkLine {
  itemId: string;
  code: string;
}

export interface GoodsPayload {
  supplierId: string | null;
  warehouseId: string | null;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  externalRef: string | null;
  customerId: string | null;
  plannedReceiptDate: string | null;
  marks: MarkLine[];
  lines: GoodsLine[];
}

interface DocumentRow {
  id: string;
  type: string;
  status: string;
  number: number;
  payload: unknown;
  basis_document_id: string | null;
  basis_number: number | null;
  basis_type: string | null;
  responsible_user_id: string | null;
  responsible_login: string | null;
  company_id: string | null;
  company_name: string | null;
  created_at: string;
}

function isJournal(type: string): type is JournalType {
  return (JOURNAL_TYPES as readonly string[]).includes(type);
}

function optionalString(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, "Ожидалась строка");
  return value.trim();
}

function stringList(value: unknown): string[] {
  if (value === undefined || value === null || value === "") return [];
  if (!Array.isArray(value)) throw new HttpError(400, "Коды маркировки должны быть списком");
  return value.map((item, index) => requiredString(item, `Код ${index + 1}`));
}

function optionalDate(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, "Планируемая дата поступления указывается как ГГГГ-ММ-ДД");
  }
  return value;
}

function parseMarks(value: unknown): MarkLine[] {
  if (value === undefined || value === null || value === "") return [];
  if (!Array.isArray(value)) throw new HttpError(400, "Коды Честного знака должны быть таблицей");
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const row = asObject(raw);
    const code = requiredString(row.code, `Код Честного знака ${index + 1}`);
    if (seen.has(code)) throw new HttpError(400, `Код ${code} указан дважды`);
    seen.add(code);
    return { itemId: requiredString(row.itemId, `Товар кода ${index + 1}`), code };
  });
}

export function parsePayload(body: Record<string, unknown>, type: JournalType): GoodsPayload {
  if (!Array.isArray(body.lines) || body.lines.length === 0) throw new HttpError(400, "Нужна хотя бы одна строка");
  const lines = body.lines.map((raw) => {
    const line = asObject(raw);
    const counted =
      line.countedOnHand === undefined || line.countedOnHand === null || line.countedOnHand === ""
        ? null
        : requiredInt(line.countedOnHand, "Факт", true);
    const qty = type === "inventory" ? (counted ?? requiredInt(line.qty, "Количество", true)) : requiredInt(line.qty, "Количество", true);
    return {
      itemId: requiredString(line.itemId, "Товар"),
      qty,
      locationId: optionalString(line.locationId),
      targetLocationId: optionalString(line.targetLocationId),
      countedOnHand: type === "inventory" ? qty : counted,
      markingCodes: stringList(line.markingCodes),
    };
  });
  const marks = parseMarks(body.marks);
  const itemIds = new Set(lines.map((line) => line.itemId));
  for (const mark of marks) {
    if (!itemIds.has(mark.itemId)) throw new HttpError(400, "Код Честного знака относится к товару, которого нет в документе");
  }
  return {
    supplierId: optionalString(body.supplierId),
    warehouseId: optionalString(body.warehouseId),
    fromWarehouseId: optionalString(body.fromWarehouseId),
    toWarehouseId: optionalString(body.toWarehouseId),
    externalRef: optionalString(body.externalRef),
    customerId: optionalString(body.customerId),
    plannedReceiptDate: optionalDate(body.plannedReceiptDate),
    marks,
    lines,
  };
}

function markPools(marks: MarkLine[]) {
  const pools = new Map<string, string[]>();
  for (const mark of marks) {
    const bag = pools.get(mark.itemId) ?? [];
    bag.push(mark.code);
    pools.set(mark.itemId, bag);
  }
  return pools;
}

function assignCodes(payload: GoodsPayload, pools: Map<string, string[]>, line: GoodsLine, requiresMarking: boolean) {
  const codes = payload.marks.length ? (pools.get(line.itemId) ?? []).splice(0, line.qty) : line.markingCodes;
  if (requiresMarking && codes.length !== line.qty) {
    throw new HttpError(400, "Для маркированного товара нужен код Честного знака на каждую штуку");
  }
  if (payload.marks.length) line.markingCodes = codes;
  return requiresMarking ? codes : undefined;
}

function assertMarksUsed(pools: Map<string, string[]>, message: string) {
  if ([...pools.values()].some((left) => left.length > 0)) throw new HttpError(400, message);
}

function requireTrackedQty(tracked: boolean, lines: GoodsLine[]) {
  if (tracked && lines.some((line) => line.qty < 1)) {
    throw new HttpError(400, "При количественном учёте укажите количество");
  }
}

function commandWarehouse(command: Command): string | null {
  if (command.type === "warehouse_move") return command.lines[0]?.fromWarehouseId ?? null;
  if (command.type === "transfer_ship") return command.fromWarehouseId;
  if (command.type === "transfer_receive") return command.toWarehouseId;
  return command.warehouseId;
}

function present(row: DocumentRow) {
  return { ...row, payload: normalizePayload(asJson<Partial<GoodsPayload>>(row.payload)) };
}

function normalizePayload(payload: Partial<GoodsPayload>): GoodsPayload {
  return {
    supplierId: payload.supplierId ?? null,
    warehouseId: payload.warehouseId ?? null,
    fromWarehouseId: payload.fromWarehouseId ?? null,
    toWarehouseId: payload.toWarehouseId ?? null,
    externalRef: payload.externalRef ?? null,
    customerId: payload.customerId ?? null,
    plannedReceiptDate: payload.plannedReceiptDate ?? null,
    marks: (payload.marks ?? []).map((mark) => ({ itemId: mark.itemId, code: mark.code })),
    lines: (payload.lines ?? []).map((line) => ({
      itemId: line.itemId,
      qty: Number(line.qty ?? line.countedOnHand ?? 0),
      locationId: line.locationId ?? null,
      targetLocationId: line.targetLocationId ?? null,
      countedOnHand: line.countedOnHand === undefined || line.countedOnHand === null ? null : Number(line.countedOnHand),
      markingCodes: line.markingCodes ?? [],
    })),
  };
}

const documentSql = `SELECT d.id, d.type, d.status, d.number, d.payload, d.basis_document_id, d.created_at,
  d.responsible_user_id, u.login AS responsible_login,
  d.company_id, c.name AS company_name,
  b.number AS basis_number, b.type AS basis_type
  FROM documents d
  LEFT JOIN documents b ON b.id = d.basis_document_id
  LEFT JOIN users u ON u.id = d.responsible_user_id
  LEFT JOIN companies c ON c.id = d.company_id`;

export async function listDocuments(q: Queryable, orgId: string, type?: string) {
  if (type && !isJournal(type)) throw new HttpError(400, "Неизвестный журнал");
  const rows = type
    ? await q.query<DocumentRow>(
        `${documentSql} WHERE d.organization_id = $1 AND (d.type = $2 OR d.type = $3) ORDER BY d.number DESC`,
        [orgId, type, type === "sale" ? "shipment" : type],
      )
    : await q.query<DocumentRow>(`${documentSql} WHERE d.organization_id = $1 ORDER BY d.number DESC`, [orgId]);
  return { documents: await withTasks(q, orgId, rows.rows.map(present)) };
}

async function withTasks<T extends { id: string; type: string }>(q: Queryable, orgId: string, docs: T[]) {
  const ids = docs.filter((doc) => doc.type === "receipt").map((doc) => doc.id);
  const progress = new Map<string, string>();
  if (ids.length) {
    const rows = await q.query<{ document_id: string; status: string; action: string }>(
      `SELECT document_id, status, action FROM warehouse_tasks
       WHERE organization_id = $1 AND document_id IN (${ids.map((_, index) => `$${index + 2}`).join(",")})
       ORDER BY created_at`,
      [orgId, ...ids],
    );
    for (const row of rows.rows) progress.set(row.document_id, receiptTaskText(row.action, row.status));
  }
  return docs.map((doc) => (doc.type === "receipt" ? { ...doc, task: { total: 2, text: progress.get(doc.id) ?? "0/2" } } : doc));
}

export async function getDocument(q: Queryable, orgId: string, id: string) {
  const rows = await q.query<DocumentRow>(`${documentSql} WHERE d.organization_id = $1 AND d.id = $2`, [orgId, id]);
  const row = rows.rows[0];
  if (!row) throw new HttpError(404, "Документ не найден");
  const [doc] = await withTasks(q, orgId, [present(row)]);
  return doc!;
}

async function nextNumber(q: Queryable, orgId: string) {
  const numberRow = await q.query<{ n: number }>("SELECT COALESCE(MAX(number), 0) + 1 AS n FROM documents WHERE organization_id = $1", [
    orgId,
  ]);
  return Number(numberRow.rows[0]?.n ?? 1);
}

async function warehouseOf(q: Queryable, orgId: string, id: string, label: string) {
  const row = await q.query<{ id: string; type: "own" | "fulfillment" | "marketplace_fbo" | "transit" }>(
    "SELECT id, type FROM warehouses WHERE organization_id = $1 AND id = $2",
    [orgId, id],
  );
  const warehouse = row.rows[0];
  if (!warehouse) throw new HttpError(400, `${label} не найден`);
  return warehouse;
}

function qtyByItem(lines: GoodsLine[]) {
  const map = new Map<string, number>();
  for (const line of lines) map.set(line.itemId, (map.get(line.itemId) ?? 0) + line.qty);
  return map;
}

async function childQty(q: Queryable, orgId: string, basisId: string, childType: JournalType) {
  const rows = await q.query<{ payload: unknown }>(
    `SELECT payload FROM documents
     WHERE organization_id = $1 AND basis_document_id = $2 AND (type = $3 OR type = $4)
       AND status IN ('posted', 'in_transit', 'received')`,
    [orgId, basisId, childType, childType === "sale" ? "shipment" : childType],
  );
  const map = new Map<string, number>();
  for (const row of rows.rows) {
    for (const [itemId, qty] of qtyByItem(normalizePayload(asJson(row.payload)).lines)) {
      map.set(itemId, (map.get(itemId) ?? 0) + qty);
    }
  }
  return map;
}

function assertWithinBasis(source: GoodsLine[], used: Map<string, number>, next: GoodsLine[], message: string) {
  const cap = qtyByItem(source);
  for (const [itemId, qty] of qtyByItem(next)) {
    const left = (cap.get(itemId) ?? 0) - (used.get(itemId) ?? 0);
    if (qty > left) throw new HttpError(400, message);
  }
}

async function requireLines(q: Queryable, orgId: string, lines: GoodsLine[]) {
  for (const line of lines) await ownItem(q, orgId, line.itemId);
}

export async function createDraft(
  q: Queryable,
  orgId: string,
  type: string,
  body: Record<string, unknown>,
  userId: string,
  basisDocumentId?: string | null,
) {
  if (!isJournal(type)) throw new HttpError(400, "Неизвестный журнал");
  const payload = parsePayload(body, type);
  await requireLines(q, orgId, payload.lines);
  const companyId = await resolveCompany(q, orgId, body.companyId);
  const id = randomUUID();
  await q.query(
    `INSERT INTO documents (id, organization_id, type, status, number, payload, basis_document_id, responsible_user_id, company_id)
     VALUES ($1, $2, $3, 'draft', $4, $5::jsonb, $6, $7, $8)`,
    [id, orgId, type, await nextNumber(q, orgId), JSON.stringify(payload), basisDocumentId ?? null, userId, companyId],
  );
  return getDocument(q, orgId, id);
}

export async function updateDraft(q: Queryable, orgId: string, id: string, body: Record<string, unknown>) {
  const current = await getDocument(q, orgId, id);
  if (!isJournal(current.type)) throw new HttpError(400, "Этот документ не редактируется в журнале");
  if (current.status !== "draft") throw new HttpError(400, "Проведённый документ только для чтения");
  const payload = parsePayload(body, current.type);
  await requireLines(q, orgId, payload.lines);
  const companyId = await resolveCompany(q, orgId, body.companyId ?? current.company_id);
  await q.query("UPDATE documents SET payload = $1::jsonb, company_id = $2 WHERE organization_id = $3 AND id = $4", [
    JSON.stringify(payload),
    companyId,
    orgId,
    id,
  ]);
  return getDocument(q, orgId, id);
}

function sameKind(actual: string, expected: JournalType) {
  return actual === expected || (expected === "sale" && actual === "shipment");
}

async function basisDocument(q: Queryable, orgId: string, id: string | null, expected: JournalType) {
  if (!id) throw new HttpError(400, "Нужен документ-основание");
  const basis = await getDocument(q, orgId, id);
  if (!sameKind(basis.type, expected) || !["posted", "in_transit", "received"].includes(basis.status)) {
    throw new HttpError(400, "Основание не проведено или другого вида");
  }
  return basis;
}

export async function postDraft(q: Queryable, orgId: string, id: string) {
  const current = await getDocument(q, orgId, id);
  if (!isJournal(current.type)) throw new HttpError(400, "Этот документ не проводится из журнала");
  if (current.status !== "draft") throw new HttpError(400, "Документ уже проведён");
  if (!current.company_id) throw new HttpError(400, "Укажите организацию");
  const payload = current.payload;
  await requireLines(q, orgId, payload.lines);
  let taskId: string | null = null;
  let status = "posted";
  let command: Command | null = null;
  let externalId: string | null = null;
  let transitWarehouse: string | null = null;

  if (current.type === "purchase_order" || current.type === "transfer_order") {
    if (current.type === "purchase_order") {
      if (!payload.supplierId) throw new HttpError(400, "Укажите поставщика");
      if (!payload.warehouseId) throw new HttpError(400, "Укажите склад");
      const warehouse = await warehouseOf(q, orgId, payload.warehouseId, "Склад");
      if (warehouse.type !== "own") throw new HttpError(400, "Заказ поставщику относится к своему складу");
      requireTrackedQty(await warehouseTracksQuantity(q, warehouse.id), payload.lines);
    } else {
      if (!payload.fromWarehouseId || !payload.toWarehouseId) throw new HttpError(400, "Укажите склады перемещения");
      const from = await warehouseOf(q, orgId, payload.fromWarehouseId, "Склад отправления");
      const to = await warehouseOf(q, orgId, payload.toWarehouseId, "Склад назначения");
      if (from.type !== "own") throw new HttpError(400, "Перемещение начинается со своего склада");
      if (to.type === "transit") throw new HttpError(400, "Склад «в пути» выбирается автоматически");
      requireTrackedQty(await warehouseTracksQuantity(q, from.id), payload.lines);
      for (const line of payload.lines) {
        if (!line.locationId) throw new HttpError(400, "Укажите ячейку отправления");
        await ownLocation(q, line.locationId, from.id);
      }
    }
  } else if (current.type === "receipt") {
    if (!payload.warehouseId) throw new HttpError(400, "Укажите склад");
    const warehouse = await warehouseOf(q, orgId, payload.warehouseId, "Склад");
    if (warehouse.type !== "own") throw new HttpError(400, "Поступление принимается на свой склад");
    if (current.basis_document_id) {
      const basis = await basisDocument(q, orgId, current.basis_document_id, "purchase_order");
      const used = await childQty(q, orgId, basis.id, "receipt");
      assertWithinBasis(basis.payload.lines, used, payload.lines, "Нельзя принять больше, чем в заказе поставщику");
    }
    const receiving = await receivingLocation(q, warehouse.id);
    const commandLines = [];
    const taskSpecs = [];
    const tracked = await warehouseTracksQuantity(q, warehouse.id);
    requireTrackedQty(tracked, payload.lines);
    const pools = markPools(payload.marks);
    for (const line of payload.lines) {
      const item = await ownItem(q, orgId, line.itemId);
      const codes = assignCodes(payload, pools, line, item.requires_marking);
      commandLines.push({ itemId: line.itemId, qty: line.qty, markingCodes: codes });
      const target = line.targetLocationId ? await ownLocation(q, line.targetLocationId, warehouse.id) : null;
      taskSpecs.push({
        item,
        qty: line.qty,
        barcodes: await scanBarcodes(q, item.id, item.barcode),
        target: target ? { id: target.id, barcode: target.barcode } : null,
      });
    }
    assertMarksUsed(pools, "Кодов Честного знака больше, чем количество в поступлении");
    command = tracked ? { type: "receipt", warehouseId: warehouse.id, locationId: receiving.id, lines: commandLines } : null;
    taskId = await createReceiptTask(q, orgId, current.id, receiving, tracked, taskSpecs);
  } else if (current.type === "supplier_return") {
    const basis = await basisDocument(q, orgId, current.basis_document_id, "receipt");
    const used = await childQty(q, orgId, basis.id, "supplier_return");
    assertWithinBasis(basis.payload.lines, used, payload.lines, "Нельзя вернуть больше, чем поступило по этому поступлению");
    const warehouseId = payload.warehouseId ?? basis.payload.warehouseId;
    if (!warehouseId) throw new HttpError(400, "Укажите склад");
    const warehouse = await warehouseOf(q, orgId, warehouseId, "Склад");
    if (warehouse.type !== "own") throw new HttpError(400, "Возврат поставщику списывается со своего склада");
    requireTrackedQty(await warehouseTracksQuantity(q, warehouse.id), payload.lines);
    const stockLines = [];
    const pools = markPools(payload.marks);
    for (const line of payload.lines) {
      if (!line.locationId) throw new HttpError(400, "Укажите ячейку");
      await ownLocation(q, line.locationId, warehouse.id);
      const item = await ownItem(q, orgId, line.itemId);
      const codes = assignCodes(payload, pools, line, item.requires_marking);
      stockLines.push({
        itemId: line.itemId,
        locationId: line.locationId,
        qty: line.qty,
        markingCodes: codes,
      });
    }
    assertMarksUsed(pools, "Кодов Честного знака больше, чем количество в возврате");
    payload.warehouseId = warehouse.id;
    command = { type: "shipment", warehouseId: warehouse.id, consumeReservation: false, lines: stockLines };
  } else if (current.type === "transfer") {
    if (!payload.fromWarehouseId || !payload.toWarehouseId) throw new HttpError(400, "Укажите склады перемещения");
    const from = await warehouseOf(q, orgId, payload.fromWarehouseId, "Склад отправления");
    const to = await warehouseOf(q, orgId, payload.toWarehouseId, "Склад назначения");
    if (from.type !== "own") throw new HttpError(400, "Перемещение начинается со своего склада");
    requireTrackedQty(await warehouseTracksQuantity(q, from.id), payload.lines);
    if (current.basis_document_id) {
      const basis = await basisDocument(q, orgId, current.basis_document_id, "transfer_order");
      const used = await childQty(q, orgId, basis.id, "transfer");
      assertWithinBasis(basis.payload.lines, used, payload.lines, "Нельзя переместить больше, чем в заказе на перемещение");
    }
    if (to.type === "fulfillment" || to.type === "marketplace_fbo") {
      const transit = await transitWarehouseId(q, orgId);
      const stockLines = [];
      for (const line of payload.lines) {
        if (!line.locationId) throw new HttpError(400, "Укажите ячейку");
        await ownLocation(q, line.locationId, from.id);
        stockLines.push({ itemId: line.itemId, locationId: line.locationId, qty: line.qty });
      }
      status = "in_transit";
      externalId = payload.externalRef;
      transitWarehouse = transit;
      command = {
        type: "transfer_ship",
        documentId: current.id,
        fromWarehouseId: from.id,
        transitWarehouseId: transit,
        toWarehouseId: to.id,
        consumeReservation: false,
        lines: stockLines,
      };
    } else if (to.type === "own") {
      const receiving = await receivingLocation(q, to.id);
      const stockLines = [];
      for (const line of payload.lines) {
        if (!line.locationId) throw new HttpError(400, "Укажите ячейку");
        await ownLocation(q, line.locationId, from.id);
        const targetId = line.targetLocationId ?? receiving.id;
        await ownLocation(q, targetId, to.id);
        stockLines.push({
          itemId: line.itemId,
          fromWarehouseId: from.id,
          fromLocationId: line.locationId,
          toWarehouseId: to.id,
          toLocationId: targetId,
          qty: line.qty,
        });
      }
      command = { type: "warehouse_move", lines: stockLines };
    } else {
      throw new HttpError(400, "Неподходящий склад назначения");
    }
  } else if (current.type === "inventory") {
    if (!payload.warehouseId) throw new HttpError(400, "Укажите склад");
    const warehouse = await warehouseOf(q, orgId, payload.warehouseId, "Склад");
    if (warehouse.type !== "own") throw new HttpError(400, "Инвентаризация проводится на своём складе");
    const stockLines = [];
    for (const line of payload.lines) {
      if (!line.locationId) throw new HttpError(400, "Укажите ячейку");
      await ownLocation(q, line.locationId, warehouse.id);
      const counted = line.countedOnHand ?? line.qty;
      line.countedOnHand = counted;
      stockLines.push({ itemId: line.itemId, locationId: line.locationId, countedOnHand: counted });
    }
    command = { type: "inventory", warehouseId: warehouse.id, lines: stockLines };
  } else if (current.type === "customer_order") {
    if (!payload.warehouseId) throw new HttpError(400, "Укажите склад");
    const warehouse = await warehouseOf(q, orgId, payload.warehouseId, "Склад");
    if (warehouse.type !== "own") throw new HttpError(400, "Заказ клиента резервирует свой склад");
    const tracked = await warehouseTracksQuantity(q, warehouse.id);
    requireTrackedQty(tracked, payload.lines);
    if (!tracked) {
      command = null;
    } else {
    let state = await loadState(q, orgId);
    const allocated: GoodsLine[] = [];
    try {
      for (const line of payload.lines) {
        const parts = allocateOwn(state, warehouse.id, line.itemId, line.qty);
        const outcome = post(state, { type: "reservation", warehouseId: warehouse.id, lines: parts.map((part) => ({ itemId: line.itemId, ...part })) });
        state = outcome.state;
        for (const part of parts) {
          allocated.push({ ...line, locationId: part.locationId, qty: part.qty, markingCodes: [] });
        }
      }
    } catch (error) {
      if (error instanceof StockError) throw new HttpError(400, error.message);
      throw error;
    }
    payload.lines = allocated;
    command = {
      type: "reservation",
      warehouseId: warehouse.id,
      lines: allocated.map((line) => ({ itemId: line.itemId, locationId: line.locationId as string, qty: line.qty })),
    };
    }
  } else if (current.type === "sale") {
    const basis = await basisDocument(q, orgId, current.basis_document_id, "customer_order");
    const used = await childQty(q, orgId, basis.id, "sale");
    assertWithinBasis(basis.payload.lines, used, payload.lines, "Нельзя отгрузить больше, чем в заказе клиента");
    const warehouseId = payload.warehouseId ?? basis.payload.warehouseId;
    if (!warehouseId) throw new HttpError(400, "Укажите склад");
    requireTrackedQty(await warehouseTracksQuantity(q, warehouseId), payload.lines);
    const stockLines = [];
    const pools = markPools(payload.marks);
    for (const line of payload.lines) {
      if (!line.locationId) throw new HttpError(400, "Укажите ячейку резерва");
      await ownLocation(q, line.locationId, warehouseId);
      const item = await ownItem(q, orgId, line.itemId);
      const codes = assignCodes(payload, pools, line, item.requires_marking);
      stockLines.push({
        itemId: line.itemId,
        locationId: line.locationId,
        qty: line.qty,
        markingCodes: codes,
      });
    }
    assertMarksUsed(pools, "Кодов Честного знака больше, чем количество в реализации");
    payload.warehouseId = warehouseId;
    command = { type: "shipment", warehouseId, consumeReservation: true, lines: stockLines };
  } else if (current.type === "customer_return") {
    const basis = await basisDocument(q, orgId, current.basis_document_id, "sale");
    const used = await childQty(q, orgId, basis.id, "customer_return");
    assertWithinBasis(basis.payload.lines, used, payload.lines, "Нельзя вернуть больше, чем отгружено клиенту");
    const warehouseId = payload.warehouseId ?? basis.payload.warehouseId;
    if (!warehouseId) throw new HttpError(400, "Укажите склад");
    const warehouse = await warehouseOf(q, orgId, warehouseId, "Склад");
    if (warehouse.type !== "own") throw new HttpError(400, "Возврат клиента принимается на свой склад");
    requireTrackedQty(await warehouseTracksQuantity(q, warehouse.id), payload.lines);
    const receiving = await receivingLocation(q, warehouse.id);
    const commandLines = [];
    const pools = markPools(payload.marks);
    for (const line of payload.lines) {
      const item = await ownItem(q, orgId, line.itemId);
      const codes = assignCodes(payload, pools, line, item.requires_marking);
      commandLines.push({ itemId: line.itemId, qty: line.qty, markingCodes: codes });
    }
    assertMarksUsed(pools, "Кодов Честного знака больше, чем количество в возврате");
    payload.warehouseId = warehouse.id;
    command = { type: "receipt", warehouseId: warehouse.id, locationId: receiving.id, lines: commandLines };
  }

  if (command && !(await warehouseTracksQuantity(q, commandWarehouse(command) ?? ""))) command = null;
  const stored = { ...payload, transitWarehouseId: transitWarehouse };
  await applyToDocument(q, orgId, {
    id: current.id,
    status,
    payload: stored,
    externalId,
    command,
  });
  const document = await getDocument(q, orgId, id);
  return { ...document, taskId };
}

export async function deriveDraft(q: Queryable, orgId: string, id: string, userId: string) {
  const source = await getDocument(q, orgId, id);
  const kind = source.type === "shipment" ? "sale" : source.type;
  if (!isJournal(kind)) throw new HttpError(400, "Из этого документа нельзя создать следующий");
  const next = NEXT[kind];
  if (!next) throw new HttpError(400, "У этого журнала нет следующего документа");
  if (!["posted", "in_transit", "received"].includes(source.status)) throw new HttpError(400, "Сначала проведите документ-основание");
  const used = await childQty(q, orgId, source.id, next);
  const lines: GoodsLine[] = [];
  for (const [itemId, qty] of qtyByItem(source.payload.lines)) {
    const left = qty - (used.get(itemId) ?? 0);
    if (left <= 0) continue;
    const sample = source.payload.lines.find((line) => line.itemId === itemId);
    lines.push({
      itemId,
      qty: left,
      locationId: sample?.locationId ?? null,
      targetLocationId: null,
      countedOnHand: null,
      markingCodes: [],
    });
  }
  if (lines.length === 0) throw new HttpError(400, "По этому основанию уже всё оформлено");
  if (next === "supplier_return") {
    const warehouseId = source.payload.warehouseId;
    if (!warehouseId) throw new HttpError(400, "У поступления не указан склад");
    const receiving = await receivingLocation(q, warehouseId);
    for (const line of lines) line.locationId = line.locationId ?? receiving.id;
  }
  if (next === "customer_return") {
    for (const line of lines) line.locationId = null;
  }
  if (next === "sale") {
    const leftByItem = new Map<string, number>();
    for (const [itemId, qty] of qtyByItem(source.payload.lines)) leftByItem.set(itemId, qty - (used.get(itemId) ?? 0));
    const trimmed: GoodsLine[] = [];
    for (const line of source.payload.lines) {
      const left = leftByItem.get(line.itemId) ?? 0;
      if (left <= 0 || !line.locationId) continue;
      const take = Math.min(line.qty, left);
      trimmed.push({ ...line, qty: take, targetLocationId: null, countedOnHand: null, markingCodes: [] });
      leftByItem.set(line.itemId, left - take);
    }
    if (trimmed.length === 0) throw new HttpError(400, "По этому основанию уже всё оформлено");
    lines.splice(0, lines.length, ...trimmed);
  }
  const payload: GoodsPayload = {
    supplierId: source.payload.supplierId,
    warehouseId: source.payload.warehouseId,
    fromWarehouseId: source.payload.fromWarehouseId,
    toWarehouseId: source.payload.toWarehouseId,
    externalRef: source.payload.externalRef,
    customerId: source.payload.customerId,
    plannedReceiptDate: source.type === "purchase_order" ? source.payload.plannedReceiptDate : null,
    marks: [],
    lines,
  };
  const createdId = randomUUID();
  await q.query(
    `INSERT INTO documents (id, organization_id, type, status, number, payload, basis_document_id, responsible_user_id, company_id)
     VALUES ($1, $2, $3, 'draft', $4, $5::jsonb, $6, $7, $8)`,
    [createdId, orgId, next, await nextNumber(q, orgId), JSON.stringify(payload), source.id, userId, source.company_id],
  );
  return getDocument(q, orgId, createdId);
}

const docTitle: Record<string, string> = {
  purchase_order: "Заказ поставщику",
  receipt: "Поступление",
  supplier_return: "Возврат поставщику",
  transfer_order: "Заказ на перемещение",
  transfer: "Перемещение",
  inventory: "Инвентаризация",
  customer_order: "Заказ клиента",
  sale: "Реализация",
  shipment: "Реализация",
  customer_return: "Возврат клиента",
};

function linkLabel(type: string, number: number) {
  return `${docTitle[type] ?? type} № ${number}`;
}

async function childDocuments(q: Queryable, orgId: string, id: string) {
  const rows = await q.query<{ id: string; type: string; number: number; status: string }>(
    `SELECT id, type, number, status FROM documents
     WHERE organization_id = $1 AND basis_document_id = $2
     ORDER BY number`,
    [orgId, id],
  );
  return rows.rows;
}

export async function documentLinks(q: Queryable, orgId: string, id: string) {
  const current = await getDocument(q, orgId, id);
  const basis: Array<{ id: string; type: string; number: number; status: string }> = [];
  const seen = new Set<string>([current.id]);
  let cursor = current.basis_document_id;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = await getDocument(q, orgId, cursor);
    basis.unshift({ id: parent.id, type: parent.type, number: parent.number, status: parent.status });
    cursor = parent.basis_document_id;
  }
  const children = await childDocuments(q, orgId, id);
  return {
    current: { id: current.id, type: current.type, number: current.number, status: current.status },
    basis,
    children,
  };
}

async function rewindMarks(q: Queryable, orgId: string, type: string, payload: GoodsPayload) {
  const incoming = type === "receipt" || type === "customer_return";
  const outgoing = type === "sale" || type === "shipment" || type === "supplier_return" || type === "transfer";
  if (!incoming && !outgoing) return;
  const codes = payload.marks.length
    ? payload.marks.map((mark) => ({ itemId: mark.itemId, code: mark.code }))
    : payload.lines.flatMap((line) => line.markingCodes.map((code) => ({ itemId: line.itemId, code })));
  for (const mark of codes) {
    const found = await q.query<{ status: string }>(
      "SELECT status FROM marking_codes WHERE organization_id = $1 AND code = $2",
      [orgId, mark.code],
    );
    const status = found.rows[0]?.status;
    if (incoming) {
      if (status !== "in_stock") throw new HttpError(400, `Нельзя распровести: код ${mark.code} уже выбыл`);
      await q.query("DELETE FROM marking_codes WHERE organization_id = $1 AND code = $2", [orgId, mark.code]);
    } else if (status !== "shipped") {
      throw new HttpError(400, `Нельзя распровести: код ${mark.code} не числится отгруженным`);
    } else {
      await q.query("UPDATE marking_codes SET status = 'in_stock' WHERE organization_id = $1 AND code = $2", [orgId, mark.code]);
    }
  }
}

export async function unpostDocument(q: Queryable, orgId: string, id: string) {
  const current = await getDocument(q, orgId, id);
  const kind = current.type === "shipment" ? "sale" : current.type;
  if (!isJournal(kind)) throw new HttpError(400, "Этот документ не распроводится из журнала");
  if (!["posted", "in_transit", "received"].includes(current.status)) throw new HttpError(400, "Документ не проведён");
  const children = await childDocuments(q, orgId, id);
  const blocking = children.filter((row) => row.status !== "draft");
  if (blocking.length) {
    throw new HttpError(400, `Нельзя распровести: есть проведённые подчинённые документы (${blocking.map((row) => linkLabel(row.type, row.number)).join(", ")})`);
  }
  const reserved = await q.query(
    `SELECT external_id FROM marketplace_orders
     WHERE organization_id = $1 AND reservation_document_id = $2 AND status NOT IN ('cancelled', 'rejected')`,
    [orgId, id],
  );
  if (reserved.rows.length) throw new HttpError(400, "Нельзя распровести: по документу ещё висит заказ площадки");
  const raw = asJson<{ taskId?: string; orderId?: string; supplyId?: string; lines?: Array<{ itemId: string; qty: number; locationId?: string | null }> }>(
    (await q.query<{ payload: unknown }>("SELECT payload FROM documents WHERE organization_id = $1 AND id = $2", [orgId, id])).rows[0]?.payload,
  );
  const fromTask = Boolean(raw.taskId) && ["sale", "shipment", "transfer", "inventory"].includes(current.type);
  const tasks = await q.query<{ id: string }>("SELECT id FROM warehouse_tasks WHERE organization_id = $1 AND document_id = $2", [orgId, id]);
  for (const task of tasks.rows) {
    const placements = await q.query<{ id: string }>(
      "SELECT id FROM documents WHERE organization_id = $1 AND type = 'placement' AND payload->>'taskId' = $2 ORDER BY number DESC",
      [orgId, task.id],
    );
    for (const row of placements.rows) {
      await reverseLedger(q, orgId, row.id);
      await q.query("DELETE FROM documents WHERE organization_id = $1 AND id = $2", [orgId, row.id]);
    }
  }
  if (current.type === "transfer" && current.status === "received") {
    const receives = await q.query<{ id: string; payload: unknown }>(
      "SELECT id, payload FROM documents WHERE organization_id = $1 AND type = 'transfer_receive'",
      [orgId],
    );
    for (const row of receives.rows) {
      const payload = asJson<{ transferId?: string }>(row.payload);
      if (payload.transferId !== current.id) continue;
      await reverseLedger(q, orgId, row.id);
      await q.query("DELETE FROM documents WHERE organization_id = $1 AND id = $2", [orgId, row.id]);
    }
  }
  await rewindMarks(q, orgId, current.type, current.payload);
  await reverseLedger(q, orgId, current.id);
  if (fromTask) {
    if (current.type !== "inventory") await rollbackTaskShipment(q, orgId, id, raw);
    await q.query("DELETE FROM documents WHERE organization_id = $1 AND id = $2", [orgId, id]);
    return { ...current, status: "deleted", deleted: true };
  }
  await q.query(
    "UPDATE warehouse_tasks SET status = 'cancelled' WHERE organization_id = $1 AND document_id = $2 AND status <> 'cancelled'",
    [orgId, id],
  );
  await q.query("UPDATE documents SET status = 'draft' WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return getDocument(q, orgId, id);
}

export async function deleteDocument(q: Queryable, orgId: string, id: string) {
  const current = await getDocument(q, orgId, id);
  const kind = current.type === "shipment" ? "sale" : current.type;
  if (!isJournal(kind)) throw new HttpError(400, "Этот документ не удаляется из журнала");
  if (current.status !== "draft") throw new HttpError(400, "Сначала распроведите документ");
  const children = await childDocuments(q, orgId, id);
  if (children.length) {
    throw new HttpError(400, `Нельзя удалить: есть подчинённые документы (${children.map((row) => linkLabel(row.type, row.number)).join(", ")}). Сначала удалите их.`);
  }
  const reserved = await q.query(
    "SELECT 1 FROM marketplace_orders WHERE organization_id = $1 AND reservation_document_id = $2 LIMIT 1",
    [orgId, id],
  );
  if (reserved.rows.length) throw new HttpError(400, "Нельзя удалить: документ связан с заказом площадки");
  const ledger = await q.query("SELECT 1 FROM ledger_entries WHERE organization_id = $1 AND document_id = $2 LIMIT 1", [orgId, id]);
  if (ledger.rows.length) throw new HttpError(400, "Сначала распроведите документ");
  await q.query("DELETE FROM warehouse_tasks WHERE organization_id = $1 AND document_id = $2", [orgId, id]);
  await q.query("DELETE FROM documents WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return { ok: true };
}
