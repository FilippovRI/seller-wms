import { randomUUID } from "node:crypto";
import {
  allocateOwn,
  fbsAvailable,
  post,
  StockError,
  type Command,
  type LedgerLine,
  type MarkingChange,
  type StockState,
} from "./domain/stock.js";
import { resolveSaleCode, scanBarcodes } from "./catalog.js";
import { validateScan } from "./domain/offline-queue.js";
import { SENTINEL } from "./ids.js";
import { asJson, HttpError } from "./http.js";
import type { Queryable } from "./db.js";
import { pullLiveOrders, pushLiveStock } from "./connectors/live.js";
import { buildOzonStockBody, buildWbStockBody, buildYmStockBody, type RemoteOrder } from "./connectors/payloads.js";

export interface TaskLine {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  barcode: string;
  barcodes?: string[];
  locationId: string;
  locationBarcode: string;
  fromLocationId?: string;
  qty: number;
  confirmedQty: number;
  requiresMarking: boolean;
  closed?: boolean;
}

export interface TaskPayload {
  orderId?: string;
  supplyId?: string;
  toWarehouseId?: string;
  transitWarehouseId?: string;
  lines: TaskLine[];
  nextLines?: TaskLine[];
  quantityAccounting?: boolean;
}

const empty = SENTINEL;

function loc(id: string | null | undefined): string {
  return id ?? empty;
}

export async function loadState(q: Queryable, orgId: string, lock = true): Promise<StockState> {
  const warehouses = await q.query<{ id: string; type: StockState["warehouses"][number]["type"] }>(
    "SELECT id, type FROM warehouses WHERE organization_id = $1",
    [orgId],
  );
  const balances = await q.query(
    `SELECT warehouse_id, location_id, item_id, ref_document_id, on_hand, reserved, defect
     FROM balances WHERE organization_id = $1${lock ? " FOR UPDATE" : ""}`,
    [orgId],
  );
  const marking = await q.query<{ code: string; item_id: string; status: "in_stock" | "shipped" }>(
    "SELECT code, item_id, status FROM marking_codes WHERE organization_id = $1",
    [orgId],
  );
  return {
    warehouses: warehouses.rows.map((row) => ({ id: row.id, type: row.type })),
    balances: balances.rows.map((row) => ({
      warehouseId: row.warehouse_id,
      locationId: row.location_id === empty ? null : row.location_id,
      itemId: row.item_id,
      refDocumentId: row.ref_document_id === empty ? null : row.ref_document_id,
      onHand: Number(row.on_hand),
      reserved: Number(row.reserved),
      defect: Number(row.defect),
    })),
    markingCodes: marking.rows.map((row) => ({ code: row.code, itemId: row.item_id, status: row.status })),
  };
}

async function persist(
  q: Queryable,
  orgId: string,
  documentId: string,
  lines: LedgerLine[],
  markingChanges: MarkingChange[],
): Promise<void> {
  for (const line of lines) {
    await q.query(
      `INSERT INTO ledger_entries (
        id, organization_id, document_id, item_id, warehouse_id, location_id, ref_document_id,
        on_hand_delta, reserved_delta, defect_delta
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        randomUUID(),
        orgId,
        documentId,
        line.itemId,
        line.warehouseId,
        loc(line.locationId),
        loc(line.refDocumentId),
        line.onHandDelta,
        line.reservedDelta,
        line.defectDelta,
      ],
    );
    const locationId = loc(line.locationId);
    const refDocumentId = loc(line.refDocumentId);
    const key = [orgId, line.warehouseId, locationId, line.itemId, refDocumentId];
    const existing = await q.query(
      `SELECT on_hand FROM balances
       WHERE organization_id = $1 AND warehouse_id = $2 AND location_id = $3 AND item_id = $4 AND ref_document_id = $5`,
      key,
    );
    if (existing.rows.length === 0) {
      await q.query(
        `INSERT INTO balances (
          organization_id, warehouse_id, location_id, item_id, ref_document_id, on_hand, reserved, defect
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [...key, line.onHandDelta, line.reservedDelta, line.defectDelta],
      );
    } else {
      await q.query(
        `UPDATE balances
         SET on_hand = on_hand + $6, reserved = reserved + $7, defect = defect + $8
         WHERE organization_id = $1 AND warehouse_id = $2 AND location_id = $3 AND item_id = $4 AND ref_document_id = $5`,
        [...key, line.onHandDelta, line.reservedDelta, line.defectDelta],
      );
    }
  }
  for (const change of markingChanges) {
    if (change.status === "in_stock") {
      await q.query(
        "INSERT INTO marking_codes (organization_id, code, item_id, status) VALUES ($1, $2, $3, 'in_stock')",
        [orgId, change.code, change.itemId],
      );
    } else {
      await q.query("UPDATE marking_codes SET status = 'shipped' WHERE organization_id = $1 AND code = $2", [
        orgId,
        change.code,
      ]);
    }
  }
}

export async function saveDocument(
  q: Queryable,
  orgId: string,
  spec: {
    id?: string;
    type: string;
    status: string;
    payload: unknown;
    externalId?: string | null;
    basisDocumentId?: string | null;
    responsibleUserId?: string | null;
    command: Command | null;
  },
): Promise<{ id: string; number: number }> {
  let outcome: { lines: Parameters<typeof persist>[3]; markingChanges: Parameters<typeof persist>[4] } | null = null;
  if (spec.command) {
    const state = await loadState(q, orgId);
    try {
      outcome = post(state, spec.command);
    } catch (error) {
      if (error instanceof StockError) throw new HttpError(400, error.message);
      throw error;
    }
  }
  const id = spec.id ?? randomUUID();
  const numberRow = await q.query<{ n: number }>(
    "SELECT COALESCE(MAX(number), 0) + 1 AS n FROM documents WHERE organization_id = $1",
    [orgId],
  );
  const number = Number(numberRow.rows[0]?.n ?? 1);
  await q.query(
    `INSERT INTO documents (id, organization_id, type, status, number, payload, external_id, basis_document_id, responsible_user_id, company_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, (SELECT id FROM companies WHERE organization_id = $2 AND is_primary = true LIMIT 1))`,
    [id, orgId, spec.type, spec.status, number, JSON.stringify(spec.payload), spec.externalId ?? null, spec.basisDocumentId ?? null, spec.responsibleUserId ?? null],
  );
  if (outcome) await persist(q, orgId, id, outcome.lines, outcome.markingChanges);
  return { id, number };
}

