import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Планирование поставок на склады WB: скорость продаж по товару × складу, запас в днях, рекомендация к отгрузке.
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }

export type PlanSale = { date: string; nmId: string; warehouse: string; isReturn: boolean };
export type PlanStock = { nmId: string; warehouse: string; quantity: number };
export type PlanSupply = { status: string | number; factDate?: string; warehouse: string; goods: { nmId: string | number; quantity: number; accepted?: number | null }[] };
export type PlanItem = { nmId: string; sku: string; name: string; own: number; ff: number };
export type PlanRow = { nmId: string; sku: string; name: string; warehouse: string; sold: number; perDay: number; wbStock: number; stockEstimated: boolean; transit: number;
  cover: number | null; need: number; fromFf: number; fromOwn: number; deficit: number };

/** Статусы поставок WB 2–4 (запланировано, отгрузка разрешена, идёт приёмка) — товар в пути. */
const IN_TRANSIT = new Set(["2", "3", "4"]);
const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/^(сц|скс|склад)\s+/i, "").trim();

export function supplyPlan(i: { sales: PlanSale[]; stocks: PlanStock[]; supplies: PlanSupply[]; items: PlanItem[]; today: string; days: number; target: number }) {
  const days = Math.max(1, Math.round(i.days)), target = Math.max(1, Math.round(i.target));
  const from = new Date(Date.parse(i.today) - days * 86_400_000).toISOString().slice(0, 10);
  const key = (nm: string, wh: string) => nm + "|" + norm(wh);
  const cells = new Map<string, { nmId: string; warehouse: string; sold: number; stock: number; transit: number; hasStock: boolean }>();
  const cell = (nm: string, wh: string) => { const k = key(nm, wh); let c = cells.get(k); if (!c) { c = { nmId: nm, warehouse: wh, sold: 0, stock: 0, transit: 0, hasStock: false }; cells.set(k, c); } return c; };
  for (const s of i.sales) {
    const d = str(s.date).slice(0, 10);
    if (!s.nmId || !s.warehouse || d < from || d >= i.today) continue;
    cell(str(s.nmId), s.warehouse).sold += s.isReturn ? -1 : 1;
  }
  // Остатки WB: если в снимке нет разбивки по складам — оценка пропорционально продажам.
  const realWh = i.stocks.filter((s) => s.warehouse && !/^склад wb$/i.test(s.warehouse.trim()));
  if (realWh.length) for (const s of realWh) { const c = cell(str(s.nmId), s.warehouse); c.stock += num(s.quantity); c.hasStock = true; }
  for (const s of i.supplies) {
    if (!IN_TRANSIT.has(str(s.status)) || !s.warehouse) continue;
    for (const g of s.goods ?? []) if (g.nmId) cell(str(g.nmId), s.warehouse).transit += num(g.quantity) - num(g.accepted);
  }
  if (!realWh.length) {
    const totals = new Map<string, number>(); for (const s of i.stocks) totals.set(str(s.nmId), (totals.get(str(s.nmId)) ?? 0) + num(s.quantity));
    const soldBy = new Map<string, number>(); for (const c of cells.values()) soldBy.set(c.nmId, (soldBy.get(c.nmId) ?? 0) + Math.max(0, c.sold));
    for (const c of cells.values()) { const t = totals.get(c.nmId) ?? 0, s = soldBy.get(c.nmId) ?? 0; c.stock = s ? Math.round(t * Math.max(0, c.sold) / s) : 0; }
  }
  const items = new Map(i.items.map((x) => [str(x.nmId), x]));
  const rows: PlanRow[] = [...cells.values()].filter((c) => c.sold > 0 || c.stock > 0 || c.transit > 0).map((c) => {
    const perDay = Math.max(0, c.sold) / days;
    const have = c.stock + c.transit;
    const need = perDay > 0 ? Math.max(0, Math.ceil(perDay * target - have)) : 0;
    const it = items.get(c.nmId);
    return { nmId: c.nmId, sku: it?.sku ?? "", name: it?.name ?? "", warehouse: c.warehouse, sold: c.sold, perDay: Math.round(perDay * 100) / 100,
      wbStock: c.stock, stockEstimated: !realWh.length, transit: c.transit, cover: perDay > 0 ? Math.floor(have / perDay) : null, need, fromFf: 0, fromOwn: 0, deficit: 0 };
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
  return { days, target, from, to: i.today, stockEstimated: !realWh.length, rows,
    items: i.items.map((x) => ({ ...x, need: rows.filter((r) => r.nmId === str(x.nmId)).reduce((a, r) => a + r.need, 0) })).filter((x) => x.need > 0 || x.own || x.ff),
    totals: { need: sum((r) => r.need), fromFf: sum((r) => r.fromFf), fromOwn: sum((r) => r.fromOwn), deficit: sum((r) => r.deficit), transit: sum((r) => r.transit) } };
}

export function loadPlanData() {
  const dir = join(process.cwd(), "data");
  const sales = readJson<{ rows: Row[] }>(join(dir, "wb-sales.json"), { rows: [] }).rows.map((x) => ({ date: str(x.date), nmId: str(x.nmId), warehouse: str(x.warehouse), isReturn: Boolean(x.isReturn) }));
  const stocks = readJson<{ rows: Row[] }>(join(dir, "wb-stocks.json"), { rows: [] }).rows.map((x) => ({ nmId: str(x.nmId), warehouse: str(x.warehouse), quantity: num(x.quantity) }));
  const supplies = readJson<{ rows: PlanSupply[] }>(join(dir, "wb-supplies.json"), { rows: [] }).rows;
  return { sales, stocks, supplies };
}

export const PLAN_HEAD = ["Артикул", "Наименование", "nmId", "Склад WB", "Продано за период, шт", "Продаж в день", "Остаток WB, шт", "В пути, шт", "Запас, дней", "Рекомендуется, шт", "Из ФФ, шт", "Из НВРСК, шт", "Не хватает, шт"];
export const planRow = (r: PlanRow) => [r.sku, r.name, r.nmId, r.warehouse, r.sold, r.perDay, r.wbStock, r.transit, r.cover ?? "", r.need, r.fromFf, r.fromOwn, r.deficit];
