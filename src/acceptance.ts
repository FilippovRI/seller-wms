import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { shipReconcile } from "./ship-reconcile.js";

// Контроль приёмки WB: отгружено нами (документы ФФ / таблица «Отгрузки») против принятого WB.
// Только кэш (wb-supplies.json и т.п.) — новых запросов к WB нет, лимиты не затрагиваются.
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }

export type AccSupply = { supplyId?: unknown; preorderId?: unknown; createDate?: unknown; supplyDate?: unknown; factDate?: unknown; status?: unknown; warehouse?: unknown;
  goods?: { barcode?: unknown; vendorCode?: unknown; nmId?: unknown; quantity?: unknown; accepted?: unknown }[] };
export type AccFf = { wbSupplyId: string; items: { barcode: string; count: number }[] };
export type AccLine = { barcode: string; sku: string; nmId: string; shipped: number; accepted: number; diff: number };
export type AccRow = { supplyId: string; date: string; warehouse: string; status: string; channel: "ff" | "own"; basis: "ff" | "sheet" | "plan"; done: boolean; noData: boolean;
  shipped: number; accepted: number; diff: number; lines: AccLine[] };

export function acceptance(o: { supplies: AccSupply[]; ff: AccFf[]; sheet: Map<string, Map<string, number>>; skus?: Map<string, string>; from?: string; to?: string; channel?: string }) {
  const ffBy = new Map<string, Map<string, number>>();
  for (const f of o.ff) if (f.wbSupplyId) { const m = ffBy.get(str(f.wbSupplyId)) ?? new Map<string, number>(); for (const i of f.items ?? []) m.set(str(i.barcode), (m.get(str(i.barcode)) ?? 0) + num(i.count)); ffBy.set(str(f.wbSupplyId), m); }
  const rows: AccRow[] = [];
  for (const s of o.supplies) {
    const id = str(s.supplyId || s.preorderId); if (!id) continue;
    const date = str(s.factDate || s.supplyDate || s.createDate).slice(0, 10);
    if (o.from && date < o.from) continue; if (o.to && date > o.to) continue;
    const ffm = ffBy.get(id) ?? (s.supplyId ? ffBy.get(str(s.supplyId)) : undefined);
    const channel = ffm ? "ff" : "own";
    if (o.channel && o.channel !== channel) continue;
    const sh = ffm ?? o.sheet.get(id);
    const basis = ffm ? "ff" : sh ? "sheet" : "plan";
    // WB не заполнил приёмку (status 5, accepted = 0 по всем строкам) — это не недостача, а отсутствие данных.
    const noData = str(s.status) === "5" && (s.goods ?? []).some((g) => num(g.quantity) > 0) && !(s.goods ?? []).some((g) => num(g.accepted) > 0);
    const lines = new Map<string, AccLine>();
    const line = (b: string, nm = "", vc = "") => { let l = lines.get(b); if (!l) { l = { barcode: b, sku: o.skus?.get(b) || vc, nmId: nm, shipped: 0, accepted: 0, diff: 0 }; lines.set(b, l); } return l; };
    for (const g of s.goods ?? []) { const l = line(str(g.barcode), str(g.nmId), str(g.vendorCode)); l.accepted += num(g.accepted); if (!sh) l.shipped += num(g.quantity); }
    if (sh) for (const [b, q] of sh) line(b).shipped += q;
    const ls = [...lines.values()].map((l) => ({ ...l, diff: l.accepted - l.shipped })).filter((l) => l.shipped || l.accepted).sort((a, b) => a.diff - b.diff);
    const shipped = ls.reduce((a, l) => a + l.shipped, 0), accepted = ls.reduce((a, l) => a + l.accepted, 0);
    rows.push({ supplyId: id, date, warehouse: str(s.warehouse), status: str(s.status), channel, basis, done: str(s.status) === "5" && !noData, noData, shipped, accepted, diff: accepted - shipped, lines: ls });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const done = rows.filter((r) => r.done);
  const short = done.filter((r) => r.diff < 0);
  const items = new Map<string, { barcode: string; sku: string; shipped: number; accepted: number; diff: number; supplies: number }>();
  for (const r of done) for (const l of r.lines) { const i = items.get(l.barcode) ?? { barcode: l.barcode, sku: l.sku, shipped: 0, accepted: 0, diff: 0, supplies: 0 }; i.shipped += l.shipped; i.accepted += l.accepted; i.diff += l.diff; if (l.diff < 0) i.supplies++; items.set(l.barcode, i); }
  return { rows, items: [...items.values()].filter((i) => i.diff < 0).sort((a, b) => a.diff - b.diff),
    totals: { supplies: rows.length, done: done.length, shipped: done.reduce((a, r) => a + r.shipped, 0), accepted: done.reduce((a, r) => a + r.accepted, 0),
      noData: rows.filter((r) => r.noData).length, shortSupplies: short.length, shortQty: -short.reduce((a, r) => a + r.diff, 0), overQty: done.filter((r) => r.diff > 0).reduce((a, r) => a + r.diff, 0) } };
}

export function loadAcceptance(q: { from?: string; to?: string; channel?: string }, skus?: Map<string, string>) {
  const dir = join(process.cwd(), "data");
  const supplies = readJson<{ rows: AccSupply[] }>(join(dir, "wb-supplies.json"), { rows: [] }).rows;
  const ff = readJson<{ rows: AccFf[] }>(join(dir, "ff-shipments.json"), { rows: [] }).rows;
  const sheet = new Map<string, Map<string, number>>();
  const rec = shipReconcile();
  for (const m of [...rec.matched, ...rec.qtyDiff]) { const k = str(m.supplyId); const mm = sheet.get(k) ?? new Map<string, number>(); mm.set(str(m.barcode), (mm.get(str(m.barcode)) ?? 0) + num(m.qty)); sheet.set(k, mm); }
  return acceptance({ supplies, ff, sheet, skus, ...q });
}
