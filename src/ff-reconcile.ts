import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cleanWarehouseName, wbSupplyStatusName } from "./wb-status.js";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { start } from "./history.js";
import { ffFbsStart, mergeFfFbsOrders } from "./ff-import.js";

// Сверка с фулфилментом: наши отгрузки на ФФ vs приёмка ФФ; отгрузки ФФ на WB vs приёмка WB.
const DIR = join(process.cwd(), "data");
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function save(f: string, v: unknown) { mkdirSync(DIR, { recursive: true }); writeFileSync(f, JSON.stringify(v)); }

function ffBase() {
  const c = readJson<{ url: string; token: string } | null>(join(DIR, "ff-config.json"), null);
  if (!c?.url || !c.token) throw new HttpError(400, "Не задан адрес и токен фулфилмента");
  return c.url + "/api/" + c.token;
}
async function list(base: string, path: string, query = "") {
  const out: Row[] = [];
  for (let page = 1; page <= 1000; page++) {
    const res = await fetch(`${base}/${path}/?limit=30&page=${page}${query}`, { signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new HttpError(502, "Celicom HTTP " + res.status + " " + path);
    const j = (await res.json()) as { data?: Record<string, Row> | Row[] };
    const l = Array.isArray(j.data) ? j.data : Object.values(j.data ?? {});
    out.push(...l);
    if (l.length < 30) break;
    await sleep(700);
  }
  return out;
}
// Позиции документа Celicom: поля называются по-разному, берём что есть.
function lines(d: Row) {
  const src = (d.items ?? d.products ?? d.goods ?? d.positions ?? []) as Row[] | Record<string, Row>;
  const arr = Array.isArray(src) ? src : Object.values(src);
  return arr.map((x) => ({
    barcode: str(x.barcode ?? (x.product as Row)?.barcode),
    article: str(x.article ?? x.sku ?? x.vendor_code),
    plan: num(x.count ?? x.quantity ?? x.plan_count ?? x.qty),
    fact: num(x.fact_count ?? x.accepted ?? x.count_fact ?? x.accepted_count ?? x.count ?? x.quantity),
  }));
}

export function startFfIncomes() {
  return start("ff-incomes", async (p) => {
    const base = ffBase();
    p("Поступления");
    let incomes: Row[] = [];
    try { incomes = await list(base, "incomes/list"); } catch (e) { p("incomes: " + (e as Error).message); }
    p("Транзит");
    let transit: Row[] = [];
    try { transit = await list(base, "transitin/list"); } catch (e) { p("transitin: " + (e as Error).message); }
    const docs = [...incomes.map((d) => ({ kind: "income", d })), ...transit.map((d) => ({ kind: "transit", d }))].map(({ kind, d }) => ({
      kind, id: str(d.id ?? d.income_id ?? d.transit_id), date: str(d.date ?? d.date_time ?? d.created_at), status: str(d.status), lines: lines(d),
    }));
    save(join(DIR, "ff-incomes.json"), { at: new Date().toISOString(), docs });
    const other: Record<string, unknown> = { at: new Date().toISOString() };
    for (const k of ["transferorders", "returnorders"]) { p(k); try { other[k] = await list(base, k + "/list"); } catch (e) { other[k] = []; p(k + ": " + (e as Error).message); } }
    save(join(DIR, "ff-other.json"), other);
    // Заказы FBS, собранные и отгруженные со склада ФФ, — только начиная с даты ffFbsStart() (см. ff-import.ts).
    p("Заказы FBS");
    let fbs = 0;
    try {
      const from = ffFbsStart(); const to = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
      const rows = await list(base, "orders/list", "&status_date=" + encodeURIComponent(JSON.stringify([from, to])));
      fbs = mergeFfFbsOrders(rows);
    } catch (e) { p("orders: " + (e as Error).message); }
    return `Готово: ${incomes.length} поступлений, ${transit.length} транзитов, ${(other.transferorders as Row[]).length} перемещений, ${fbs} заказов FBS`;
  });
}

const GREEN_TEA = /00[89]$/;

export async function ffReconcile(q: Queryable, orgId: string) {
  const items = await q.query<{ id: string; sku: string; name: string; barcode: string }>("SELECT id, sku, name, barcode FROM items WHERE organization_id = $1", [orgId]);
  const keys = new Map<string, string>();
  for (const i of items.rows) for (const k of [i.sku, i.barcode]) if (k) keys.set(k, i.id);
  const sent = await q.query<{ item_id: string; qty: string }>(
    `SELECT l.item_id, SUM(l.on_hand_delta) AS qty FROM ledger_entries l
       JOIN warehouses w ON w.id = l.warehouse_id JOIN documents d ON d.id = l.document_id
      WHERE l.organization_id = $1 AND w.type = 'fulfillment' AND l.on_hand_delta > 0 AND d.type IN ('receipt', 'transfer')
      GROUP BY l.item_id`, [orgId]);
  type Acc = { itemId: string; sku: string; name: string; sentDocs: number; sentManual: number; ffAccepted: number; ffPlan: number; ffShipped: number; wbAccepted: number;
    ffTransfers: number; ffReturns: number; pickup: number; ffStock: number; manualMonths: Record<string, number>; ffMonths: Record<string, number> };
  const row = new Map<string, Acc>();
  const get = (id: string) => {
    let r = row.get(id);
    if (!r) { const it = items.rows.find((i) => i.id === id); r = { itemId: id, sku: it?.sku ?? id.replace(/^\?:/, ""), name: it?.name ?? "", sentDocs: 0, sentManual: 0, ffAccepted: 0, ffPlan: 0, ffShipped: 0, wbAccepted: 0, ffTransfers: 0, ffReturns: 0, pickup: 0, ffStock: 0, manualMonths: {}, ffMonths: {} }; row.set(id, r); }
    return r;
  };
  const key = (...k: string[]) => k.map((x) => keys.get(x)).find(Boolean) ?? "?:" + (k.find(Boolean) ?? "");
  for (const s of sent.rows) get(s.item_id).sentDocs += num(s.qty);
  for (const m of readJson<{ sku: string; barcode: string; total: number; months?: Record<string, number> }[]>(join(DIR, "manual-receipts.json"), [])) {
    const r = get(key(m.barcode, m.sku)); r.sentManual += num(m.total); for (const [k, v] of Object.entries(m.months ?? {})) r.manualMonths[k] = num(r.manualMonths[k]) + num(v);
  }
  const inc = readJson<{ at: string; docs: { kind: string; date: string; lines: { barcode: string; article: string; plan: number; fact: number }[] }[] } | null>(join(DIR, "ff-incomes.json"), null);
  for (const d of inc?.docs ?? []) for (const l of d.lines) { const r = get(key(l.barcode, l.article)); r.ffAccepted += l.fact; r.ffPlan += l.plan; const m = d.date.slice(0, 7); r.ffMonths[m] = num(r.ffMonths[m]) + l.fact; }
  const other = readJson<{ transferorders?: Row[]; returnorders?: Row[] }>(join(DIR, "ff-other.json"), {});
  for (const t of other.transferorders ?? []) for (const l of lines(t)) get(key(l.barcode, l.article)).ffTransfers += l.plan;
  for (const t of other.returnorders ?? []) for (const l of lines(t)) get(key(l.barcode, l.article)).ffReturns += l.plan;
  const stocks = readJson<{ rows: { article: string; barcodes: string[]; count: number }[] }>(join(DIR, "ff-stocks.json"), { rows: [] });
  for (const s of stocks.rows) get(key(...s.barcodes, s.article)).ffStock += num(s.count);

  const ff = readJson<{ rows: { id: number; date: string; target: string; wbSupplyId: string; wbWarehouse: string; status: string; qty: number; items: { barcode: string; count: number }[] }[] }>(join(DIR, "ff-shipments.json"), { rows: [] });
  for (const s of ff.rows) if (!s.wbSupplyId) for (const i of s.items) get(key(i.barcode)).pickup += num(i.count);
  const sup = readJson<{ rows: { supplyId: string; preorderId: string; factDate: string; status: string; goods: { barcode: string; vendorCode: string; quantity: number; accepted: number }[] }[] }>(join(DIR, "wb-supplies.json"), { rows: [] });
  const supById = new Map<string, (typeof sup.rows)[number]>();
  for (const s of sup.rows) { supById.set(str(s.supplyId), s); if (num(s.preorderId)) supById.set(str(s.preorderId), s); }
  const supplies = ff.rows.filter((s) => s.wbSupplyId).map((s) => {
    const w = supById.get(s.wbSupplyId);
    const lines = new Map<string, { barcode: string; ff: number; wb: number }>();
    for (const i of s.items) { const l = lines.get(i.barcode) ?? { barcode: i.barcode, ff: 0, wb: 0 }; l.ff += num(i.count); lines.set(i.barcode, l); }
    for (const g of w?.goods ?? []) { const l = lines.get(g.barcode) ?? { barcode: g.barcode, ff: 0, wb: 0 }; l.wb += num(g.accepted ?? g.quantity); lines.set(g.barcode, l); }
    for (const l of lines.values()) { const r = get(key(l.barcode)); r.ffShipped += l.ff; r.wbAccepted += l.wb; }
    const ffQty = s.items.reduce((a, b) => a + num(b.count), 0);
    const wbQty = (w?.goods ?? []).reduce((a, g) => a + num(g.accepted ?? g.quantity), 0);
    return { ffId: s.id, date: s.date, wbSupplyId: s.wbSupplyId, wbWarehouse: cleanWarehouseName(s.wbWarehouse), ffStatus: s.status, found: !!w, wbStatus: wbSupplyStatusName(w?.status), ffQty, wbQty, diff: wbQty - ffQty,
      lines: [...lines.values()].filter((l) => l.ff !== l.wb).map((l) => ({ ...l, sku: items.rows.find((i) => i.id === keys.get(l.barcode))?.sku ?? l.barcode })) };
  });
  const rows = [...row.values()].map((r) => ({ ...r, diffAccept: r.ffAccepted - Math.max(r.sentDocs, r.sentManual), diffWb: r.wbAccepted - r.ffShipped,
    realReceipts: r.ffAccepted - r.ffTransfers, identity: r.ffAccepted - r.ffTransfers - r.ffReturns - r.ffShipped - r.pickup - r.ffStock,
    note: GREEN_TEA.test(r.sku) ? "Зелёный чай: остаток на ФФ = 0" : "" })).sort((a, b) => a.sku.localeCompare(b.sku));
  return { incomesAt: inc?.at ?? "", rows, supplies: supplies.sort((a, b) => b.date.localeCompare(a.date)) };
}
