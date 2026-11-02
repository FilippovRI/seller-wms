import type { Queryable } from "./db.js";
import { ffAdjustState, type Claim } from "./ff-adjust.js";

// Акт расхождений с фулфилментом: только количества (без сумм).
export const FF_COUNTERPARTY = "Фулфилмент Альфа";
export type ActRow = { sku: string; name: string; expected: number; actual: number; diff: number; reason: string };

/** Строки акта: открытые/отправленные претензии, а если их нет — текущие недостачи по сверке ФФ. */
export function actRows(claims: Claim[], rows: { itemId: string; sku: string; name: string; api: number; shortage: number }[]): ActRow[] {
  const by = new Map(rows.map((r) => [r.itemId, r]));
  const active = claims.filter((c) => (c.status === "open" || c.status === "sent") && c.qty > 0);
  const src = active.length
    ? active.map((c) => ({ r: by.get(c.itemId), sku: c.sku, qty: c.qty, reason: c.reason }))
    : rows.filter((r) => r.shortage > 0).map((r) => ({ r, sku: r.sku, qty: r.shortage, reason: "Недостача по сверке с ФФ" }));
  return src.map((x) => { const actual = Math.max(0, x.r?.api ?? 0); return { sku: x.sku, name: x.r?.name ?? "", expected: actual + x.qty, actual, diff: -x.qty, reason: x.reason }; })
    .sort((a, b) => a.diff - b.diff || a.sku.localeCompare(b.sku));
}

export async function ffAct(q: Queryable, orgId: string, today = new Date().toISOString().slice(0, 10)) {
  const st = await ffAdjustState(q, orgId);
  const c = (await q.query<{ name: string; inn: string; kpp: string }>("SELECT name, inn, kpp FROM companies WHERE organization_id = $1 ORDER BY is_primary DESC, name LIMIT 1", [orgId])).rows[0];
  const rows = actRows(st.claims, st.rows);
  return { number: "ФФ-" + today.replace(/-/g, ""), date: today, company: { name: c?.name ?? "", inn: c?.inn ?? "", kpp: c?.kpp ?? "" }, counterparty: FF_COUNTERPARTY, warehouse: st.warehouse.name,
    rows, totals: { expected: rows.reduce((a, r) => a + r.expected, 0), actual: rows.reduce((a, r) => a + r.actual, 0), diff: rows.reduce((a, r) => a + r.diff, 0) } };
}