export async function applyToDocument(
  q: Queryable,
  orgId: string,
  spec: { id: string; status: string; payload: unknown; externalId?: string | null; command: Command | null },
): Promise<void> {
  if (spec.command) {
    const state = await loadState(q, orgId);
    let outcome;
    try {
      outcome = post(state, spec.command);
    } catch (error) {
      if (error instanceof StockError) throw new HttpError(400, error.message);
      throw error;
    }
    await persist(q, orgId, spec.id, outcome.lines, outcome.markingChanges);
  }
  await q.query(
    `UPDATE documents
     SET status = $1, payload = $2::jsonb, external_id = COALESCE($3, external_id)
     WHERE organization_id = $4 AND id = $5`,
    [spec.status, JSON.stringify(spec.payload), spec.externalId ?? null, orgId, spec.id],
  );
}

export async function transitWarehouseId(q: Queryable, orgId: string): Promise<string> {
  const row = await q.query<{ id: string }>(
    "SELECT id FROM warehouses WHERE organization_id = $1 AND type = 'transit' LIMIT 1",
    [orgId],
  );
  if (!row.rows[0]) throw new HttpError(400, "Склад «в пути» не заведён");
  return row.rows[0].id;
}

export async function ownItem(q: Queryable, orgId: string, itemId: string) {
  const row = await q.query(
    "SELECT id, sku, name, barcode, requires_marking FROM items WHERE organization_id = $1 AND id = $2",
    [orgId, itemId],
  );
  if (!row.rows[0]) throw new HttpError(400, "Товар не найден");
  return row.rows[0] as {
    id: string;
    sku: string;
    name: string;
    barcode: string;
    requires_marking: boolean;
  };
}

export async function ownLocation(q: Queryable, locationId: string, warehouseId?: string) {
  const row = await q.query("SELECT id, warehouse_id, code, barcode, kind FROM locations WHERE id = $1", [locationId]);
  const location = row.rows[0] as { id: string; warehouse_id: string; code: string; barcode: string; kind: string } | undefined;
  if (!location || (warehouseId && location.warehouse_id !== warehouseId)) {
    throw new HttpError(400, "Ячейка не принадлежит складу");
  }
  return location;
}

export async function warehouseTracksQuantity(q: Queryable, warehouseId: string): Promise<boolean> {
  const row = await q.query<{ quantity_accounting: boolean | number | null }>(
    "SELECT quantity_accounting FROM warehouses WHERE id = $1",
    [warehouseId],
  );
  const value = row.rows[0]?.quantity_accounting;
  return value !== false && value !== 0;
}

export async function receivingLocation(q: Queryable, warehouseId: string) {
  const row = await q.query(
    "SELECT id, barcode, code FROM locations WHERE warehouse_id = $1 AND kind = 'receiving' ORDER BY code LIMIT 1",
    [warehouseId],
  );
  if (!row.rows[0]) throw new HttpError(400, "На складе нет ячейки приёмки");
  return row.rows[0] as { id: string; barcode: string; code: string };
}

export async function createTask(
  q: Queryable,
  orgId: string,
  spec: { type: "putaway" | "pick" | "count"; action: string; payload: TaskPayload; documentId?: string | null },
): Promise<string> {
  const id = randomUUID();
  await q.query(
    `INSERT INTO warehouse_tasks (id, organization_id, type, status, action, payload, document_id)
     VALUES ($1, $2, $3, 'open', $4, $5::jsonb, $6)`,
    [id, orgId, spec.type, spec.action, JSON.stringify(spec.payload), spec.documentId ?? null],
  );
  return id;
}

export async function createReceiptTask(
  q: Queryable,
  orgId: string,
  documentId: string,
  receiving: { id: string; barcode: string },
  quantityAccounting: boolean,
  lines: Array<{
    item: { id: string; sku: string; name: string; barcode: string; requires_marking: boolean };
    qty: number;
    barcodes: string[];
    target: { id: string; barcode: string } | null;
  }>,
): Promise<string> {
  const countLines: TaskLine[] = [];
  const placementLines: TaskLine[] = [];
  for (const line of lines) {
    const base = {
      itemId: line.item.id,
      sku: line.item.sku,
      itemName: line.item.name,
      barcode: line.item.barcode,
      barcodes: line.barcodes,
      qty: line.qty,
      confirmedQty: 0,
      requiresMarking: line.item.requires_marking,
    };
    countLines.push({
      ...base,
      id: randomUUID(),
      locationId: receiving.id,
      locationBarcode: receiving.barcode,
    });
    placementLines.push({
      ...base,
      id: randomUUID(),
      requiresMarking: false,
      locationId: line.target?.id ?? "",
      locationBarcode: line.target?.barcode ?? "",
      fromLocationId: receiving.id,
    });
  }
  return createTask(q, orgId, {
    type: "putaway",
    action: "count",
    documentId,
    payload: { lines: countLines, nextLines: placementLines, quantityAccounting },
  });
}

export function receiptTaskText(action: string, status: string) {
  if (status === "done") return "Размещение 2/2";
  if (action === "placement") return "Подсчёт 1/2";
  return "0/2";
}

