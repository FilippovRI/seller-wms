import type { Queryable } from "./db.js";
import { asJson } from "./http.js";

interface Line {
  itemId?: string;
  qty?: number;
}

const journalTitle: Record<string, string> = {
  receipt: "Поступление",
  supplier_return: "Возврат поставщику",
  sale: "Реализация",
  shipment: "Реализация",
  customer_return: "Возврат клиента",
};

export async function partyStatement(
  q: Queryable,
  orgId: string,
  spec: { incoming: string[]; outgoing: string[]; party: "supplier" | "customer"; from: string; to: string },
) {
  const types = [...spec.incoming, ...spec.outgoing];
  const params: unknown[] = [orgId, ...types];
  const typeSql = types.map((_, index) => `$${index + 2}`).join(", ");
  let where = `d.organization_id = $1 AND d.type IN (${typeSql}) AND d.status IN ('posted', 'in_transit', 'received')`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(spec.from)) {
    params.push(spec.from);
    where += ` AND d.created_at >= $${params.length}::date`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(spec.to)) {
    params.push(spec.to);
    where += ` AND d.created_at < ($${params.length}::date + interval '1 day')`;
  }
  const docs = await q.query<{
    id: string;
    number: number;
    type: string;
    created_at: string;
    payload: unknown;
    responsible_login: string | null;
    supplier_name: string | null;
    customer_name: string | null;
  }>(
    `SELECT d.id, d.number, d.type, d.created_at, d.payload, u.login AS responsible_login,
            s.name AS supplier_name, c.name AS customer_name
     FROM documents d
     LEFT JOIN users u ON u.id = d.responsible_user_id
     LEFT JOIN suppliers s ON s.id::text = d.payload->>'supplierId'
     LEFT JOIN customers c ON c.id::text = d.payload->>'customerId'
     WHERE ${where}
     ORDER BY d.created_at, d.number`,
    params,
  );
  const items = await q.query<{ id: string; sku: string; name: string }>(
    "SELECT id, sku, name FROM items WHERE organization_id = $1",
    [orgId],
  );
  const names = new Map(items.rows.map((item) => [item.id, item]));
  const rows = [];
  for (const doc of docs.rows) {
    const payload = asJson<{ lines?: Line[] }>(doc.payload);
    const party = spec.party === "supplier" ? doc.supplier_name || "Без поставщика" : doc.customer_name || "Без клиента";
    const incomingType = spec.incoming.includes(doc.type);
    for (const line of payload.lines ?? []) {
      const item = line.itemId ? names.get(line.itemId) : undefined;
      const qty = Number(line.qty ?? 0);
      if (!qty) continue;
      rows.push({
        party,
        documentId: doc.id,
        number: Number(doc.number),
        type: doc.type,
        typeLabel: journalTitle[doc.type] ?? doc.type,
        date: doc.created_at,
        responsible: doc.responsible_login,
        sku: item?.sku ?? "",
        name: item?.name ?? "",
        incoming: incomingType ? qty : 0,
        outgoing: incomingType ? 0 : qty,
      });
    }
  }
  return { rows };
}
