import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { saveDocument } from "./store.js";

// Перенос истории фулфилмента (Celicom) в учёт: приёмки -> receipt, отгрузки на WB/самовывоз и внутренние перемещения -> sale (расход со склада ФФ).
// Идемпотентно по external_id (cel:income:N, cel:ship:N, cel:transfer:N). Затрагивает только склад типа fulfillment; НВРСК не трогается.
const DIR = join(process.cwd(), "data");
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(join(DIR, f)) ? JSON.parse(readFileSync(join(DIR, f), "utf8")) : d; } catch { return d; } }

interface Ev { ext: string; date: string; kind: "in" | "out"; type: string; comment: string; lines: { barcode: string; article: string; qty: number }[] }

function events(): Ev[] {
  const ev: Ev[] = [];
  const inc = readJson<{ docs: { kind: string; id: string; date: string; lines: { barcode: string; article: string; fact: number }[] }[] }>("ff-incomes.json", { docs: [] });
  for (const d of inc.docs) ev.push({ ext: `cel:${d.kind}:${d.id}`, date: d.date, kind: "in", type: "receipt", comment: d.kind === "income" ? "Приёмка ФФ" : "Транзит ФФ", lines: d.lines.map((l) => ({ barcode: l.barcode, article: l.article, qty: l.fact })) });
  const ff = readJson<{ rows: { id: number; date: string; shipped: string; target: string; wbSupplyId: string; comment: string; items: { barcode: string; name: string; count: number }[] }[] }>("ff-shipments.json", { rows: [] });
  for (const s of ff.rows) ev.push({ ext: `cel:ship:${s.id}`, date: s.shipped && !s.shipped.startsWith("0000") ? s.shipped : s.date, kind: "out", type: "sale",
    comment: s.wbSupplyId ? `Отгрузка ФФ на WB, поставка ${s.wbSupplyId}` : `Самовывоз с ФФ ${s.comment ?? ""}`.trim(),
    lines: s.items.map((i) => ({ barcode: i.barcode, article: (str(i.name).match(/[A-Za-z]+[A-Za-z]*-\d+/) ?? [""])[0], qty: num(i.count) })) });
  const other = readJson<{ transferorders?: Row[] }>("ff-other.json", {});
  for (const t of other.transferorders ?? []) ev.push({ ext: `cel:transfer:${str(t.id)}`, date: str(t.date_time), kind: "out", type: "sale", comment: `Перемещение внутри ФФ ${str(t.comment)}`.trim(),
    lines: ((t.items as Row[]) ?? []).map((i) => ({ barcode: str(i.barcode), article: str(i.article), qty: num(i.count) })) });
  // В один момент сначала приход, потом расход.
  return ev.filter((e) => e.date && e.lines.length).sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === "in" ? -1 : 1));
}

const ts = (d: string) => d.replace(" ", "T") + (d.length <= 10 ? "T12:00:00+03:00" : "+03:00");

export async function importFfHistory(q: Queryable, orgId: string, userId: string | null) {
  const wh = await q.query<{ id: string }>("SELECT id FROM warehouses WHERE organization_id = $1 AND type = 'fulfillment' ORDER BY name LIMIT 1", [orgId]);
  const warehouseId = wh.rows[0]?.id;
  if (!warehouseId) throw new HttpError(400, "Нет склада фулфилмента");
  const items = await q.query<{ id: string; sku: string; barcode: string }>("SELECT id, sku, barcode FROM items WHERE organization_id = $1", [orgId]);
  const keys = new Map<string, string>();
  for (const i of items.rows) for (const k of [i.sku, i.barcode]) if (k) keys.set(k, i.id);
  const stocks = readJson<{ rows: { article: string; barcodes: string[]; count: number }[] }>("ff-stocks.json", { rows: [] });
  for (const s of stocks.rows) { const id = keys.get(s.article) ?? s.barcodes.map((b) => keys.get(b)).find(Boolean); if (id) for (const b of s.barcodes) if (!keys.has(b)) keys.set(b, id); }
  const done = new Set((await q.query<{ external_id: string }>("SELECT external_id FROM documents WHERE organization_id = $1 AND external_id LIKE 'cel:%'", [orgId])).rows.map((r) => r.external_id));
  const bal = new Map<string, number>();
  for (const r of (await q.query<{ item_id: string; q: string }>("SELECT item_id, SUM(on_hand_delta) AS q FROM ledger_entries WHERE organization_id = $1 AND warehouse_id = $2 GROUP BY item_id", [orgId, warehouseId])).rows) bal.set(r.item_id, num(r.q));
  let created = 0, skipped = 0;
  const unknown = new Map<string, number>();
  const shortage: { ext: string; date: string; sku: string; need: number; had: number }[] = [];
  const sku = (id: string) => items.rows.find((i) => i.id === id)?.sku ?? id;
  for (const e of events()) {
    if (done.has(e.ext)) { skipped++; continue; }
    const agg = new Map<string, number>();
    for (const l of e.lines) {
      const id = keys.get(l.barcode) ?? keys.get(l.article);
      if (!id) { const k = l.article || l.barcode; unknown.set(k, (unknown.get(k) ?? 0) + l.qty); continue; }
      if (l.qty > 0) agg.set(id, (agg.get(id) ?? 0) + l.qty);
    }
    let lines = [...agg].map(([itemId, qty]) => ({ itemId, qty }));
    if (e.kind === "out") lines = lines.map((l) => { const had = bal.get(l.itemId) ?? 0; if (had < l.qty) shortage.push({ ext: e.ext, date: e.date, sku: sku(l.itemId), need: l.qty, had }); return { ...l, qty: Math.min(l.qty, Math.max(had, 0)) }; }).filter((l) => l.qty > 0);
    const payload = { warehouseId, date: e.date, source: "celicom", comment: e.comment, lines };
    // Для склада ФФ домен допускает только fulfillment_sync (абсолютный остаток): передаём новый баланс.
    const command = !lines.length ? null : { type: "fulfillment_sync" as const, warehouseId, lines: lines.map((l) => ({ itemId: l.itemId, onHand: Math.max(0, (bal.get(l.itemId) ?? 0) + (e.kind === "in" ? l.qty : -l.qty)) })) };
    const saved = await saveDocument(q, orgId, { type: e.type, status: "posted", payload, externalId: e.ext, responsibleUserId: userId, command });
    await q.query("UPDATE documents SET created_at = $1 WHERE id = $2", [ts(e.date), saved.id]);
    await q.query("UPDATE ledger_entries SET created_at = $1 WHERE document_id = $2", [ts(e.date), saved.id]);
    for (const l of lines) bal.set(l.itemId, (bal.get(l.itemId) ?? 0) + (e.kind === "in" ? l.qty : -l.qty));
    created++;
  }
  const compare = stocks.rows.map((s) => { const id = keys.get(s.article) ?? s.barcodes.map((b) => keys.get(b)).find(Boolean); const sys = id ? bal.get(id) ?? 0 : 0; return { sku: s.article, system: sys, api: num(s.count), diff: sys - num(s.count) }; })
    .filter((r) => r.system || r.api);
  return { warehouseId, created, skipped, unknown: Object.fromEntries(unknown), shortage, compare };
}