export async function reverseLedger(q: Queryable, orgId: string, documentId: string): Promise<void> {
  const rows = await q.query<{
    warehouse_id: string;
    location_id: string;
    item_id: string;
    ref_document_id: string;
    on_hand_delta: number;
    reserved_delta: number;
    defect_delta: number;
  }>(
    `SELECT warehouse_id, location_id, item_id, ref_document_id, on_hand_delta, reserved_delta, defect_delta
     FROM ledger_entries WHERE organization_id = $1 AND document_id = $2`,
    [orgId, documentId],
  );
  const folded = new Map<string, { warehouseId: string; locationId: string; itemId: string; refDocumentId: string; onHand: number; reserved: number; defect: number }>();
  for (const line of rows.rows) {
    const key = [line.warehouse_id, line.location_id, line.item_id, line.ref_document_id].join("|");
    const current = folded.get(key) ?? {
      warehouseId: line.warehouse_id,
      locationId: line.location_id,
      itemId: line.item_id,
      refDocumentId: line.ref_document_id,
      onHand: 0,
      reserved: 0,
      defect: 0,
    };
    current.onHand += Number(line.on_hand_delta);
    current.reserved += Number(line.reserved_delta);
    current.defect += Number(line.defect_delta);
    folded.set(key, current);
  }
  for (const line of folded.values()) {
    const key = [orgId, line.warehouseId, line.locationId, line.itemId, line.refDocumentId];
    const existing = await q.query<{ on_hand: number; reserved: number; defect: number }>(
      `SELECT on_hand, reserved, defect FROM balances
       WHERE organization_id = $1 AND warehouse_id = $2 AND location_id = $3 AND item_id = $4 AND ref_document_id = $5`,
      key,
    );
    const row = existing.rows[0];
    const onHand = Number(row?.on_hand ?? 0) - line.onHand;
    const reserved = Number(row?.reserved ?? 0) - line.reserved;
    const defect = Number(row?.defect ?? 0) - line.defect;
    if (!row || onHand < 0 || reserved < 0 || defect < 0 || onHand < reserved + defect) {
      throw new HttpError(400, "Нельзя распровести: товар уже списан, перемещён или отгружен другим документом");
    }
    if (onHand === 0 && reserved === 0 && defect === 0) {
      await q.query(
        `DELETE FROM balances
         WHERE organization_id = $1 AND warehouse_id = $2 AND location_id = $3 AND item_id = $4 AND ref_document_id = $5`,
        key,
      );
    } else {
      await q.query(
        `UPDATE balances SET on_hand = $6, reserved = $7, defect = $8
         WHERE organization_id = $1 AND warehouse_id = $2 AND location_id = $3 AND item_id = $4 AND ref_document_id = $5`,
        [...key, onHand, reserved, defect],
      );
    }
  }
  await q.query("DELETE FROM ledger_entries WHERE organization_id = $1 AND document_id = $2", [orgId, documentId]);
}

function scanMode(action: string): "source" | "target" | "count" {
  if (action === "placement") return "target";
  if (action === "inventory" || action === "count") return "count";
  return "source";
}

export async function confirmTask(
  q: Queryable,
  orgId: string,
  taskId: string,
  scan: { lineId: string; locationBarcode: string; itemBarcode: string; qty: number; markingCodes?: string[] },
  userId?: string | null,
): Promise<{ taskId: string; documentId: string | null; status: string }> {
  const found = await q.query("SELECT id, status, action, payload FROM warehouse_tasks WHERE organization_id = $1 AND id = $2 FOR UPDATE", [
    orgId,
    taskId,
  ]);
  const task = found.rows[0] as { id: string; status: string; action: string; payload: unknown } | undefined;
  if (!task) throw new HttpError(404, "Задание не найдено");
  if (task.status !== "open") throw new HttpError(400, "Задание уже закрыто");
  const payload = asJson<TaskPayload>(task.payload);
  const line = payload.lines.find((item) => item.id === scan.lineId);
  if (!line) throw new HttpError(400, "Строка задания не найдена");
  if (task.action === "placement" && !line.locationBarcode) {
    const found = await q.query<{ id: string; barcode: string; kind: string }>(
      `SELECT l.id, l.barcode, l.kind FROM locations l
       JOIN warehouses w ON w.id = l.warehouse_id
       WHERE w.organization_id = $1 AND l.barcode = $2`,
      [orgId, scan.locationBarcode.trim()],
    );
    const cell = found.rows[0];
    if (!cell || cell.kind === "receiving") throw new HttpError(400, "Для размещения укажите ячейку хранения");
    line.locationId = cell.id;
    line.locationBarcode = cell.barcode;
  }
  const problem = validateScan(line, scan, scanMode(task.action));
  if (problem) throw new HttpError(400, problem);

  let documentId: string | null = null;
  let action = task.action;
  let switched = false;
  if (task.action === "count") {
    line.confirmedQty = scan.qty;
    line.closed = true;
    if (payload.lines.every((item) => item.closed)) {
      const next = payload.nextLines ?? [];
      payload.nextLines = undefined;
      if (next.length) {
        payload.lines = next;
        action = "placement";
        switched = true;
      }
    }
  } else if (task.action === "inventory") {
    const saved = await saveDocument(q, orgId, {
      type: "inventory",
      status: "posted",
      responsibleUserId: userId,
      payload: { taskId, itemId: line.itemId, locationId: line.locationId, countedOnHand: scan.qty },
      command: {
        type: "inventory",
        warehouseId: (await ownLocation(q, line.locationId)).warehouse_id,
        lines: [{ itemId: line.itemId, locationId: line.locationId, countedOnHand: scan.qty }],
      },
    });
    documentId = saved.id;
    line.closed = true;
    line.confirmedQty = line.qty;
  } else if (task.action === "placement" && payload.quantityAccounting === false) {
    line.confirmedQty = line.qty;
    line.closed = true;
  } else if (task.action === "placement") {
    const source = line.fromLocationId;
    if (!source) throw new HttpError(400, "В задании нет ячейки источника");
    const saved = await saveDocument(q, orgId, {
      type: "placement",
      status: "posted",
      responsibleUserId: userId,
      payload: { taskId, itemId: line.itemId, fromLocationId: source, toLocationId: line.locationId, qty: scan.qty },
      command: {
        type: "placement",
        warehouseId: (await ownLocation(q, line.locationId)).warehouse_id,
        lines: [{ itemId: line.itemId, fromLocationId: source, toLocationId: line.locationId, qty: scan.qty }],
      },
    });
    documentId = saved.id;
    line.confirmedQty += scan.qty;
  } else if (task.action === "shipment") {
    let basisDocumentId: string | null = null;
    if (payload.orderId) {
      const order = await q.query<{ reservation_document_id: string | null }>(
        "SELECT reservation_document_id FROM marketplace_orders WHERE id = $1",
        [payload.orderId],
      );
      basisDocumentId = order.rows[0]?.reservation_document_id ?? null;
    }
    const saved = await saveDocument(q, orgId, {
      type: "sale",
      status: "posted",
      basisDocumentId,
      responsibleUserId: userId,
      payload: { taskId, orderId: payload.orderId, warehouseId: (await ownLocation(q, line.locationId)).warehouse_id, lines: [{ itemId: line.itemId, qty: scan.qty, locationId: line.locationId, markingCodes: scan.markingCodes ?? [] }] },
      command: {
        type: "shipment",
        warehouseId: (await ownLocation(q, line.locationId)).warehouse_id,
        consumeReservation: true,
        lines: [{
          itemId: line.itemId,
          locationId: line.locationId,
          qty: scan.qty,
          markingCodes: scan.markingCodes?.length ? scan.markingCodes : undefined,
        }],
      },
    });
    documentId = saved.id;
    line.confirmedQty += scan.qty;
    if (payload.orderId) await addShipped(q, payload.orderId, line.itemId, line.locationId, scan.qty);
  } else if (task.action === "transfer_ship") {
    if (!payload.toWarehouseId || !payload.supplyId) {
      throw new HttpError(400, "В задании поставки не хватает склада назначения");
    }
    const fromWarehouseId = (await ownLocation(q, line.locationId)).warehouse_id;
    const saved = await shipToExternal(q, orgId, {
      fromWarehouseId,
      extra: { taskId, supplyId: payload.supplyId, fromWarehouseId },
      toWarehouseId: payload.toWarehouseId,
      responsibleUserId: userId,
      consumeReservation: true,
      lines: [{
        itemId: line.itemId,
        locationId: line.locationId,
        qty: scan.qty,
        markingCodes: scan.markingCodes?.length ? scan.markingCodes : undefined,
      }],
    });
    documentId = saved.id;
    await q.query("INSERT INTO fbo_supply_transfers (supply_id, document_id) VALUES ($1, $2)", [payload.supplyId, saved.id]);
    await q.query(
      `UPDATE fbo_supply_lines SET shipped_qty = shipped_qty + $1
       WHERE supply_id = $2 AND item_id = $3 AND location_id = $4`,
      [scan.qty, payload.supplyId, line.itemId, line.locationId],
    );
    line.confirmedQty += scan.qty;
    await refreshSupplyStatus(q, payload.supplyId);
  } else {
    throw new HttpError(400, "Неизвестное действие задания");
  }

  const reference = payload.quantityAccounting === false;
  const done = !switched && payload.lines.every((item) => item.closed || (!reference && item.confirmedQty >= item.qty));
  await q.query("UPDATE warehouse_tasks SET status = $1, action = $2, payload = $3::jsonb WHERE id = $4", [
    done ? "done" : "open",
    action,
    JSON.stringify(payload),
    taskId,
  ]);
  if (payload.orderId && done) {
    await q.query("UPDATE marketplace_orders SET status = 'shipped' WHERE id = $1 AND status = 'reserved'", [payload.orderId]);
  }
  return { taskId, documentId, status: done ? "done" : "open" };
}

