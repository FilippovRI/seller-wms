import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";

const titles: Record<string, string> = {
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

function label(type: string, number: number) {
  return `${titles[type] ?? type} № ${number}`;
}

async function documentsMentioning(q: Queryable, orgId: string, id: string) {
  const rows = await q.query<{ type: string; number: number }>(
    `SELECT type, number FROM documents
     WHERE organization_id = $1 AND (company_id = $2 OR basis_document_id = $2 OR payload::text LIKE $3)
     ORDER BY number`,
    [orgId, id, `%${id}%`],
  );
  return rows.rows;
}

function refuse(what: string, reasons: string[]) {
  if (reasons.length) throw new HttpError(400, `Нельзя удалить ${what}: ${reasons.join("; ")}`);
}

export async function deleteItem(q: Queryable, orgId: string, id: string) {
  const found = await q.query("SELECT id, sku FROM items WHERE organization_id = $1 AND id = $2", [orgId, id]);
  const item = found.rows[0] as { sku: string } | undefined;
  if (!item) throw new HttpError(404, "Товар не найден");
  const reasons: string[] = [];
  const docs = await documentsMentioning(q, orgId, id);
  if (docs.length) reasons.push(`есть в документах (${docs.map((doc) => label(doc.type, doc.number)).join(", ")})`);
  const stock = await q.query("SELECT 1 FROM balances WHERE organization_id = $1 AND item_id = $2 LIMIT 1", [orgId, id]);
  if (stock.rows.length) reasons.push("есть остаток");
  const ledger = await q.query("SELECT 1 FROM ledger_entries WHERE organization_id = $1 AND item_id = $2 LIMIT 1", [orgId, id]);
  if (ledger.rows.length && !docs.length) reasons.push("есть складские движения");
  const marks = await q.query("SELECT 1 FROM marking_codes WHERE organization_id = $1 AND item_id = $2 LIMIT 1", [orgId, id]);
  if (marks.rows.length) reasons.push("есть коды Честного знака");
  const supplier = await q.query("SELECT 1 FROM supplier_products WHERE organization_id = $1 AND item_id = $2 LIMIT 1", [orgId, id]);
  if (supplier.rows.length) reasons.push("есть номенклатура поставщика");
  const market = await q.query("SELECT 1 FROM marketplace_products WHERE organization_id = $1 AND item_id = $2 LIMIT 1", [orgId, id]);
  if (market.rows.length) reasons.push("есть номенклатура площадки");
  const orders = await q.query(
    `SELECT 1 FROM marketplace_order_lines l
     JOIN marketplace_orders o ON o.id = l.order_id
     WHERE o.organization_id = $1 AND l.item_id = $2 LIMIT 1`,
    [orgId, id],
  );
  if (orders.rows.length) reasons.push("есть в заказах площадки");
  refuse(`товар ${item.sku}`, reasons);
  await q.query("DELETE FROM item_barcodes WHERE organization_id = $1 AND item_id = $2", [orgId, id]);
  await q.query("DELETE FROM items WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return { ok: true };
}

export async function deleteSupplier(q: Queryable, orgId: string, id: string) {
  const found = await q.query("SELECT name FROM suppliers WHERE organization_id = $1 AND id = $2", [orgId, id]);
  const row = found.rows[0] as { name: string } | undefined;
  if (!row) throw new HttpError(404, "Поставщик не найден");
  const reasons: string[] = [];
  const docs = await documentsMentioning(q, orgId, id);
  if (docs.length) reasons.push(`есть в документах (${docs.map((doc) => label(doc.type, doc.number)).join(", ")})`);
  const products = await q.query("SELECT 1 FROM supplier_products WHERE organization_id = $1 AND supplier_id = $2 LIMIT 1", [orgId, id]);
  if (products.rows.length) reasons.push("есть номенклатура поставщика");
  refuse(`поставщика ${row.name}`, reasons);
  await q.query("DELETE FROM suppliers WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return { ok: true };
}

export async function deleteCustomer(q: Queryable, orgId: string, id: string) {
  const found = await q.query("SELECT name FROM customers WHERE organization_id = $1 AND id = $2", [orgId, id]);
  const row = found.rows[0] as { name: string } | undefined;
  if (!row) throw new HttpError(404, "Клиент не найден");
  const docs = await documentsMentioning(q, orgId, id);
  refuse(`клиента ${row.name}`, docs.length ? [`есть в документах (${docs.map((doc) => label(doc.type, doc.number)).join(", ")})`] : []);
  await q.query("DELETE FROM customers WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return { ok: true };
}

export async function deleteCompany(q: Queryable, orgId: string, id: string) {
  const found = await q.query("SELECT name FROM companies WHERE organization_id = $1 AND id = $2", [orgId, id]);
  const row = found.rows[0] as { name: string } | undefined;
  if (!row) throw new HttpError(404, "Организация не найдена");
  const docs = await q.query<{ type: string; number: number }>(
    "SELECT type, number FROM documents WHERE organization_id = $1 AND company_id = $2 ORDER BY number",
    [orgId, id],
  );
  refuse(
    `организацию ${row.name}`,
    docs.rows.length ? [`есть в документах (${docs.rows.map((doc) => label(doc.type, doc.number)).join(", ")})`] : [],
  );
  await q.query("DELETE FROM companies WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return { ok: true };
}

export async function deleteWarehouse(q: Queryable, orgId: string, id: string) {
  const found = await q.query<{ name: string; type: string }>(
    "SELECT name, type FROM warehouses WHERE organization_id = $1 AND id = $2",
    [orgId, id],
  );
  const row = found.rows[0];
  if (!row) throw new HttpError(404, "Склад не найден");
  if (row.type === "transit") throw new HttpError(400, "Нельзя удалить склад «в пути»");
  const reasons: string[] = [];
  const cells = await q.query("SELECT 1 FROM locations WHERE warehouse_id = $1 LIMIT 1", [id]);
  if (cells.rows.length) reasons.push("есть ячейки");
  const stock = await q.query("SELECT 1 FROM balances WHERE organization_id = $1 AND warehouse_id = $2 LIMIT 1", [orgId, id]);
  if (stock.rows.length) reasons.push("есть остаток");
  const users = await q.query("SELECT 1 FROM users WHERE organization_id = $1 AND warehouse_id = $2 LIMIT 1", [orgId, id]);
  if (users.rows.length) reasons.push("к складу привязан пользователь");
  const accounts = await q.query(
    "SELECT 1 FROM marketplace_accounts WHERE organization_id = $1 AND (own_warehouse_id = $2 OR fbo_warehouse_id = $2) LIMIT 1",
    [orgId, id],
  );
  if (accounts.rows.length) reasons.push("склад указан в кабинете площадки");
  const docs = await documentsMentioning(q, orgId, id);
  if (docs.length) reasons.push(`есть в документах (${docs.map((doc) => label(doc.type, doc.number)).join(", ")})`);
  refuse(`склад ${row.name}`, reasons);
  await q.query("DELETE FROM warehouses WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return { ok: true };
}

export async function deleteLocation(q: Queryable, orgId: string, id: string) {
  const found = await q.query<{ code: string; warehouse_id: string }>(
    `SELECT l.code, l.warehouse_id FROM locations l
     JOIN warehouses w ON w.id = l.warehouse_id
     WHERE w.organization_id = $1 AND l.id = $2`,
    [orgId, id],
  );
  const row = found.rows[0];
  if (!row) throw new HttpError(404, "Ячейка не найдена");
  const reasons: string[] = [];
  const stock = await q.query("SELECT 1 FROM balances WHERE organization_id = $1 AND location_id = $2 LIMIT 1", [orgId, id]);
  if (stock.rows.length) reasons.push("есть остаток");
  const ledger = await q.query("SELECT 1 FROM ledger_entries WHERE organization_id = $1 AND location_id = $2 LIMIT 1", [orgId, id]);
  if (ledger.rows.length) reasons.push("есть складские движения");
  const orders = await q.query(
    `SELECT 1 FROM marketplace_order_lines l
     JOIN marketplace_orders o ON o.id = l.order_id
     WHERE o.organization_id = $1 AND l.location_id = $2 LIMIT 1`,
    [orgId, id],
  );
  if (orders.rows.length) reasons.push("есть в заказах площадки");
  const docs = await documentsMentioning(q, orgId, id);
  if (docs.length) reasons.push(`есть в документах (${docs.map((doc) => label(doc.type, doc.number)).join(", ")})`);
  refuse(`ячейку ${row.code}`, reasons);
  await q.query("DELETE FROM locations WHERE id = $1 AND warehouse_id = $2", [id, row.warehouse_id]);
  return { ok: true };
}
