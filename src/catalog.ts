import { randomUUID } from "node:crypto";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";

export async function scanBarcodes(q: Queryable, itemId: string, primary: string): Promise<string[]> {
  const rows = await q.query<{ barcode: string }>("SELECT barcode FROM item_barcodes WHERE item_id = $1 ORDER BY barcode", [itemId]);
  return [...new Set([primary, ...rows.rows.map((row) => row.barcode)])];
}

export async function resolveSaleCode(q: Queryable, orgId: string, platform: string, code: string): Promise<string | null> {
  const own = await q.query<{ id: string }>("SELECT id FROM items WHERE organization_id = $1 AND sku = $2", [orgId, code]);
  if (own.rows[0]) return own.rows[0].id;
  if (platform !== "wildberries" && platform !== "ozon") return null;
  const card = await q.query<{ item_id: string | null }>(
    "SELECT item_id FROM marketplace_products WHERE organization_id = $1 AND platform = $2 AND article = $3",
    [orgId, platform, code],
  );
  return card.rows[0]?.item_id ?? null;
}

export async function listItems(q: Queryable, orgId: string) {
  const items = await q.query<{ id: string; sku: string; name: string; barcode: string; requires_marking: boolean }>(
    "SELECT id, sku, name, barcode, requires_marking FROM items WHERE organization_id = $1 ORDER BY sku",
    [orgId],
  );
  const barcodes = await q.query<{ item_id: string; barcode: string }>(
    "SELECT item_id, barcode FROM item_barcodes WHERE organization_id = $1",
    [orgId],
  );
  const suppliers = await q.query(
    `SELECT p.id, p.supplier_id, p.item_id, p.sku, p.name, p.barcode, s.name AS supplier_name
     FROM supplier_products p JOIN suppliers s ON s.id = p.supplier_id
     WHERE p.organization_id = $1 ORDER BY s.name, p.sku`,
    [orgId],
  );
  const cards = await q.query(
    `SELECT id, item_id, platform, article, title, description, barcode
     FROM marketplace_products WHERE organization_id = $1 ORDER BY platform, article`,
    [orgId],
  );
  return {
    items: items.rows.map((item) => ({
      ...item,
      barcodes: [...new Set([item.barcode, ...barcodes.rows.filter((row) => row.item_id === item.id).map((row) => row.barcode)])],
      supplierProducts: suppliers.rows.filter((row) => row.item_id === item.id),
      marketplaceProducts: cards.rows.filter((row) => row.item_id === item.id),
    })),
  };
}

async function assertBarcodeFree(q: Queryable, orgId: string, barcode: string, itemId?: string) {
  const own = await q.query<{ id: string }>("SELECT id FROM items WHERE organization_id = $1 AND barcode = $2", [orgId, barcode]);
  if (own.rows[0] && own.rows[0].id !== itemId) throw new HttpError(400, "Штрихкод уже занят другой номенклатурой");
  const extra = await q.query<{ item_id: string }>("SELECT item_id FROM item_barcodes WHERE organization_id = $1 AND barcode = $2", [orgId, barcode]);
  if (extra.rows[0] && extra.rows[0].item_id !== itemId) throw new HttpError(400, "Штрихкод уже занят другой номенклатурой");
}

export async function createItem(
  q: Queryable,
  orgId: string,
  input: { sku: string; name: string; barcode: string; barcodes: string[]; requiresMarking: boolean },
) {
  const id = randomUUID();
  const codes = [...new Set([input.barcode, ...input.barcodes].map((code) => code.trim()).filter(Boolean))];
  for (const code of codes) await assertBarcodeFree(q, orgId, code);
  await q.query(
    `INSERT INTO items (id, organization_id, sku, name, barcode, requires_marking) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, orgId, input.sku, input.name, input.barcode, input.requiresMarking],
  );
  for (const code of codes) {
    await q.query("INSERT INTO item_barcodes (organization_id, item_id, barcode) VALUES ($1, $2, $3)", [orgId, id, code]);
  }
  return { id };
}

export async function addItemBarcode(q: Queryable, orgId: string, itemId: string, barcode: string) {
  const item = await q.query("SELECT id FROM items WHERE organization_id = $1 AND id = $2", [orgId, itemId]);
  if (!item.rows[0]) throw new HttpError(404, "Номенклатура не найдена");
  await assertBarcodeFree(q, orgId, barcode, itemId);
  await q.query(
    "INSERT INTO item_barcodes (organization_id, item_id, barcode) VALUES ($1, $2, $3) ON CONFLICT (organization_id, barcode) DO NOTHING",
    [orgId, itemId, barcode],
  );
  return { itemId, barcode };
}

export async function removeItemBarcode(q: Queryable, orgId: string, itemId: string, barcode: string) {
  const item = await q.query<{ barcode: string }>("SELECT barcode FROM items WHERE organization_id = $1 AND id = $2", [orgId, itemId]);
  if (!item.rows[0]) throw new HttpError(404, "Номенклатура не найдена");
  if (item.rows[0].barcode === barcode) throw new HttpError(400, "Основной штрихкод нельзя удалить");
  await q.query("DELETE FROM item_barcodes WHERE organization_id = $1 AND item_id = $2 AND barcode = $3", [orgId, itemId, barcode]);
  return { itemId, barcode };
}

export async function addSupplierProduct(
  q: Queryable,
  orgId: string,
  input: { supplierId: string; itemId: string; sku: string; name: string; barcode: string },
) {
  const supplier = await q.query("SELECT id FROM suppliers WHERE organization_id = $1 AND id = $2", [orgId, input.supplierId]);
  if (!supplier.rows[0]) throw new HttpError(400, "Поставщик не найден");
  const item = await q.query("SELECT id FROM items WHERE organization_id = $1 AND id = $2", [orgId, input.itemId]);
  if (!item.rows[0]) throw new HttpError(400, "Номенклатура не найдена");
  const id = randomUUID();
  try {
    await q.query(
      `INSERT INTO supplier_products (id, organization_id, supplier_id, item_id, sku, name, barcode)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, orgId, input.supplierId, input.itemId, input.sku, input.name, input.barcode],
    );
  } catch (error) {
    if (isUnique(error)) throw new HttpError(400, "У этого поставщика такой артикул уже есть");
    throw error;
  }
  return { id };
}

export async function addMarketplaceProduct(
  q: Queryable,
  orgId: string,
  input: { platform: string; itemId: string; article: string; title: string; description: string; barcode: string },
) {
  if (input.platform !== "wildberries" && input.platform !== "ozon") throw new HttpError(400, "Площадка: wildberries или ozon");
  const item = await q.query("SELECT id FROM items WHERE organization_id = $1 AND id = $2", [orgId, input.itemId]);
  if (!item.rows[0]) throw new HttpError(400, "Номенклатура не найдена");
  const id = randomUUID();
  try {
    await q.query(
      `INSERT INTO marketplace_products (id, organization_id, item_id, platform, article, title, description, barcode)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, orgId, input.itemId, input.platform, input.article, input.title, input.description, input.barcode],
    );
  } catch (error) {
    if (isUnique(error)) throw new HttpError(400, "Карточка с таким артикулом на этой площадке уже есть");
    throw error;
  }
  return { id };
}

function isUnique(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "23505";
}
