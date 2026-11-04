import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, useData } from "./api";
import { matches, SearchField } from "./find";
import { escapeHtml, printSheet } from "./print";
import { useSession } from "./session";
import { fmtDate, fmtDateTime } from "./fmt";
import { uid } from "../../src/domain/uid";

type Item = { id: string; sku: string; name: string; barcode: string };
type Warehouse = { id: string; name: string; type: string; quantity_accounting?: boolean };
type Location = { id: string; warehouse_id: string; code: string; barcode: string };
type Supplier = { id: string; name: string; inn?: string };
type Customer = { id: string; name: string; inn?: string };
type BalanceRow = { itemId?: string; sku: string; warehouseType: string; locationCode: string; onHand: number };

interface GoodsLine {
  itemId: string;
  qty: number;
  locationId: string | null;
  targetLocationId: string | null;
  countedOnHand: number | null;
  markingCodes?: string[];
}

interface GoodsDoc {
  id: string;
  type: string;
  status: string;
  number: number;
  basis_document_id: string | null;
  basis_number: number | null;
  basis_type: string | null;
  responsible_login: string | null;
  company_id: string | null;
  company_name: string | null;
  created_at: string;
  payload: {
    supplierId: string | null;
    warehouseId: string | null;
    fromWarehouseId: string | null;
    toWarehouseId: string | null;
    externalRef: string | null;
    customerId?: string | null;
    plannedReceiptDate?: string | null;
    marks?: Array<{ itemId: string; code: string }>;
    lines: GoodsLine[];
  };
  task?: { total: number; text: string };
}

interface DocLink {
  id: string;
  type: string;
  number: number;
  status: string;
}

interface EditorLine {
  key: string;
  itemId: string;
  qty: number;
  locationId: string;
  targetLocationId: string;
  countedOnHand: number;
}

interface EditorMark {
  key: string;
  itemId: string;
  code: string;
}

interface Editor {
  id: string | null;
  type: string;
  status: string;
  number: number | null;
  basisDocumentId: string | null;
  basisNumber: number | null;
  basisType: string | null;
  supplierId: string;
  warehouseId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  externalRef: string;
  customerId: string;
  companyId: string;
  responsibleLogin: string | null;
  plannedReceiptDate: string;
  marks: EditorMark[];
  taskText: string | null;
  lines: EditorLine[];
}

export const journals = [
  ["purchase_order", "Заказ поставщику"],
  ["receipt", "Поступления"],
  ["supplier_return", "Возврат поставщику"],
  ["transfer_order", "Заказ на перемещение"],
  ["transfer", "Перемещение"],
  ["inventory", "Инвентаризация"],
  ["customer_order", "Заказ клиента"],
  ["sale", "Реализация"],
  ["customer_return", "Возврат товаров клиента"],
] as const;

const journalTitle = Object.fromEntries(journals) as Record<string, string>;

const nextAction: Record<string, string> = {
  purchase_order: "Создать поступление",
  receipt: "Создать возврат поставщику",
  transfer_order: "Создать перемещение",
  customer_order: "Создать реализацию",
  sale: "Создать возврат товаров клиента",
};

const statusLabel: Record<string, string> = {
  draft: "Черновик",
  posted: "Проведён",
  in_transit: "В пути",
  received: "Принят",
};

const stockHint: Record<string, string> = {
  purchase_order: "Заказ не меняет остаток. Товар появится на складе только в поступлении.",
  receipt: "Поступление кладёт товар в ячейку приёмки и создаёт задание ТСД: сначала подсчёт, затем размещение.",
  supplier_return: "Возврат уменьшает остаток, но не больше этого поступления и того, что ещё лежит в ячейке.",
  transfer_order: "Заказ на перемещение не меняет остаток.",
  transfer: "Перемещение между своими складами сразу переносит количество. На фулфилмент и FBO товар сначала уходит в путь и в FBS не продаётся.",
  inventory: "Проводится разница между фактом и учётным количеством. Остаток вручную не переписывается.",
  customer_order: "Резервирует доступный остаток своего склада. Фулфилмент, путь и FBO в резерв не входят.",
  sale: "Отгружает зарезервированное количество: списывает и наличие, и резерв.",
  customer_return: "Возвращает количество в наличие на свой склад.",
};

