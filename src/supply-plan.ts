import { WB_SUPPLY_IN_TRANSIT, isExcludedWbSupply } from "./wb-status.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Планирование поставок на склады WB: скорость продаж по товару × складу, запас в днях, рекомендация к отгрузке.
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }

export type PlanSale = { date: string; nmId: string; warehouse: string; isReturn: boolean };
export type PlanStock = { nmId: string; warehouse: string; quantity: number };
export type PlanSupply = { supplyId?: unknown; preorderId?: unknown; status: string | number; factDate?: string; warehouse: string; goods: { nmId: string | number; quantity: number; accepted?: number | null }[] };
export type PlanItem = { nmId: string; sku: string; name: string; own: number; ff: number; itemId?: string | null };
export type PlanRow = { nmId: string; sku: string; name: string; warehouse: string; sold: number; perDay: number; wbStock: number; stockEstimated: boolean; transit: number;
  cover: number | null; need: number; fromFf: number; fromOwn: number; deficit: number; oosDays: number };

/** Статусы поставок WB 2–4 (запланировано, отгрузка разрешена, идёт приёмка) — товар в пути. */
const IN_TRANSIT = WB_SUPPLY_IN_TRANSIT;
const POOLED = /^склад wb( рф)?$/i;
const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/^(сц|скс|склад)\s+/i, "").trim();

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
/** Дни без продаж, похожие на отсутствие товара: серия нулевых дней, где при средней скорости ожидалось ≥ 3 продаж. */
export function oosDays(sales: PlanSale[], from: string, end: string) {
  const days = Math.max(1, Math.round((Date.parse(end) - Date.parse(from)) / DAY));
  const by = new Map<string, number[]>();
  for (const s of sales) { const d = str(s.date).slice(0, 10); if (!s.nmId || d < from || d >= end) continue;
    const a = by.get(str(s.nmId)) ?? new Array(days).fill(0); a[Math.floor((Date.parse(d) - Date.parse(from)) / DAY)] += s.isReturn ? 0 : 1; by.set(str(s.nmId), a); }
  const out = new Map<string, number>();
  for (const [nm, a] of by) {
    const total = a.reduce((x, y) => x + y, 0); let run = 0, oos = 0;
    const flush = () => { if (run) { const rate = total / Math.max(1, days - run); if (rate * run >= 3) oos += run; } run = 0; };
    for (const v of a) { if (v > 0) flush(); else run++; } flush();
    out.set(nm, Math.min(oos, Math.floor(days * 0.7)));
  }
  return { days, byNm: out };
}

