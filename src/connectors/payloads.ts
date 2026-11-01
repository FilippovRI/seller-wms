export interface RemoteOrder {
  externalId: string;
  lines: { sku: string; qty: number }[];
}

export function buildOzonStockBody(warehouseId: string, rows: { sku: string; available: number }[]) {
  return {
    stocks: rows.map((row) => ({
      offer_id: row.sku,
      stock: row.available,
      warehouse_id: Number(warehouseId),
    })),
  };
}

export function buildWbStockBody(rows: { sku: string; available: number }[]) {
  return { stocks: rows.map((row) => ({ sku: row.sku, amount: row.available })) };
}

export function buildYmStockBody(rows: { sku: string; available: number }[]) {
  return {
    skus: rows.map((row) => ({
      sku: row.sku,
      items: [{ count: row.available, type: "FIT" }],
    })),
  };
}

export function parseOzonPostings(body: unknown): RemoteOrder[] {
  const postings = asRecord(body).result && asRecord(asRecord(body).result).postings;
  if (!Array.isArray(postings)) return [];
  return postings.map((posting) => {
    const row = asRecord(posting);
    const products = Array.isArray(row.products) ? row.products : [];
    return {
      externalId: String(row.posting_number ?? ""),
      lines: products.map((product) => {
        const item = asRecord(product);
        return { sku: String(item.offer_id ?? ""), qty: Number(item.quantity ?? 0) };
      }),
    };
  }).filter((order) => order.externalId && order.lines.length > 0);
}

export function parseWbOrders(body: unknown): RemoteOrder[] {
  const orders = asRecord(body).orders;
  if (!Array.isArray(orders)) return [];
  return orders.map((order) => {
    const row = asRecord(order);
    return {
      externalId: String(row.id ?? ""),
      lines: [{ sku: String(row.article ?? ""), qty: Number(row.quantity ?? 1) }],
    };
  }).filter((order) => order.externalId && order.lines[0]?.sku);
}

export function parseYmOrders(body: unknown): RemoteOrder[] {
  const orders = asRecord(body).orders;
  if (!Array.isArray(orders)) return [];
  return orders.map((order) => {
    const row = asRecord(order);
    const items = Array.isArray(row.items) ? row.items : [];
    return {
      externalId: String(row.id ?? ""),
      lines: items.map((item) => {
        const product = asRecord(item);
        return { sku: String(product.offerId ?? ""), qty: Number(product.count ?? 0) };
      }),
    };
  }).filter((order) => order.externalId && order.lines.length > 0);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