function blankLine(): EditorLine {
  return { key: uid(), itemId: "", qty: 1, locationId: "", targetLocationId: "", countedOnHand: 0 };
}

function marksOf(payload: GoodsDoc["payload"]): EditorMark[] {
  const table = payload.marks ?? [];
  const source = table.length
    ? table
    : (payload.lines ?? []).flatMap((line) => (line.markingCodes ?? []).map((code) => ({ itemId: line.itemId, code })));
  return source.map((mark) => ({ key: uid(), itemId: mark.itemId, code: mark.code }));
}

function toEditor(doc: GoodsDoc): Editor {
  const payload = doc.payload ?? { lines: [] };
  return {
    id: doc.id,
    type: doc.type === "shipment" ? "sale" : doc.type,
    status: doc.status,
    number: doc.number,
    basisDocumentId: doc.basis_document_id,
    basisNumber: doc.basis_number,
    basisType: doc.basis_type,
    supplierId: payload.supplierId ?? "",
    warehouseId: payload.warehouseId ?? "",
    fromWarehouseId: payload.fromWarehouseId ?? "",
    toWarehouseId: payload.toWarehouseId ?? "",
    externalRef: payload.externalRef ?? "",
    customerId: payload.customerId ?? "",
    companyId: doc.company_id ?? "",
    responsibleLogin: doc.responsible_login,
    plannedReceiptDate: payload.plannedReceiptDate ?? "",
    marks: marksOf(payload),
    taskText: doc.type === "receipt" ? (doc.task?.text ?? "0/2") : null,
    lines: (payload.lines ?? []).map((line) => ({
      key: uid(),
      itemId: line.itemId,
      qty: Number(line.qty ?? 0),
      locationId: line.locationId ?? "",
      targetLocationId: line.targetLocationId ?? "",
      countedOnHand: Number(line.countedOnHand ?? line.qty ?? 0),
    })),
  };
}

function bodyOf(editor: Editor) {
  return {
    supplierId: editor.supplierId || null,
    warehouseId: editor.warehouseId || null,
    fromWarehouseId: editor.fromWarehouseId || null,
    toWarehouseId: editor.toWarehouseId || null,
    externalRef: editor.externalRef || null,
    customerId: editor.customerId || null,
    companyId: editor.companyId || null,
    plannedReceiptDate: editor.plannedReceiptDate || null,
    marks: editor.marks.filter((mark) => mark.itemId && mark.code).map((mark) => ({ itemId: mark.itemId, code: mark.code.trim() })),
    lines: editor.lines.map((line) => ({
      itemId: line.itemId,
      qty: editor.type === "inventory" ? Number(line.countedOnHand) : Number(line.qty),
      locationId: line.locationId || null,
      targetLocationId: line.targetLocationId || null,
      countedOnHand: editor.type === "inventory" ? Number(line.countedOnHand) : null,
    })),
  };
}

