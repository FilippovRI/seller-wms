import type { Queryable } from "./db.js";

function like(value: string) {
  return `%${value.replace(/[%_\\]/g, "")}%`;
}

export async function searchCatalog(q: Queryable, orgId: string, text: string) {
  const query = text.trim();
  if (query.length < 1) return { items: [], documents: [], locations: [] };
  const pattern = like(query);
  const items = await q.query<{ id: string; sku: string; name: string; barcode: string }>(
    `SELECT DISTINCT i.id, i.sku, i.name, i.barcode
     FROM items i
     LEFT JOIN item_barcodes b ON b.item_id = i.id
     LEFT JOIN supplier_products sp ON sp.item_id = i.id
     LEFT JOIN marketplace_products mp ON mp.item_id = i.id
     WHERE i.organization_id = $1 AND (
       i.sku ILIKE $2 OR i.name ILIKE $2 OR i.barcode ILIKE $2
       OR COALESCE(b.barcode, '') ILIKE $2
       OR COALESCE(sp.sku, '') ILIKE $2 OR COALESCE(sp.name, '') ILIKE $2 OR COALESCE(sp.barcode, '') ILIKE $2
       OR COALESCE(mp.article, '') ILIKE $2 OR COALESCE(mp.title, '') ILIKE $2 OR COALESCE(mp.barcode, '') ILIKE $2
     )
     ORDER BY i.sku
     LIMIT 12`,
    [orgId, pattern],
  );
  const documents = await q.query<{ id: string; type: string; number: number; status: string }>(
    `SELECT d.id, d.type, d.number, d.status
     FROM documents d
     LEFT JOIN users u ON u.id = d.responsible_user_id
     WHERE d.organization_id = $1 AND (
       d.number::text ILIKE $2
       OR COALESCE(d.external_id, '') ILIKE $2
       OR d.type ILIKE $2
       OR COALESCE(u.login, '') ILIKE $2
     )
     ORDER BY d.number DESC
     LIMIT 12`,
    [orgId, pattern],
  );
  const locations = await q.query<{ id: string; code: string; barcode: string; warehouse_name: string }>(
    `SELECT l.id, l.code, l.barcode, w.name AS warehouse_name
     FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
     WHERE w.organization_id = $1 AND (l.code ILIKE $2 OR l.barcode ILIKE $2 OR w.name ILIKE $2)
     ORDER BY w.name, l.code
     LIMIT 12`,
    [orgId, pattern],
  );
  return { items: items.rows, documents: documents.rows, locations: locations.rows };
}