async function addShipped(q: Queryable, orderId: string, itemId: string, locationId: string, qty: number) {
  await q.query(
    `UPDATE marketplace_order_lines SET shipped_qty = shipped_qty + $1
     WHERE order_id = $2 AND item_id = $3 AND location_id = $4`,
    [qty, orderId, itemId, locationId],
  );
}

async function refreshSupplyStatus(q: Queryable, supplyId: string) {
  const rows = await q.query<{ qty: number; shipped_qty: number }>(
    "SELECT qty, shipped_qty FROM fbo_supply_lines WHERE supply_id = $1",
    [supplyId],
  );
  if (rows.rows.length > 0 && rows.rows.every((row) => Number(row.shipped_qty) >= Number(row.qty))) {
    await q.query("UPDATE fbo_supplies SET status = 'in_transit' WHERE id = $1 AND status = 'reserved'", [supplyId]);
  }
}

export async function importAccountOrders(q: Queryable, orgId: string, accountId: string, userId?: string | null) {
  const account = await withCompanyWbToken(q, orgId, await accountById(q, orgId, accountId));
  if (account.platform === "wildberries") throw new HttpError(400, "WB FBS теперь через автосписание (История → Автосписание FBS WB)");
  if (!account.enabled) throw new HttpError(400, "Площадка ещё не подключена");
  const remote = account.mode === "live" ? await pullLiveOrders(account) : await pullMockOrders(q, account.id);
  const imported = [];
  for (const order of remote) {
    imported.push(await importOne(q, orgId, account, order, userId));
    await q.query("UPDATE marketplace_inbox SET consumed = true WHERE account_id = $1 AND external_id = $2", [
      account.id,
      order.externalId,
    ]);
  }
  return imported;
}

async function pullMockOrders(q: Queryable, accountId: string): Promise<RemoteOrder[]> {
  const rows = await q.query("SELECT external_id, payload FROM marketplace_inbox WHERE account_id = $1 AND consumed = false", [
    accountId,
  ]);
  return rows.rows.map((row) => {
    const payload = asJson<{ lines?: { sku: string; qty: number }[] }>(row.payload);
    return { externalId: String(row.external_id), lines: payload.lines ?? [] };
  });
}