export function DocumentsPage() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const requested = params.get("journal") ?? "purchase_order";
  const journal = journals.some(([type]) => type === requested) ? requested : "purchase_order";
  const skipReset = useRef(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const [openTick, setOpenTick] = useState(0);
  useEffect(() => {
    if (openTick) editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [openTick]);
  const docs = useData<{ documents: GoodsDoc[] }>(`/api/documents?type=${journal}`);
  const items = useData<{ items: Item[] }>("/api/items");
  const warehouses = useData<{ warehouses: Warehouse[] }>("/api/warehouses");
  const locations = useData<{ locations: Location[] }>("/api/locations");
  const suppliers = useData<{ suppliers: Supplier[] }>("/api/suppliers");
  const customers = useData<{ customers: Customer[] }>("/api/customers");
  const companies = useData<{ companies: Array<{ id: string; name: string; isPrimary?: boolean }> }>("/api/companies");
  const balances = useData<{ rows: BalanceRow[] }>("/api/balances");
  const [editing, setEditing] = useState<Editor | null>(null);
  const [error, setError] = useState("");
  const [links, setLinks] = useState<{ basis: DocLink[]; children: DocLink[] } | null>(null);

  useEffect(() => {
    const primary = companies.data?.companies.find((company) => company.isPrimary)?.id ?? companies.data?.companies[0]?.id;
    if (!primary) return;
    setEditing((current) => (current && !current.companyId && current.status === "draft" ? { ...current, companyId: primary } : current));
  }, [companies.data]);

  useEffect(() => {
    if (skipReset.current) {
      skipReset.current = false;
      return;
    }
    setEditing(null);
    setError("");
  }, [journal]);

  const openId = params.get("doc");
  useEffect(() => {
    if (!openId || !docs.data) return;
    const found = docs.data.documents.find((doc) => doc.id === openId);
    if (found) { setEditing(toEditor(found)); setOpenTick((n) => n + 1); }
  }, [openId, docs.data]);

  const primaryCompanyId = companies.data?.companies.find((company) => company.isPrimary)?.id ?? companies.data?.companies[0]?.id ?? "";
  const own = warehouses.data?.warehouses.filter((warehouse) => warehouse.type === "own") ?? [];
  const destinations = warehouses.data?.warehouses.filter((warehouse) => warehouse.type !== "transit") ?? [];
  const locked = editing !== null && editing.status !== "draft";
  const showSupplier = journal === "purchase_order" || journal === "receipt" || journal === "supplier_return";
  const showCustomer = journal === "customer_order" || journal === "sale" || journal === "customer_return";
  const showSingleWarehouse = journal !== "transfer_order" && journal !== "transfer";
  const showRoute = journal === "transfer_order" || journal === "transfer";
  const quantityWarehouseId = showRoute ? editing?.fromWarehouseId : editing?.warehouseId;
  const quantityTracked = (own.find((warehouse) => warehouse.id === quantityWarehouseId)?.quantity_accounting ?? true) !== false;
  const showExternalRef = journal === "transfer";
  const showSourceCell = journal === "supplier_return" || journal === "transfer_order" || journal === "transfer" || journal === "sale" || journal === "inventory";
  const showTargetCell = journal === "receipt" || (journal === "transfer" && own.some((warehouse) => warehouse.id === editing?.toWarehouseId));
  const sourceWarehouseId = showRoute ? editing?.fromWarehouseId : editing?.warehouseId;
  const sourceCells = locations.data?.locations.filter((location) => location.warehouse_id === sourceWarehouseId) ?? [];
  const targetCells = locations.data?.locations.filter((location) => location.warehouse_id === (showRoute ? editing?.toWarehouseId : editing?.warehouseId)) ?? [];
  const total = editing?.lines.reduce((sum, line) => sum + (journal === "inventory" ? Number(line.countedOnHand) || 0 : Number(line.qty) || 0), 0) ?? 0;
  const visibleDocs = (docs.data?.documents ?? []).filter((doc) => matches(query, [
    doc.number,
    statusLabel[doc.status] ?? doc.status,
    doc.responsible_login,
    doc.company_name,
    doc.payload?.lines?.length,
    fmtDateTime(doc.created_at),
    ...(doc.payload?.lines ?? []).flatMap((line) => {
      const item = items.data?.items.find((row) => row.id === line.itemId);
      return [item?.sku, item?.name, item?.barcode];
    }),
  ]));

  function printCurrent() {
    if (!editing) return;
    const supplier = suppliers.data?.suppliers.find((row) => row.id === editing.supplierId)?.name;
    const customer = customers.data?.customers.find((row) => row.id === editing.customerId)?.name;
    const warehouse = (id: string) => warehouses.data?.warehouses.find((row) => row.id === id)?.name ?? "";
    const cell = (id: string) => locations.data?.locations.find((row) => row.id === id)?.code ?? "";
    const meta = [
      editing.number ? `№ ${editing.number}` : "Новый документ",
      `Статус: ${statusLabel[editing.status] ?? editing.status}`,
      `Ответственный: ${editing.responsibleLogin || session?.login || "не указан"}`,
      editing.companyId ? `Организация: ${companies.data?.companies.find((row) => row.id === editing.companyId)?.name ?? ""}` : "",
      supplier ? `Поставщик: ${supplier}` : "",
      customer ? `Клиент: ${customer}` : "",
      editing.warehouseId ? `Склад: ${warehouse(editing.warehouseId)}` : "",
      editing.fromWarehouseId ? `Откуда: ${warehouse(editing.fromWarehouseId)}` : "",
      editing.toWarehouseId ? `Куда: ${warehouse(editing.toWarehouseId)}` : "",
      editing.basisNumber ? `Основание: ${journalTitle[editing.basisType ?? ""] ?? editing.basisType} № ${editing.basisNumber}` : "",
      editing.plannedReceiptDate ? `Планируемая дата поступления: ${fmtDate(editing.plannedReceiptDate)}` : "",
    ].filter(Boolean);
    const body = `<table><thead><tr><th>№</th><th>Товар</th><th>Штрихкод</th><th>Ячейка</th><th>Количество</th></tr></thead><tbody>${
      editing.lines.map((line, index) => {
        const item = items.data?.items.find((row) => row.id === line.itemId);
        const qty = journal === "inventory" ? line.countedOnHand : line.qty;
        const place = [cell(line.locationId), cell(line.targetLocationId)].filter(Boolean).join(" → ");
        return `<tr><td>${index + 1}</td><td>${escapeHtml(item ? `${item.sku} ${item.name}` : "")}</td><td>${escapeHtml(item?.barcode ?? "")}</td><td>${escapeHtml(place)}</td><td>${qty}</td></tr>`;
      }).join("")
    }</tbody></table><p>Итого: ${total}</p>`;
    printSheet(journalTitle[journal] ?? journal, meta, body);
  }

  function bookQty(itemId: string, locationId: string) {
    const location = locations.data?.locations.find((item) => item.id === locationId);
    const item = items.data?.items.find((row) => row.id === itemId);
    if (!location || !item) return 0;
    return balances.data?.rows
      .filter((row) => row.sku === item.sku && row.locationCode === location.code && row.warehouseType === "own")
      .reduce((sum, row) => sum + row.onHand, 0) ?? 0;
  }

  function updateLine(key: string, patch: Partial<EditorLine>) {
    setEditing((current) => current ? { ...current, lines: current.lines.map((line) => line.key === key ? { ...line, ...patch } : line) } : current);
  }

  async function save(post: boolean) {
    if (!editing) return;
    if (post && !editing.companyId) {
      setError("Укажите организацию");
      return;
    }
    try {
      setError("");
      const payload = bodyOf(editing);
      const saved = editing.id
        ? await api<GoodsDoc>(`/api/documents/${editing.id}`, { method: "PATCH", body: JSON.stringify(payload) })
        : await api<GoodsDoc>("/api/documents", { method: "POST", body: JSON.stringify({ type: journal, ...payload }) });
      const finalDoc = post ? await api<GoodsDoc>(`/api/documents/${saved.id}/post`, { method: "POST" }) : saved;
      setEditing(toEditor(finalDoc));
      await docs.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  async function derive() {
    if (!editing?.id) return;
    try {
      setError("");
      const created = await api<GoodsDoc>(`/api/documents/${editing.id}/derive`, { method: "POST" });
      skipReset.current = true;
      setParams({ journal: created.type });
      setEditing(toEditor(created));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  async function unpost() {
    if (!editing?.id) return;
    try {
      setError("");
      const fresh = await api<GoodsDoc & { deleted?: boolean }>(`/api/documents/${editing.id}/unpost`, { method: "POST" });
      setEditing(fresh.deleted ? null : toEditor(fresh));
      setLinks(null);
      await docs.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  async function remove() {
    if (!editing?.id || !window.confirm("Удалить документ?")) return;
    try {
      setError("");
      await api(`/api/documents/${editing.id}`, { method: "DELETE" });
      setEditing(null);
      setLinks(null);
      await docs.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  async function showLinks() {
    if (!editing?.id) return;
    try {
      setError("");
      const tree = await api<{ basis: DocLink[]; children: DocLink[] }>(`/api/documents/${editing.id}/links`);
      setLinks(tree);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  function openLinked(row: DocLink) {
    skipReset.current = true;
    setLinks(null);
    setParams({ journal: row.type === "shipment" ? "sale" : row.type, doc: row.id });
  }

  async function receive() {
    if (!editing?.id) return;
    try {
      setError("");
      await api(`/api/documents/${editing.id}/receive`, { method: "POST" });
      const fresh = await api<GoodsDoc>(`/api/documents/${editing.id}`);
      setEditing(toEditor(fresh));
      await docs.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  return (
    <section>
      <h2>Документы</h2>
      <p className="lead">Журнал выбирается в шапке. Следующий документ создаётся из предыдущего и забирает его строки. Остаток меняет только проведение, заказ сам по себе остаток не двигает.</p>
      <div>
          <div className="row" style={{ marginBottom: 12 }}>
            <h2 style={{ marginRight: "auto" }}>{journalTitle[journal]}</h2>
            <button onClick={() => {
              setError("");
              setOpenTick((n) => n + 1);
              setEditing({
                id: null,
                type: journal,
                status: "draft",
                number: null,
                basisDocumentId: null,
                basisNumber: null,
                basisType: null,
                supplierId: suppliers.data?.suppliers[0]?.id ?? "",
                warehouseId: own[0]?.id ?? "",
                fromWarehouseId: own[0]?.id ?? "",
                toWarehouseId: destinations.find((warehouse) => warehouse.type !== "own")?.id ?? own[0]?.id ?? "",
                externalRef: "",
                customerId: customers.data?.customers[0]?.id ?? "",
                companyId: primaryCompanyId,
                responsibleLogin: null,
                plannedReceiptDate: "",
                marks: [],
                taskText: journal === "receipt" ? "0/2" : null,
                lines: [blankLine()],
              });
            }}>Новый</button>
          </div>
          <p className="lead">{stockHint[journal]}</p>
          <SearchField value={query} onChange={setQuery} />
          {error || docs.error ? <div className="error">{error || docs.error}</div> : null}
          <table>
            <thead><tr><th>№</th><th>Организация</th><th>Статус</th>{journal === "receipt" ? <th>Задание ТСД</th> : null}<th>Ответственный</th><th>Строк</th><th>Когда</th></tr></thead>
            <tbody>
              {visibleDocs.map((doc) => (
                <tr key={doc.id}>
                  <td><button className="ghost" onClick={() => { setEditing(toEditor(doc)); setError(""); setLinks(null); setOpenTick((n) => n + 1); }}>№ {doc.number}</button></td>
                  <td>{doc.company_name || "—"}</td>
                  <td>{statusLabel[doc.status] ?? doc.status}</td>
                  {journal === "receipt" ? <td>{doc.task?.text ?? "0/2"}</td> : null}
                  <td>{doc.responsible_login || "—"}</td>
                  <td>{doc.payload?.lines?.length ?? 0}</td>
                  <td>{fmtDateTime(doc.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {editing ? (
            <div className="panel" ref={editorRef} data-testid="doc-editor" style={{ marginTop: 14, scrollMarginTop: 8 }}>
              <strong>{editing.number ? `№ ${editing.number}` : "Новый документ"} · {statusLabel[editing.status] ?? editing.status}</strong>
              <p>Ответственный: {editing.responsibleLogin || (editing.id ? "не указан" : session?.login)}</p>
              {editing.basisNumber ? <p>Основание: {journalTitle[editing.basisType ?? ""] ?? editing.basisType} № {editing.basisNumber}</p> : null}
              {editing.type === "receipt" ? <p>Задание ТСД: {editing.taskText ?? "0/2"}</p> : null}
              <div className="row" style={{ marginTop: 10 }}>
                <label>Организация
                  <select aria-label="Организация" required disabled={locked} value={editing.companyId} onChange={(event) => setEditing({ ...editing, companyId: event.target.value })}>
                    <option value="">Не выбрана</option>
                    {companies.data?.companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
                  </select>
                </label>
                {showCustomer ? (
                  <label>Клиент
                    <select aria-label="Клиент" disabled={locked} value={editing.customerId} onChange={(event) => setEditing({ ...editing, customerId: event.target.value })}>
                      <option value="">Не выбран</option>
                      {customers.data?.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}{customer.inn ? ` · ${customer.inn}` : ""}</option>)}
                    </select>
                  </label>
                ) : null}
                {showSupplier ? (
                  <label>Поставщик
                    <select aria-label="Поставщик" disabled={locked} value={editing.supplierId} onChange={(event) => setEditing({ ...editing, supplierId: event.target.value })}>
                      <option value="">Не выбран</option>
                      {suppliers.data?.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}{supplier.inn ? ` · ${supplier.inn}` : ""}</option>)}
                    </select>
                  </label>
                ) : null}
                {showSingleWarehouse ? (
                  <label>Склад
                    <select aria-label="Склад" disabled={locked} value={editing.warehouseId} onChange={(event) => setEditing({ ...editing, warehouseId: event.target.value })}>
                      <option value="">Не выбран</option>
                      {own.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
                    </select>
                  </label>
                ) : null}
                {showRoute ? (
                  <>
                    <label>Откуда
                      <select aria-label="Склад отправления" disabled={locked} value={editing.fromWarehouseId} onChange={(event) => setEditing({ ...editing, fromWarehouseId: event.target.value })}>
                        {own.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
                      </select>
                    </label>
                    <label>Куда
                      <select aria-label="Склад назначения" disabled={locked} value={editing.toWarehouseId} onChange={(event) => setEditing({ ...editing, toWarehouseId: event.target.value })}>
                        {destinations.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
                      </select>
                    </label>
                  </>
                ) : null}
                {showExternalRef ? (
                  <label>Номер у оператора
                    <input aria-label="Номер у оператора" disabled={locked} value={editing.externalRef} onChange={(event) => setEditing({ ...editing, externalRef: event.target.value })} />
                  </label>
                ) : null}
                {journal === "purchase_order" ? (
                  <label>Планируемая дата поступления
                    <input aria-label="Планируемая дата поступления" type="date" disabled={locked} value={editing.plannedReceiptDate} onChange={(event) => setEditing({ ...editing, plannedReceiptDate: event.target.value })} />
                  </label>
                ) : null}
              </div>
              {quantityTracked ? null : <p className="lead">На этом складе количественный учёт выключен: количество справочное, остаток не меняется.</p>}
              <table className="lines">
                <thead>
                  <tr>
                    <th>Товар</th>
                    {journal === "inventory" ? <th>Факт</th> : <th>{quantityTracked ? "Количество" : "Справочно"}</th>}
                    {showSourceCell ? <th>Ячейка</th> : null}
                    {journal === "inventory" ? <th>По учёту</th> : null}
                    {showTargetCell ? <th>{journal === "receipt" ? "Ячейка размещения" : "Ячейка назначения"}</th> : null}
                    {locked ? null : <th></th>}
                  </tr>
                </thead>
                <tbody>
                  {editing.lines.map((line, index) => (
                    <tr key={line.key}>
                      <td>
                        <select aria-label={`Товар строки ${index + 1}`} disabled={locked} value={line.itemId} onChange={(event) => updateLine(line.key, { itemId: event.target.value })}>
                          <option value="">Выберите товар</option>
                          {items.data?.items.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name} · {item.barcode}</option>)}
                        </select>
                        {line.itemId ? <Link to={`/items?id=${line.itemId}`}>Карточка</Link> : null}
                      </td>
                      <td>
                        {journal === "inventory" ? (
                          <input aria-label={`Факт строки ${index + 1}`} type="number" min="0" disabled={locked} value={line.countedOnHand} onChange={(event) => updateLine(line.key, { countedOnHand: Number(event.target.value) })} />
                        ) : (
                          <input aria-label={`Количество строки ${index + 1}`} type="number" min={quantityTracked ? 1 : 0} disabled={locked} value={line.qty} onChange={(event) => updateLine(line.key, { qty: Number(event.target.value) })} />
                        )}
                      </td>
                      {showSourceCell ? (
                        <td>
                          <select aria-label={`Ячейка строки ${index + 1}`} disabled={locked} value={line.locationId} onChange={(event) => updateLine(line.key, { locationId: event.target.value })}>
                            <option value="">Не выбрана</option>
                            {sourceCells.map((location) => <option key={location.id} value={location.id}>{location.code}</option>)}
                          </select>
                        </td>
                      ) : null}
                      {journal === "inventory" ? <td>{bookQty(line.itemId, line.locationId)}</td> : null}
                      {showTargetCell ? (
                        <td>
                          <select aria-label={`Ячейка назначения строки ${index + 1}`} disabled={locked} value={line.targetLocationId} onChange={(event) => updateLine(line.key, { targetLocationId: event.target.value })}>
                            <option value="">{journal === "receipt" ? "Выберет ТСД" : "Ячейка приёмки"}</option>
                            {targetCells.map((location) => <option key={location.id} value={location.id}>{location.code}</option>)}
                          </select>
                        </td>
                      ) : null}
                      {locked ? null : (
                        <td><button className="ghost" type="button" onClick={() => setEditing({ ...editing, lines: editing.lines.filter((item) => item.key !== line.key) })}>Удалить</button></td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="total">Итого: {total}</p>
              <h3>Коды Честного знака</h3>
              <p className="lead">Код связан с товаром из строк документа. Для маркированного товара кодов должно быть столько же, сколько штук.</p>
              <table className="lines">
                <thead><tr><th>Товар</th><th>Код</th>{locked ? null : <th></th>}</tr></thead>
                <tbody>
                  {editing.marks.map((mark, index) => (
                    <tr key={mark.key}>
                      <td>
                        <select aria-label={`Товар кода ${index + 1}`} disabled={locked} value={mark.itemId} onChange={(event) => setEditing({ ...editing, marks: editing.marks.map((row) => row.key === mark.key ? { ...row, itemId: event.target.value } : row) })}>
                          <option value="">Выберите товар</option>
                          {items.data?.items.filter((item) => editing.lines.some((line) => line.itemId === item.id)).map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}
                        </select>
                      </td>
                      <td><input aria-label={`Код ${index + 1}`} disabled={locked} value={mark.code} onChange={(event) => setEditing({ ...editing, marks: editing.marks.map((row) => row.key === mark.key ? { ...row, code: event.target.value } : row) })} /></td>
                      {locked ? null : <td><button className="ghost" type="button" onClick={() => setEditing({ ...editing, marks: editing.marks.filter((row) => row.key !== mark.key) })}>Удалить</button></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              {locked ? null : <button className="ghost" type="button" onClick={() => setEditing({ ...editing, marks: [...editing.marks, { key: uid(), itemId: editing.lines.find((line) => line.itemId)?.itemId ?? "", code: "" }] })}>Добавить код</button>}
              <div className="row">
                {locked ? null : <button className="ghost" type="button" onClick={() => setEditing({ ...editing, lines: [...editing.lines, blankLine()] })}>Добавить строку</button>}
                <button className="ghost" type="button" onClick={printCurrent}>Печать</button>
                {editing.id ? <button className="ghost" type="button" onClick={() => void showLinks()}>Подчиненность</button> : null}
                {locked ? null : <button className="ghost" type="button" onClick={() => void save(false)}>Записать</button>}
                {locked ? null : <button type="button" onClick={() => void save(true)}>Провести</button>}
                {locked ? <button type="button" onClick={() => void unpost()}>Распровести</button> : null}
                {editing.id && !locked ? <button className="ghost" type="button" onClick={() => void remove()}>Удалить</button> : null}
                {locked && nextAction[editing.type] ? <button type="button" onClick={() => void derive()}>{nextAction[editing.type]}</button> : null}
                {editing.status === "in_transit" ? <button type="button" onClick={() => void receive()}>Принять на склад назначения</button> : null}
              </div>
              {links ? (
                <div className="panel" style={{ marginTop: 12 }}>
                  <strong>Структура подчиненности</strong>
                  <p>Основания</p>
                  {links.basis.length ? (
                    <ul>{links.basis.map((row) => <li key={row.id}><button className="ghost" type="button" onClick={() => openLinked(row)}>{journalTitle[row.type === "shipment" ? "sale" : row.type] ?? row.type} № {row.number} · {statusLabel[row.status] ?? row.status}</button></li>)}</ul>
                  ) : <p>Нет</p>}
                  <p>Подчинённые</p>
                  {links.children.length ? (
                    <ul>{links.children.map((row) => <li key={row.id}><button className="ghost" type="button" onClick={() => openLinked(row)}>{journalTitle[row.type === "shipment" ? "sale" : row.type] ?? row.type} № {row.number} · {statusLabel[row.status] ?? row.status}</button></li>)}</ul>
                  ) : <p>Нет</p>}
                </div>
              ) : null}
            </div>
          ) : null}
      </div>
    </section>
  );
}