export function supplyPlan(i: { sales: PlanSale[]; stocks: PlanStock[]; supplies: PlanSupply[]; items: PlanItem[]; today: string; days: number; target: number; from?: string; to?: string; excludeOos?: boolean }) {
  const target = Math.max(1, Math.round(i.target));
  const end = i.from && i.to ? addDays(i.to, 1) : i.today;
  const from = i.from && i.to ? i.from : addDays(i.today, -Math.max(1, Math.round(i.days)));
  const days = Math.max(1, Math.round((Date.parse(end) - Date.parse(from)) / DAY));
  const oos = i.excludeOos === false ? new Map<string, number>() : oosDays(i.sales, from, end).byNm;
  const key = (nm: string, wh: string) => nm + "|" + norm(wh);
  const cells = new Map<string, { nmId: string; warehouse: string; sold: number; stock: number; transit: number; hasStock: boolean }>();
  const cell = (nm: string, wh: string) => { const k = key(nm, wh); let c = cells.get(k); if (!c) { c = { nmId: nm, warehouse: wh, sold: 0, stock: 0, transit: 0, hasStock: false }; cells.set(k, c); } return c; };
  // Доли складов по товару — по принятым поставкам за 180 дней (куда WB реально забирает товар).
  const since = new Date(Date.parse(i.today) - 180 * 86_400_000).toISOString().slice(0, 10);
  const shares = new Map<string, Map<string, number>>(); const allSh = new Map<string, number>();
  for (const s of i.supplies) {
    if (str(s.status) !== "5" || !s.warehouse || str(s.factDate).slice(0, 10) < since) continue;
    for (const g of s.goods ?? []) { const q = num(g.accepted) || num(g.quantity); if (!g.nmId || !q) continue;
      const m = shares.get(str(g.nmId)) ?? new Map<string, number>(); m.set(s.warehouse, (m.get(s.warehouse) ?? 0) + q); shares.set(str(g.nmId), m); allSh.set(s.warehouse, (allSh.get(s.warehouse) ?? 0) + q); }
  }
  const shareOf = (nm: string) => { const m = shares.get(nm) ?? allSh; const t = [...m.values()].reduce((a, b) => a + b, 0); return t ? [...m].map(([w, q]) => [w, q / t] as const) : []; };
  // WB отдаёт продажи по РФ одним «Склад WB РФ» — такие продажи распределяем по складам по долям поставок.
  const pooled = new Map<string, number>();
  for (const s of i.sales) {
    const d = str(s.date).slice(0, 10);
    if (!s.nmId || !s.warehouse || d < from || d >= end) continue;
    if (POOLED.test(s.warehouse.trim())) { pooled.set(str(s.nmId), (pooled.get(str(s.nmId)) ?? 0) + (s.isReturn ? -1 : 1)); continue; }
    cell(str(s.nmId), s.warehouse).sold += s.isReturn ? -1 : 1;
  }
  let salesEstimated = false;
  for (const [nm, q] of pooled) { const sh = shareOf(nm); if (!sh.length) { cell(nm, "Склад WB РФ").sold += q; continue; } salesEstimated = true;
    for (const [w, p] of sh) cell(nm, w).sold += q * p; }
  // Остатки WB: если в снимке нет разбивки по складам — оценка пропорционально продажам.
  const realWh = i.stocks.filter((s) => s.warehouse && !/^склад wb$/i.test(s.warehouse.trim()));
  if (realWh.length) for (const s of realWh) { const c = cell(str(s.nmId), s.warehouse); c.stock += num(s.quantity); c.hasStock = true; }
  for (const s of i.supplies) {
    if (isExcludedWbSupply(s) || !IN_TRANSIT.has(str(s.status)) || !s.warehouse) continue;
    for (const g of s.goods ?? []) if (g.nmId) cell(str(g.nmId), s.warehouse).transit += num(g.quantity) - num(g.accepted);
  }
  if (!realWh.length) {
    const totals = new Map<string, number>(); for (const s of i.stocks) totals.set(str(s.nmId), (totals.get(str(s.nmId)) ?? 0) + num(s.quantity));
    const soldBy = new Map<string, number>(); for (const c of cells.values()) soldBy.set(c.nmId, (soldBy.get(c.nmId) ?? 0) + Math.max(0, c.sold));
    // Остаток делим по продажам за период (без продаж — не распределяем); округление с сохранением суммы.
    const acc = new Map<string, number>();
    for (const c of cells.values()) { const t = totals.get(c.nmId) ?? 0, s = soldBy.get(c.nmId) ?? 0; if (!s) continue; const prev = acc.get(c.nmId) ?? 0; const next = prev + t * Math.max(0, c.sold) / s; c.stock = Math.round(next) - Math.round(prev); acc.set(c.nmId, next); }
  }
  const items = new Map(i.items.map((x) => [str(x.nmId), x]));
  for (const c of cells.values()) c.sold = Math.round(c.sold);
  const rows: PlanRow[] = [...cells.values()].filter((c) => c.sold > 0 || c.stock > 0 || c.transit > 0).map((c) => {
    const od = oos.get(c.nmId) ?? 0;
    const perDay = Math.max(0, c.sold) / Math.max(1, days - od);
    const have = c.stock + c.transit;
    const need = perDay > 0 ? Math.max(0, Math.ceil(perDay * target - have)) : 0;
    const it = items.get(c.nmId);
    return { nmId: c.nmId, sku: it?.sku ?? "", name: it?.name ?? "", warehouse: c.warehouse, sold: c.sold, perDay: Math.round(perDay * 100) / 100,
      wbStock: c.stock, stockEstimated: !realWh.length, transit: c.transit, cover: perDay > 0 ? Math.floor(have / perDay) : null, need, fromFf: 0, fromOwn: 0, deficit: 0, oosDays: od };
  });
  // Распределение доступного остатка: сначала ФФ, затем НВРСК; приоритет — склады с наименьшим запасом.
  const left = new Map(i.items.map((x) => [str(x.nmId), { ff: Math.max(0, num(x.ff)), own: Math.max(0, num(x.own)) }]));
  for (const r of [...rows].filter((r) => r.need > 0).sort((a, b) => (a.cover ?? 0) - (b.cover ?? 0))) {
    const l = left.get(r.nmId) ?? { ff: 0, own: 0 };
    r.fromFf = Math.min(r.need, l.ff); l.ff -= r.fromFf;
    r.fromOwn = Math.min(r.need - r.fromFf, l.own); l.own -= r.fromOwn;
    r.deficit = r.need - r.fromFf - r.fromOwn;
    left.set(r.nmId, l);
  }
  rows.sort((a, b) => b.need - a.need || a.sku.localeCompare(b.sku) || a.warehouse.localeCompare(b.warehouse));
  const sum = (f: (r: PlanRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  return { days, target, from, to: addDays(end, -1), oosItems: [...oos.values()].filter((v) => v > 0).length, stockEstimated: !realWh.length, salesEstimated, rows,
    items: i.items.map((x) => ({ ...x, oosDays: oos.get(str(x.nmId)) ?? 0, sold: rows.filter((r) => r.nmId === str(x.nmId)).reduce((a, r) => a + r.sold, 0), need: rows.filter((r) => r.nmId === str(x.nmId)).reduce((a, r) => a + r.need, 0) })).filter((x) => x.need > 0 || x.own || x.ff),
    totals: { need: sum((r) => r.need), fromFf: sum((r) => r.fromFf), fromOwn: sum((r) => r.fromOwn), deficit: sum((r) => r.deficit), transit: sum((r) => r.transit), sold: sum((r) => r.sold), wbStock: sum((r) => r.wbStock) } };
}

export function loadPlanData() {
  const dir = join(process.cwd(), "data");
  const sales = readJson<{ rows: Row[] }>(join(dir, "wb-sales.json"), { rows: [] }).rows.map((x) => ({ date: str(x.date), nmId: str(x.nmId), warehouse: str(x.warehouse), isReturn: Boolean(x.isReturn) }));
  const stocks = readJson<{ rows: Row[] }>(join(dir, "wb-stocks.json"), { rows: [] }).rows.map((x) => ({ nmId: str(x.nmId), warehouse: str(x.warehouse), quantity: num(x.quantity) }));
  const supplies = readJson<{ rows: PlanSupply[] }>(join(dir, "wb-supplies.json"), { rows: [] }).rows;
  return { sales, stocks, supplies };
}

export const PLAN_HEAD = ["Артикул", "Наименование", "nmId", "Склад WB", "Продано за период, шт", "Дней без товара", "Продаж в день", "Остаток WB, шт", "В пути, шт", "Запас, дней", "Рекомендуется, шт", "Из ФФ, шт", "Из НВРСК, шт", "Не хватает, шт"];
export const planRow = (r: PlanRow) => [r.sku, r.name, r.nmId, r.warehouse, r.sold, r.oosDays, r.perDay, r.wbStock, r.transit, r.cover ?? "", r.need, r.fromFf, r.fromOwn, r.deficit];

/** Подсказка периода: сравнение скорости за 30/60/90 дней (до вчера), доля дней без товара. */
export function suggestPeriod(sales: PlanSale[], today: string) {
  const firstSale = sales.reduce((m, s) => (s.date && s.date < m ? s.date.slice(0, 10) : m), "9999");
  const v = (n: number) => { const from = addDays(today, -n); let q = 0; for (const s of sales) { const d = str(s.date).slice(0, 10); if (d >= from && d < today) q += s.isReturn ? -1 : 1; } return Math.round((q / n) * 10) / 10; };
  const v30 = v(30), v60 = v(60), v90 = v(90);
  const o = oosDays(sales, addDays(today, -60), today);
  const active = [...new Set(sales.filter((s) => s.date >= addDays(today, -60)).map((s) => str(s.nmId)))].length || 1;
  const oosShare = [...o.byNm.values()].reduce((a, b) => a + b, 0) / (active * 60);
  const trend = v60 ? v30 / v60 : 1;
  let days = 60, reason = "продажи стабильны (30 дн. ≈ 60 дн.) — берём 60 дней, это сглаживает случайные колебания";
  if (trend > 1.15) { days = 30; reason = `продажи растут: за 30 дн. ${v30}/день против ${v60}/день за 60 дн. (+${Math.round((trend - 1) * 100)}%) — берём последние 30 дней`; }
  else if (trend < 0.85) { days = 30; reason = `продажи падают: за 30 дн. ${v30}/день против ${v60}/день за 60 дн. (${Math.round((trend - 1) * 100)}%) — берём последние 30 дней, чтобы не перезатариться`; }
  if (oosShare > 0.2 && days === 30) { days = 60; reason += "; но много дней без товара (" + Math.round(oosShare * 100) + "%) — расширяем до 60 дней"; }
  const seasonality = firstSale > addDays(today, -365) ? `история продаж с ${firstSale.split("-").reverse().join(".")} — меньше года, сезонность (тот же период прошлого года) оценить нельзя` : "";
  return { v30, v60, v90, trend: Math.round(trend * 100) / 100, oosShare: Math.round(oosShare * 1000) / 10, days, from: addDays(today, -days), to: addDays(today, -1), reason, seasonality };
}

export type OrderRow = { nmId: string; itemId: string | null; sku: string; name: string; months: { month: string; sold: number }[]; avg: number; trend: number | null;
  wb: number; transit: number; ff: number; own: number; stock: number; coverMonths: number | null; need: number };
/** Заказ у поставщика: средние продажи в месяц за N полных месяцев, весь остаток (WB + в пути + ФФ + НВРСК), заказ на целевой запас в месяцах. */
export function orderPlan(i: { sales: PlanSale[]; stocks: PlanStock[]; supplies: PlanSupply[]; items: PlanItem[]; today: string; months: number; cover: number }) {
  const n = Math.min(6, Math.max(3, Math.round(i.months) || 3)), cover = Math.max(0.1, Number(i.cover) || 1.5);
  const t = new Date(i.today + "T00:00:00Z");
  const ms: { month: string; from: string; end: string; days: number; covered: number }[] = [];
  for (let k = n; k >= 1; k--) { const a = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - k, 1)), b = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - k + 1, 1));
    ms.push({ month: a.toISOString().slice(0, 7), from: a.toISOString().slice(0, 10), end: b.toISOString().slice(0, 10), days: Math.round((+b - +a) / DAY), covered: 0 }); }
  const first = i.sales.reduce((m, s) => (s.date && s.date < m ? s.date.slice(0, 10) : m), "9999");
  for (const m of ms) m.covered = Math.max(0, Math.round((Date.parse(m.end) - Date.parse(first > m.from ? first : m.from)) / DAY)) / m.days;
  const used = ms.filter((m) => m.covered >= 0.8);
  const sold = new Map<string, Map<string, number>>();
  for (const s of i.sales) { const mo = str(s.date).slice(0, 7); if (!s.nmId || !ms.some((m) => m.month === mo)) continue;
    const mm = sold.get(str(s.nmId)) ?? new Map<string, number>(); mm.set(mo, (mm.get(mo) ?? 0) + (s.isReturn ? -1 : 1)); sold.set(str(s.nmId), mm); }
  const wb = new Map<string, number>(); for (const s of i.stocks) wb.set(str(s.nmId), (wb.get(str(s.nmId)) ?? 0) + num(s.quantity));
  const tr = new Map<string, number>();
  for (const s of i.supplies) if (!isExcludedWbSupply(s) && IN_TRANSIT.has(str(s.status))) for (const g of s.goods ?? []) if (g.nmId) tr.set(str(g.nmId), (tr.get(str(g.nmId)) ?? 0) + Math.max(0, num(g.quantity) - num(g.accepted)));
  const rows: OrderRow[] = i.items.map((x) => {
    const mm = sold.get(str(x.nmId)) ?? new Map<string, number>();
    const months = ms.map((m) => ({ month: m.month, sold: Math.max(0, mm.get(m.month) ?? 0) }));
    const vals = used.map((m) => Math.max(0, mm.get(m.month) ?? 0));
    const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    const last = vals.length ? vals[vals.length - 1] : 0;
    const stock = (wb.get(str(x.nmId)) ?? 0) + (tr.get(str(x.nmId)) ?? 0) + Math.max(0, num(x.ff)) + Math.max(0, num(x.own));
    return { nmId: str(x.nmId), itemId: x.itemId ?? null, sku: x.sku, name: x.name, months, avg: Math.round(avg * 10) / 10, trend: avg ? Math.round((last / avg - 1) * 100) : null,
      wb: wb.get(str(x.nmId)) ?? 0, transit: tr.get(str(x.nmId)) ?? 0, ff: Math.max(0, num(x.ff)), own: Math.max(0, num(x.own)), stock,
      coverMonths: avg ? Math.round((stock / avg) * 10) / 10 : null, need: avg ? Math.max(0, Math.ceil(avg * cover - stock)) : 0 };
  }).filter((r) => r.avg > 0 || r.stock > 0).sort((a, b) => b.need - a.need || b.avg - a.avg);
  const sum = (f: (r: OrderRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  return { months: n, cover, periods: ms.map((m) => ({ month: m.month, used: m.covered >= 0.8 })), rows,
    totals: { avg: Math.round(sum((r) => r.avg)), stock: sum((r) => r.stock), need: sum((r) => r.need), wb: sum((r) => r.wb), transit: sum((r) => r.transit), ff: sum((r) => r.ff), own: sum((r) => r.own) } };
}
export const monthRu = (m: string) => ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"][Number(m.slice(5, 7)) - 1] + " " + m.slice(0, 4);