async function importOne(
  q: Queryable,
  orgId: string,
  account: AccountRow,
  order: RemoteOrder,
  userId?: string | null,
): Promise<{ externalId: string; status: string; orderId?: string; reason?: string; fresh?: boolean }> {
  const existing = await q.query<{ id: string; status: string }>(
    "SELECT id, status FROM marketplace_orders WHERE account_id = $1 AND external_id = $2",
    [account.id, order.externalId],
  );
  if (existing.rows[0]) return { externalId: order.externalId, status: existing.rows[0].status, orderId: existing.rows[0].id };

  const resolved: { item: Awaited<ReturnType<typeof ownItem>>; qty: number }[] = [];
  for (const line of order.lines) {
    const itemId = await resolveSaleCode(q, orgId, account.platform, line.sku);
    if (!itemId) {
      return rejectOrder(q, orgId, account.id, order, `Неизвестный SKU ${line.sku}`);
    }
    resolved.push({ item: await ownItem(q, orgId, itemId), qty: line.qty });
  }

  let state = await loadState(q, orgId);
  const reservedLines: { itemId: string; locationId: string; qty: number }[] = [];
  const ledger: LedgerLine[] = [];
  const marking: MarkingChange[] = [];
  try {
    for (const line of resolved) {
      if (!Number.isInteger(line.qty) || line.qty < 1) throw new StockError("Количество в заказе некорректно");
      const parts = allocateOwn(state, account.own_warehouse_id, line.item.id, line.qty).map((part) => ({
        itemId: line.item.id,
        locationId: part.locationId,
        qty: part.qty,
      }));
      const outcome = post(state, { type: "reservation", warehouseId: account.own_warehouse_id, lines: parts });
      state = outcome.state;
      ledger.push(...outcome.lines);
      reservedLines.push(...parts);
    }
  } catch (error) {
    const reason = error instanceof StockError ? error.message : "Не удалось зарезервировать";
    return rejectOrder(q, orgId, account.id, order, reason);
  }

  const orderId = randomUUID();
  const reservationId = randomUUID();
  await savePrepared(q, orgId, {
    id: reservationId,
    type: "customer_order",
    status: "posted",
    responsibleUserId: userId,
    payload: { orderId, warehouseId: account.own_warehouse_id, lines: reservedLines },
    lines: ledger,
    markingChanges: marking,
  });
  await q.query(
    `INSERT INTO marketplace_orders (id, organization_id, account_id, external_id, status, reservation_document_id)
     VALUES ($1, $2, $3, $4, 'reserved', $5)`,
    [orderId, orgId, account.id, order.externalId, reservationId],
  );
  const taskLines: TaskLine[] = [];
  for (const line of reservedLines) {
    const item = await ownItem(q, orgId, line.itemId);
    const place = await ownLocation(q, line.locationId);
    const id = randomUUID();
    await q.query(
      `INSERT INTO marketplace_order_lines (id, order_id, item_id, location_id, qty) VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), orderId, line.itemId, line.locationId, line.qty],
    );
    taskLines.push({
      id,
      itemId: line.itemId,
      sku: item.sku,
      itemName: item.name,
      barcode: item.barcode,
      barcodes: await scanBarcodes(q, item.id, item.barcode),
      locationId: line.locationId,
      locationBarcode: place.barcode,
      qty: line.qty,
      confirmedQty: 0,
      requiresMarking: Boolean(item.requires_marking),
    });
  }
  await createTask(q, orgId, { type: "pick", action: "shipment", payload: { orderId, lines: taskLines } });
  return { externalId: order.externalId, status: "reserved", orderId, fresh: true };
}

async function rejectOrder(q: Queryable, orgId: string, accountId: string, order: RemoteOrder, reason: string) {
  const orderId = randomUUID();
  await q.query(
    `INSERT INTO marketplace_orders (id, organization_id, account_id, external_id, status)
     VALUES ($1, $2, $3, $4, 'rejected')`,
    [orderId, orgId, accountId, order.externalId],
  );
  return { externalId: order.externalId, status: "rejected", orderId, reason, fresh: true };
}

async function savePrepared(
  q: Queryable,
  orgId: string,
  spec: {
    id: string;
    type: string;
    status: string;
    payload: unknown;
    externalId?: string | null;
    responsibleUserId?: string | null;
    lines: LedgerLine[];
    markingChanges: MarkingChange[];
  },
) {
  const numberRow = await q.query<{ n: number }>(
    "SELECT COALESCE(MAX(number), 0) + 1 AS n FROM documents WHERE organization_id = $1",
    [orgId],
  );
  await q.query(
    `INSERT INTO documents (id, organization_id, type, status, number, payload, external_id, responsible_user_id, company_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, (SELECT id FROM companies WHERE organization_id = $2 AND is_primary = true LIMIT 1))`,
    [
      spec.id,
      orgId,
      spec.type,
      spec.status,
      Number(numberRow.rows[0]?.n ?? 1),
      JSON.stringify(spec.payload),
      spec.externalId ?? null,
      spec.responsibleUserId ?? null,
    ],
  );
  await persist(q, orgId, spec.id, spec.lines, spec.markingChanges);
}

export interface AccountRow {
  id: string;
  platform: "ozon" | "wildberries" | "yandex_market";
  name: string;
  enabled: boolean;
  mode: string;
  own_warehouse_id: string;
  fbo_warehouse_id: string;
  credentials: Record<string, string>;
}

export async function accountById(q: Queryable, orgId: string, accountId: string): Promise<AccountRow> {
  const row = await q.query(
    `SELECT id, platform, name, enabled, mode, own_warehouse_id, fbo_warehouse_id, credentials
     FROM marketplace_accounts WHERE organization_id = $1 AND id = $2`,
    [orgId, accountId],
  );
  if (!row.rows[0]) throw new HttpError(404, "Кабинет маркетплейса не найден");
  const account = row.rows[0] as AccountRow & { credentials: unknown };
  const credentials = typeof account.credentials === "string" ? JSON.parse(account.credentials) : account.credentials ?? {};
  return { ...account, credentials: credentials as Record<string, string> };
}

async function withCompanyWbToken(q: Queryable, orgId: string, account: AccountRow): Promise<AccountRow> {
  if (account.platform !== "wildberries" || account.credentials.token) return account;
  const rows = await q.query<{ wb_token: string; wb_warehouse_id: string }>(
    "SELECT wb_token, wb_warehouse_id FROM companies WHERE organization_id = $1 AND wb_token <> ''",
    [orgId],
  );
  if (rows.rows.length === 0) return account;
  if (rows.rows.length > 1) throw new HttpError(400, "Токен Wildberries без финансов задан у нескольких организаций");
  const company = rows.rows[0]!;
  return {
    ...account,
    credentials: {
      ...account.credentials,
      token: company.wb_token,
      warehouseId: company.wb_warehouse_id || account.credentials.warehouseId || "",
    },
  };
}

export async function pushAccountStock(q: Queryable, orgId: string, accountId: string) {
  const account = await withCompanyWbToken(q, orgId, await accountById(q, orgId, accountId));
  if (!account.enabled) throw new HttpError(400, "Площадка ещё не подключена");
  const state = await loadState(q, orgId);
  const items = await q.query<{ id: string; sku: string }>("SELECT id, sku FROM items WHERE organization_id = $1 ORDER BY sku", [
    orgId,
  ]);
  const rows = items.rows.map((item) => ({ sku: item.sku, available: fbsAvailable(state, item.id) }));
  const payload =
    account.platform === "ozon"
      ? buildOzonStockBody(account.credentials.warehouseId || process.env.OZON_WAREHOUSE_ID || "0", rows)
      : account.platform === "wildberries"
        ? buildWbStockBody(rows)
        : buildYmStockBody(rows);
  let mode: "mock" | "live" = "mock";
  if (account.mode === "live") {
    await pushLiveStock(account, rows);
    mode = "live";
  }
  await q.query("INSERT INTO marketplace_pushes (id, account_id, payload, mode) VALUES ($1, $2, $3::jsonb, $4)", [
    randomUUID(),
    account.id,
    JSON.stringify(payload),
    mode,
  ]);
  return { mode, payload, rows };
}

export async function cancelOrder(q: Queryable, orgId: string, orderId: string, userId?: string | null) {
  const order = await q.query(
    "SELECT id, status, reservation_document_id FROM marketplace_orders WHERE organization_id = $1 AND id = $2 FOR UPDATE",
    [orgId, orderId],
  );
  const row = order.rows[0] as { id: string; status: string; reservation_document_id: string | null } | undefined;
  if (!row) throw new HttpError(404, "Заказ не найден");
  if (row.status !== "reserved") throw new HttpError(400, "Отменить можно только заказ в резерве");
  const shipped = await q.query<{ shipped: number }>(
    "SELECT COALESCE(SUM(shipped_qty), 0) AS shipped FROM marketplace_order_lines WHERE order_id = $1",
    [orderId],
  );
  if (Number(shipped.rows[0]?.shipped ?? 0) > 0) throw new HttpError(400, "Заказ уже частично отгружен");
  const lines = await q.query<{ item_id: string; location_id: string; qty: number }>(
    "SELECT item_id, location_id, qty FROM marketplace_order_lines WHERE order_id = $1",
    [orderId],
  );
  const place = lines.rows[0] ? await ownLocation(q, lines.rows[0].location_id) : null;
  if (place && lines.rows.length > 0) {
    await saveDocument(q, orgId, {
      type: "reservation_release",
      status: "posted",
      responsibleUserId: userId,
      payload: { orderId },
      command: {
        type: "reservation_release",
        warehouseId: place.warehouse_id,
        lines: lines.rows.map((line) => ({ itemId: line.item_id, locationId: line.location_id, qty: Number(line.qty) })),
      },
    });
  }
  await q.query("UPDATE marketplace_orders SET status = 'cancelled' WHERE id = $1", [orderId]);
  await q.query(
    `UPDATE warehouse_tasks SET status = 'cancelled'
     WHERE organization_id = $1 AND status = 'open' AND payload->>'orderId' = $2`,
    [orgId, orderId],
  );
  return { orderId, status: "cancelled" };
}

async function confirmRemaining(
  q: Queryable,
  orgId: string,
  taskId: string,
  userId: string | null | undefined,
  marks: Record<string, string[]>,
) {
  const full = await q.query("SELECT payload FROM warehouse_tasks WHERE id = $1", [taskId]);
  const payload = asJson<TaskPayload>(full.rows[0]?.payload);
  const pool = new Map(Object.entries(marks).map(([key, codes]) => [key, [...codes]]));
  let last: { taskId: string; documentId: string | null; status: string } | null = null;
  for (const line of payload.lines) {
    const left = line.qty - line.confirmedQty;
    if (left <= 0) continue;
    const codes = pool.get(line.id) ?? (pool.get(line.itemId) ?? []).splice(0, left);
    if (line.requiresMarking && codes.length !== left) throw new HttpError(400, `\u041d\u0443\u0436\u043d\u044b \u043a\u043e\u0434\u044b \u043c\u0430\u0440\u043a\u0438\u0440\u043e\u0432\u043a\u0438: ${line.sku}`);
    last = await confirmTask(q, orgId, taskId, {
      lineId: line.id,
      locationBarcode: line.locationBarcode,
      itemBarcode: line.barcodes?.[0] ?? line.barcode,
      qty: left,
      markingCodes: line.requiresMarking ? codes : undefined,
    }, userId);
  }
  return last;
}

export async function shipOrderFromWeb(
  q: Queryable,
  orgId: string,
  orderId: string,
  userId?: string | null,
  marks: Record<string, string[]> = {},
) {
  const tasks = await q.query("SELECT id FROM warehouse_tasks WHERE organization_id = $1 AND status = 'open' AND payload->>'orderId' = $2", [
    orgId,
    orderId,
  ]);
  const task = tasks.rows[0] as { id: string } | undefined;
  if (!task) throw new HttpError(400, "\u041d\u0435\u0442 \u043e\u0442\u043a\u0440\u044b\u0442\u043e\u0439 \u0437\u0430\u0434\u0430\u0447\u0438 \u043d\u0430 \u043e\u0442\u0433\u0440\u0443\u0437\u043a\u0443");
  return confirmRemaining(q, orgId, task.id, userId, marks);
}

export async function shipFboSupplyFromWeb(
  q: Queryable,
  orgId: string,
  supplyId: string,
  userId?: string | null,
  marks: Record<string, string[]> = {},
) {
  const tasks = await q.query("SELECT id FROM warehouse_tasks WHERE organization_id = $1 AND status = 'open' AND payload->>'supplyId' = $2", [
    orgId,
    supplyId,
  ]);
  const task = tasks.rows[0] as { id: string } | undefined;
  if (!task) throw new HttpError(400, "\u041d\u0435\u0442 \u043e\u0442\u043a\u0440\u044b\u0442\u043e\u0439 \u0437\u0430\u0434\u0430\u0447\u0438 \u043d\u0430 \u043e\u0442\u0433\u0440\u0443\u0437\u043a\u0443");
  await confirmRemaining(q, orgId, task.id, userId, marks);
  const row = await q.query<{ status: string }>("SELECT status FROM fbo_supplies WHERE id = $1", [supplyId]);
  return { supplyId, status: row.rows[0]?.status ?? "reserved" };
}

export async function cancelFboSupply(q: Queryable, orgId: string, supplyId: string, userId?: string | null) {
  const found = await q.query<{ status: string }>("SELECT status FROM fbo_supplies WHERE organization_id = $1 AND id = $2", [orgId, supplyId]);
  const supply = found.rows[0];
  if (!supply) throw new HttpError(404, "\u041f\u043e\u0441\u0442\u0430\u0432\u043a\u0430 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430");
  if (supply.status !== "reserved") throw new HttpError(400, "\u041e\u0442\u043c\u0435\u043d\u0438\u0442\u044c \u043c\u043e\u0436\u043d\u043e \u0442\u043e\u043b\u044c\u043a\u043e \u0437\u0430\u0440\u0435\u0437\u0435\u0440\u0432\u0438\u0440\u043e\u0432\u0430\u043d\u043d\u0443\u044e \u043f\u043e\u0441\u0442\u0430\u0432\u043a\u0443");
  const rows = await q.query<{ item_id: string; location_id: string; qty: number; shipped_qty: number }>(
    "SELECT item_id, location_id, qty, shipped_qty FROM fbo_supply_lines WHERE supply_id = $1",
    [supplyId],
  );
  const release = rows.rows
    .map((row) => ({ itemId: row.item_id, locationId: row.location_id, qty: Number(row.qty) - Number(row.shipped_qty) }))
    .filter((line) => line.qty > 0);
  if (release.length) {
    const place = await ownLocation(q, release[0]!.locationId);
    await saveDocument(q, orgId, {
      type: "reservation_release",
      status: "posted",
      responsibleUserId: userId,
      payload: { supplyId, lines: release },
      command: { type: "reservation_release", warehouseId: place.warehouse_id, lines: release },
    });
  }
  const shipped = rows.rows.some((row) => Number(row.shipped_qty) > 0);
  if (shipped) {
    await q.query("DELETE FROM fbo_supply_lines WHERE supply_id = $1 AND shipped_qty = 0", [supplyId]);
    await q.query("UPDATE fbo_supply_lines SET qty = shipped_qty WHERE supply_id = $1", [supplyId]);
  }
  await q.query("UPDATE fbo_supplies SET status = $1 WHERE id = $2", [shipped ? "in_transit" : "cancelled", supplyId]);
  await q.query(
    "UPDATE warehouse_tasks SET status = 'cancelled' WHERE organization_id = $1 AND status = 'open' AND payload->>'supplyId' = $2",
    [orgId, supplyId],
  );
  return { supplyId, status: shipped ? "in_transit" : "cancelled" };
}

export async function rollbackTaskShipment(
  q: Queryable,
  orgId: string,
  documentId: string,
  raw: { taskId?: string; orderId?: string; supplyId?: string; lines?: Array<{ itemId: string; qty: number; locationId?: string | null }> },
) {
  const lines = raw.lines ?? [];
  if (raw.taskId) {
    const found = await q.query<{ payload: unknown; status: string }>(
      "SELECT payload, status FROM warehouse_tasks WHERE organization_id = $1 AND id = $2 FOR UPDATE",
      [orgId, raw.taskId],
    );
    const row = found.rows[0];
    if (row) {
      const payload = asJson<TaskPayload>(row.payload);
      for (const line of lines) {
        const target =
          payload.lines.find((item) => item.itemId === line.itemId && (!line.locationId || item.locationId === line.locationId) && item.confirmedQty >= Number(line.qty)) ??
          payload.lines.find((item) => item.itemId === line.itemId && item.confirmedQty > 0);
        if (target) target.confirmedQty = Math.max(0, target.confirmedQty - Number(line.qty));
      }
      await q.query("UPDATE warehouse_tasks SET status = $1, payload = $2::jsonb WHERE id = $3", [
        row.status === "cancelled" ? "cancelled" : "open",
        JSON.stringify(payload),
        raw.taskId,
      ]);
    }
  }
  if (raw.orderId) {
    for (const line of lines) {
      await q.query(
        `UPDATE marketplace_order_lines SET shipped_qty = GREATEST(shipped_qty - $1, 0)
         WHERE order_id = $2 AND item_id = $3 AND location_id = $4`,
        [Number(line.qty), raw.orderId, line.itemId, line.locationId ?? ""],
      );
    }
    await q.query("UPDATE marketplace_orders SET status = 'reserved' WHERE id = $1 AND status = 'shipped'", [raw.orderId]);
  }
  if (raw.supplyId) {
    for (const line of lines) {
      if (line.locationId) {
        await q.query(
          "UPDATE fbo_supply_lines SET shipped_qty = GREATEST(shipped_qty - $1, 0) WHERE supply_id = $2 AND item_id = $3 AND location_id = $4",
          [Number(line.qty), raw.supplyId, line.itemId, line.locationId],
        );
      } else {
        await q.query(
          "UPDATE fbo_supply_lines SET shipped_qty = GREATEST(shipped_qty - $1, 0) WHERE supply_id = $2 AND item_id = $3",
          [Number(line.qty), raw.supplyId, line.itemId],
        );
      }
    }
    await q.query("DELETE FROM fbo_supply_transfers WHERE supply_id = $1 AND document_id = $2", [raw.supplyId, documentId]);
    await q.query("UPDATE fbo_supplies SET status = 'reserved' WHERE id = $1 AND status IN ('in_transit', 'received')", [raw.supplyId]);
  }
}

export async function createFboSupply(
  q: Queryable,
  orgId: string,
  accountId: string,
  lines: { itemId: string; qty: number }[],
  userId?: string | null,
) {
  const account = await accountById(q, orgId, accountId);
  if (!account.enabled) throw new HttpError(400, "Площадка ещё не подключена");
  const transitId = await transitWarehouseId(q, orgId);
  let state = await loadState(q, orgId);
  const reserved: { itemId: string; locationId: string; qty: number }[] = [];
  const ledger: LedgerLine[] = [];
  for (const line of lines) {
    const parts = allocateOwn(state, account.own_warehouse_id, line.itemId, line.qty).map((part) => ({
      itemId: line.itemId,
      locationId: part.locationId,
      qty: part.qty,
    }));
    const outcome = post(state, { type: "reservation", warehouseId: account.own_warehouse_id, lines: parts });
    state = outcome.state;
    ledger.push(...outcome.lines);
    reserved.push(...parts);
  }
  const supplyId = randomUUID();
  const reservationId = randomUUID();
  await savePrepared(q, orgId, {
    id: reservationId,
    type: "reservation",
    status: "posted",
    responsibleUserId: userId,
    payload: { supplyId, lines: reserved },
    lines: ledger,
    markingChanges: [],
  });
  await q.query(
    "INSERT INTO fbo_supplies (id, organization_id, account_id, status) VALUES ($1, $2, $3, 'reserved')",
    [supplyId, orgId, account.id],
  );
  const taskLines: TaskLine[] = [];
  for (const line of reserved) {
    const item = await ownItem(q, orgId, line.itemId);
    const place = await ownLocation(q, line.locationId);
    const id = randomUUID();
    await q.query(
      "INSERT INTO fbo_supply_lines (id, supply_id, item_id, location_id, qty) VALUES ($1, $2, $3, $4, $5)",
      [randomUUID(), supplyId, line.itemId, line.locationId, line.qty],
    );
    taskLines.push({
      id,
      itemId: line.itemId,
      sku: item.sku,
      itemName: item.name,
      barcode: item.barcode,
      barcodes: await scanBarcodes(q, item.id, item.barcode),
      locationId: line.locationId,
      locationBarcode: place.barcode,
      qty: line.qty,
      confirmedQty: 0,
      requiresMarking: Boolean(item.requires_marking),
    });
  }
  const taskId = await createTask(q, orgId, {
    type: "pick",
    action: "transfer_ship",
    payload: {
      supplyId,
      toWarehouseId: account.fbo_warehouse_id,
      transitWarehouseId: transitId,
      lines: taskLines,
    },
  });
  return { supplyId, taskId, status: "reserved" };
}

export async function receiveFboSupply(q: Queryable, orgId: string, supplyId: string) {
  const supply = await q.query<{ id: string; status: string; fbo_warehouse_id: string }>(
    `SELECT s.id, s.status, a.fbo_warehouse_id
     FROM fbo_supplies s JOIN marketplace_accounts a ON a.id = s.account_id
     WHERE s.organization_id = $1 AND s.id = $2`,
    [orgId, supplyId],
  );
  const row = supply.rows[0];
  if (!row) throw new HttpError(404, "Поставка не найдена");
  if (row.status !== "in_transit") throw new HttpError(400, "Поставка ещё не в пути");
  const docs = await q.query<{ document_id: string }>("SELECT t.document_id FROM fbo_supply_transfers t JOIN documents d ON d.id = t.document_id WHERE t.supply_id = $1 AND d.status = 'in_transit'", [
    supplyId,
  ]);
  const transitId = await transitWarehouseId(q, orgId);
  for (const doc of docs.rows) {
    await receiveTransfer(q, orgId, doc.document_id, transitId, row.fbo_warehouse_id);
  }
  await q.query("UPDATE fbo_supplies SET status = 'received' WHERE id = $1", [supplyId]);
  return { supplyId, status: "received" };
}

export async function receiveTransfer(
  q: Queryable,
  orgId: string,
  documentId: string,
  transitId?: string,
  toWarehouseId?: string,
  userId?: string | null,
) {
  const doc = await q.query(
    "SELECT id, type, status, payload FROM documents WHERE organization_id = $1 AND id = $2 FOR UPDATE",
    [orgId, documentId],
  );
  const row = doc.rows[0] as { id: string; type: string; status: string; payload: unknown } | undefined;
  if (!row || row.type !== "transfer") throw new HttpError(404, "Перемещение не найдено");
  if (row.status !== "in_transit") throw new HttpError(400, "Перемещение уже принято или не отгружено");
  const payload = asJson<{
    toWarehouseId: string;
    transitWarehouseId: string;
    lines: { itemId: string; qty: number }[];
  }>(row.payload);
  const destination = toWarehouseId ?? payload.toWarehouseId;
  const transit = transitId ?? payload.transitWarehouseId;
  await saveDocument(q, orgId, {
    type: "transfer_receive",
    status: "posted",
    responsibleUserId: userId,
    payload: { transferId: documentId, toWarehouseId: destination, lines: payload.lines },
    command: {
      type: "transfer_receive",
      documentId,
      transitWarehouseId: transit,
      toWarehouseId: destination,
      lines: payload.lines,
    },
  });
  await q.query("UPDATE documents SET status = 'received' WHERE id = $1", [documentId]);
  return { documentId, status: "received" };
}

export async function shipToExternal(
  q: Queryable,
  orgId: string,
  input: {
    fromWarehouseId: string;
    toWarehouseId: string;
    lines: { itemId: string; locationId: string; qty: number; markingCodes?: string[] }[];
    externalRef?: string;
    consumeReservation: boolean;
    responsibleUserId?: string | null;
    extra?: Record<string, unknown>;
  },
) {
  const transit = await transitWarehouseId(q, orgId);
  const id = randomUUID();
  const saved = await saveDocument(q, orgId, {
    id,
    type: "transfer",
    status: "in_transit",
    externalId: input.externalRef ?? null,
    responsibleUserId: input.responsibleUserId,
    payload: {
      ...(input.extra ?? {}),
      toWarehouseId: input.toWarehouseId,
      transitWarehouseId: transit,
      externalRef: input.externalRef ?? null,
      lines: input.lines.map((line) => ({ itemId: line.itemId, qty: line.qty, locationId: line.locationId, markingCodes: line.markingCodes ?? [] })),
    },
    command: {
      type: "transfer_ship",
      documentId: id,
      fromWarehouseId: input.fromWarehouseId,
      transitWarehouseId: transit,
      toWarehouseId: input.toWarehouseId,
      consumeReservation: input.consumeReservation,
      lines: input.lines,
    },
  });
  return { id: saved.id, number: saved.number, status: "in_transit" as const };
}
