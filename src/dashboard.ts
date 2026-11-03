import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { costPrices, setCostPrice } from "./money.js";
import { wbCards } from "./wb-cards.js";
import { overview } from "./wb-overview.js";
import { readXlsx } from "./xlsx-read.js";

// Финансовый дашборд (как TrueStats): отчёты WB о реализации + заказы/продажи statistics + остатки.
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
const dir = () => join(process.cwd(), "data");
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };

export interface Agg { sold: number; ret: number; sales: number; retRub: number; pay: number; delivery: number; rebill: number; storage: number; penalty: number; deduction: number; acceptance: number; acquiring: number; spp: number; pg: number; ext: number; orders: number; ordersRub: number; est: number }
const zero = (): Agg => ({ sold: 0, ret: 0, sales: 0, retRub: 0, pay: 0, delivery: 0, rebill: 0, storage: 0, penalty: 0, deduction: 0, acceptance: 0, acquiring: 0, spp: 0, pg: 0, ext: 0, orders: 0, ordersRub: 0, est: 0 });
const KEYS = Object.keys(zero()) as (keyof Agg)[];
function add(a: Agg, b: Agg) { for (const k of KEYS) a[k] += b[k]; return a; }

/** Дни: date -> nmId -> агрегаты. nm "" — общие удержания без товара. */
export interface Daily { days: Map<string, Map<string, Agg>>; sa: Map<string, string>; rrTo: string; rrAt: string | null; statTo: string }

export function buildDaily(rr: Row[], sales: Row[], orders: Row[], rrAt: string | null = null): Daily {
  const days = new Map<string, Map<string, Agg>>();
  const sa = new Map<string, string>();
  const cell = (d: string, nm: string) => { let m = days.get(d); if (!m) days.set(d, (m = new Map())); let a = m.get(nm); if (!a) m.set(nm, (a = zero())); return a; };
  let rrTo = "";
  for (const x of rr) {
    const d = str(x.date || x.to).slice(0, 10); if (!d) continue;
    const nm = str(x.nmId); if (nm && x.sa) sa.set(nm, str(x.sa));
    const a = cell(d, nm);
    const doc = str(x.doc).toLowerCase();
    const sign = doc.startsWith("продаж") ? 1 : doc.startsWith("возврат") ? -1 : 0;
    if (sign > 0) { a.sold += num(x.qty); a.sales += num(x.retail); } else if (sign < 0) { a.ret += num(x.qty); a.retRub += num(x.retail); }
    a.pay += (sign || 1) * num(x.pay); if (sign) a.pg += sign * num(x.pay);
    a.delivery += num(x.delivery); a.storage += num(x.storage); a.penalty += num(x.penalty); a.deduction += num(x.deduction); a.acceptance += num(x.acceptance);
    if (x.ext) { a.ext += 1; a.rebill += num(x.rebill); a.acquiring += (sign || 1) * num(x.acquiring); if (sign) a.spp += sign * num(x.retail) * num(x.spp) / 100; }
    if (d > rrTo) rrTo = d;
  }
  // после последнего отчёта реализации — оперативные продажи/возвраты из statistics (без логистики и удержаний)
  let statTo = rrTo;
  for (const x of sales) {
    const d = str(x.date).slice(0, 10);
    if (!d || d <= rrTo) continue;
    const nm = str(x.nmId); if (nm && x.sa && !sa.has(nm)) sa.set(nm, str(x.sa));
    const a = cell(d, nm);
    if (x.isReturn) { a.ret += 1; a.retRub += Math.abs(num(x.price)); a.pay -= Math.abs(num(x.forPay)); a.pg -= Math.abs(num(x.forPay)); } else { a.sold += 1; a.sales += num(x.price); a.pay += num(x.forPay); a.pg += num(x.forPay); }
    a.est += 1;
    if (d > statTo) statTo = d;
  }
  for (const x of orders) {
    const d = str(x.date).slice(0, 10); if (!d || x.isCancel) continue;
    const nm = str(x.nmId); if (nm && x.sa && !sa.has(nm)) sa.set(nm, str(x.sa));
    const a = cell(d, nm); a.orders += 1; a.ordersRub += num(x.price);
  }
  return { days, sa, rrTo, rrAt, statTo };
}

let cache: { key: string; daily: Daily } | null = null;
export function loadDaily(): Daily {
  const f = { rr: join(dir(), "wb-realization.json"), sales: join(dir(), "wb-sales.json"), orders: join(dir(), "wb-orders.json") };
  const key = [f.rr, mtime(f.rr), mtime(f.sales), mtime(f.orders)].join("|");
  if (cache?.key === key) return cache.daily;
  const rr = readJson<{ at?: string; rows: Row[] }>(f.rr, { rows: [] });
  const daily = buildDaily(rr.rows, readJson<{ rows: Row[] }>(f.sales, { rows: [] }).rows, readJson<{ rows: Row[] }>(f.orders, { rows: [] }).rows, rr.at ?? null);
  cache = { key, daily };
  return daily;
}

// ---------- настройки ----------
export interface DashSettings { taxRate: number }
const settingsFile = () => join(dir(), "dashboard-settings.json");
export const dashSettings = (): DashSettings => ({ taxRate: 6, ...readJson<Partial<DashSettings>>(settingsFile(), {}) });
export function setDashSettings(body: Row) {
  const taxRate = Number(String(body.taxRate ?? "").replace(",", "."));
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new HttpError(400, "Ставка налога — число от 0 до 100");
  const s = { ...dashSettings(), taxRate: r2(taxRate) };
  mkdirSync(dir(), { recursive: true }); writeFileSync(settingsFile(), JSON.stringify(s, null, 1));
  return s;
}

// ---------- расчёт ----------
const shiftDay = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const dayCount = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000) + 1;
export function prevPeriod(from: string, to: string) { const n = dayCount(from, to); const pTo = shiftDay(from, -1); return { from: shiftDay(pTo, -(n - 1)), to: pTo }; }
/** Прошлая неделя пн–вс относительно даты (yyyy-mm-dd). */
export function lastWeek(today: string) { const t = new Date(today + "T00:00:00Z"); const dow = (t.getUTCDay() + 6) % 7; const to = shiftDay(today, -dow - 1); return { from: shiftDay(to, -6), to }; }

export interface Totals extends Agg { realization: number; payout: number; commission: number; tax: number; cost: number | null; costKnownQty: number; costMissingQty: number; profit: number | null; days: number }
type CostOf = (nm: string) => number | null;

function finish(a: Agg, costOf: CostOf | null, nm: string | null, taxRate: number, days: number, costParts?: { cost: number; known: number; missing: number }): Totals {
  const realization = a.sales - a.retRub;
  const payout = a.pay - a.delivery - a.storage - a.penalty - a.deduction - a.acceptance;
  const commission = a.sales - a.retRub - a.pg - a.acquiring; // реализация − к перечислению за товар − эквайринг
  const tax = realization * taxRate / 100;
  let cp = costParts;
  if (!cp && costOf && nm !== null) { const c = costOf(nm); const q = a.sold - a.ret; cp = c === null ? { cost: 0, known: 0, missing: q } : { cost: c * q, known: q, missing: 0 }; }
  const cost = cp && cp.known > 0 ? cp.cost : null;
  const profit = cost === null ? null : payout - tax - cost;
  return { ...a, realization, payout, commission, tax, cost, costKnownQty: cp?.known ?? 0, costMissingQty: cp?.missing ?? 0, profit, days };
}

export function periodTotals(d: Daily, from: string, to: string, costOf: CostOf, taxRate: number, anyCost = true) {
  const per = new Map<string, Agg>();
  const byDay: { date: string; sales: number; realization: number; profit: number | null; orders: number }[] = [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    const m = d.days.get(day);
    const dayAgg = zero(); let dc = 0, dk = 0;
    if (m) for (const [nm, a] of m) {
      add(dayAgg, a); add(per.get(nm) ?? (per.set(nm, zero()), per.get(nm)!), a);
      const c = costOf(nm); if (c !== null) { dc += c * (a.sold - a.ret); dk += a.sold - a.ret; }
    }
    const t = finish(dayAgg, null, null, taxRate, 1, { cost: dc, known: anyCost ? Math.max(dk, 1) : 0, missing: 0 });
    byDay.push({ date: day, sales: r2(dayAgg.sales), realization: r2(t.realization), profit: t.profit === null ? null : r2(t.profit), orders: r2(dayAgg.ordersRub) });
  }
  const all = zero(); let cost = 0, known = 0, missing = 0;
  const items = [...per.entries()].map(([nm, a]) => {
    add(all, a);
    const t = finish(a, costOf, nm, taxRate, 1);
    if (t.cost !== null) cost += t.cost; known += t.costKnownQty; missing += t.costMissingQty;
    return { nm, ...t };
  });
  const totals = finish(all, null, null, taxRate, dayCount(from, to), { cost, known, missing });
  return { totals, items, byDay };
}

export interface Tile { key: string; label: string; unit: "rub" | "pct" | "qty" | "days"; value: number | null; prev: number | null; delta: number | null; deltaPct: number | null; good: boolean | null; sub?: string; hint?: string; missing?: string }
/** better: "up" — рост хорошо, "down" — рост плохо. */
export function tile(key: string, label: string, unit: Tile["unit"], value: number | null, prev: number | null, better: "up" | "down" | "none", extra: Partial<Tile> = {}): Tile {
  const delta = value !== null && prev !== null ? r2(value - prev) : null;
  const deltaPct = delta !== null && prev ? r2((delta / Math.abs(prev)) * 100) : null;
  const good = delta === null || delta === 0 || better === "none" ? null : better === "up" ? delta > 0 : delta < 0;
  return { key, label, unit, value: value === null ? null : r2(value), prev: prev === null ? null : r2(prev), delta, deltaPct, good, ...extra };
}

export function buildTiles(c: Totals, p: Totals, stock: StockInfo | null): Tile[] {
  const pct = (a: number, b: number) => (b ? (a / b) * 100 : null);
  const NC = "нет себестоимости";
  const costMiss = c.cost === null ? NC : undefined;
  const partial = c.cost !== null && c.costMissingQty > 0 ? `без себестоимости ${c.costMissingQty} шт — посчитано только по товарам с себестоимостью` : undefined;
  const extNote = c.ext === 0 ? "в загруженном отчёте нет поля — перезагрузите отчёты реализации (История → «Догрузить последние отчёты»)" : undefined;
  const estNote = c.est > 0 ? "часть дней — оперативные данные statistics (отчёт реализации ещё не вышел): без логистики и удержаний" : undefined;
  const net = (t: Totals) => t.sold - t.ret;
  const t: Tile[] = [
    tile("profit", "Чистая прибыль", "rub", c.profit, p.profit, "up", { missing: costMiss, hint: partial ?? estNote, sub: c.profit !== null && c.realization ? `маржа ${r2((c.profit / c.realization) * 100)}%` : undefined }),
    tile("margin", "Маржа", "pct", c.profit !== null ? pct(c.profit, c.realization) : null, p.profit !== null ? pct(p.profit, p.realization) : null, "up", { missing: costMiss }),
    tile("sales", "Продажи", "rub", c.sales, p.sales, "up", { sub: `${c.sold} шт (было ${p.sold})` }),
    tile("realization", "Реализация", "rub", c.realization, p.realization, "up", { hint: "продажи − возвраты по цене с учётом скидки продавца" }),
    tile("payout", "Итоговое вознаграждение ВБ (к перечислению)", "rub", c.payout, p.payout, "up", { hint: estNote }),
    tile("orders", "Заказы", "rub", c.ordersRub, p.ordersRub, "up", { sub: `${c.orders} шт (было ${p.orders})` }),
    tile("buyout", "Процент выкупа", "pct", pct(c.sold, c.sold + c.ret), pct(p.sold, p.sold + p.ret), "up", { hint: "продажи / (продажи + возвраты) за период" }),
    tile("logistics", "Логистика", "rub", c.delivery, p.delivery, "down", { sub: c.realization ? `${r2((c.delivery / c.realization) * 100)}% от реализации` : undefined, hint: estNote }),
    tile("ads", "Реклама / ДРР", "rub", 0, 0, "down", { hint: "API рекламы не подключён; списания за продвижение, удержанные WB, входят в «Прочие удержания»" }),
    tile("storage", "Хранение", "rub", c.storage, p.storage, "down"),
    tile("acceptance", "Платная приёмка", "rub", c.acceptance, p.acceptance, "down"),
    tile("deduction", "Прочие удержания", "rub", c.deduction, p.deduction, "down"),
    tile("penalty", "Штрафы", "rub", c.penalty, p.penalty, "down"),
    tile("commission", "Номинальная комиссия", "rub", c.commission, p.commission, "down", { sub: c.realization ? `${r2((c.commission / c.realization) * 100)}% от реализации` : undefined, hint: c.ext === 0 ? "включает эквайринг: в отчёте нет отдельного поля" : "реализация − к перечислению за товар − эквайринг" }),
    tile("acquiring", "Эквайринг", "rub", c.ext ? c.acquiring : null, p.ext ? p.acquiring : null, "down", { missing: extNote ? "нет данных" : undefined, hint: extNote }),
    tile("spp", "Скидка МП / СПП", "rub", c.ext ? c.spp : null, p.ext ? p.spp : null, "none", { missing: extNote ? "нет данных" : undefined, hint: extNote ?? "скидка постоянного покупателя за счёт WB" }),
    tile("tax", "Налоги", "rub", c.tax, p.tax, "down"),
    tile("cost", "Себестоимость продаж", "rub", c.cost, p.cost, "down", { missing: costMiss, hint: partial }),
    tile("roi", "ROI", "pct", c.profit !== null && c.cost ? (c.profit / c.cost) * 100 : null, p.profit !== null && p.cost ? (p.profit / p.cost) * 100 : null, "up", { missing: costMiss }),
    tile("returns", "Возвраты", "rub", c.retRub, p.retRub, "down", { sub: `${c.ret} шт (было ${p.ret})` }),
    tile("avgPrice", "Ср. цена продажи", "rub", c.sold ? c.sales / c.sold : null, p.sold ? p.sales / p.sold : null, "up"),
    tile("avgLogistics", "Ср. логистика на 1 шт", "rub", c.sold ? c.delivery / c.sold : null, p.sold ? p.delivery / p.sold : null, "down"),
    tile("avgProfit", "Средняя прибыль на 1 шт", "rub", c.profit !== null && net(c) ? c.profit / net(c) : null, p.profit !== null && net(p) ? p.profit / net(p) : null, "up", { missing: costMiss }),
  ];
  if (stock) {
    for (const [k, label] of [["wb", "WB"], ["ff", "ФФ"], ["nvrsk", "НВРСК"]] as const) {
      const s = stock[k];
      t.push(tile("stock_" + k, `Остатки ${label}`, "qty", s.qty, null, "none", { sub: s.capital === null ? "капитализация: нет себестоимости" : `капитализация ${Math.round(s.capital).toLocaleString("ru-RU")} ₽${s.missing ? ` (без себест. ${s.missing} шт)` : ""}` }));
    }
    const total = stock.wb.qty + stock.ff.qty + stock.nvrsk.qty;
    const perDay = net(c) / c.days;
    t.push(tile("turnover", "Оборачиваемость", "days", perDay > 0 ? total / perDay : null, null, "none", { hint: "все остатки (WB + ФФ + НВРСК) / средние продажи в день за период" }));
  }
  return t;
}

export interface StockInfo { wb: { qty: number; capital: number | null; missing: number }; ff: { qty: number; capital: number | null; missing: number }; nvrsk: { qty: number; capital: number | null; missing: number } }
async function stockInfo(q: Queryable, orgId: string, cost: Record<string, number>): Promise<StockInfo | null> {
  try {
    const o = await overview(q, orgId);
    const s: StockInfo = { wb: { qty: 0, capital: 0, missing: 0 }, ff: { qty: 0, capital: 0, missing: 0 }, nvrsk: { qty: 0, capital: 0, missing: 0 } };
    const known = { wb: 0, ff: 0, nvrsk: 0 };
    for (const r of o.rows as Row[]) {
      const c = r.itemId ? cost[str(r.itemId)] : undefined;
      const qty = { wb: num(r.wb), ff: num(r.ffApi) || num(r.fulfillment), nvrsk: num(r.nvrsk) };
      for (const k of ["wb", "ff", "nvrsk"] as const) {
        s[k].qty += qty[k];
        if (c === undefined) s[k].missing += qty[k]; else { s[k].capital! += c * qty[k]; known[k] += qty[k]; }
      }
    }
    for (const k of ["wb", "ff", "nvrsk"] as const) if (!known[k]) s[k].capital = null;
    return s;
  } catch { return null; }
}

async function costResolver(q: Queryable, orgId: string, d: Daily) {
  const items = await q.query<{ id: string; sku: string; name: string; barcode: string }>("SELECT id, sku, name, barcode FROM items WHERE organization_id = $1", [orgId]);
  const mp = await q.query<{ item_id: string; article: string }>("SELECT item_id, article FROM marketplace_products WHERE organization_id = $1 AND platform = 'wildberries'", [orgId]);
  const byNm = new Map(mp.rows.filter((m) => m.item_id).map((m) => [m.article, m.item_id]));
  const bySku = new Map(items.rows.map((i) => [i.sku.toLowerCase(), i.id]));
  const cards = wbCards() as Record<string, { nmId?: string | number; itemId?: string | null; title?: string; vendorCode?: string }>;
  for (const c of Object.values(cards)) if (c.itemId && c.nmId && !byNm.has(String(c.nmId))) byNm.set(String(c.nmId), c.itemId);
  const cost = costPrices();
  const itemOf = (nm: string) => byNm.get(nm) ?? bySku.get((d.sa.get(nm) ?? "").toLowerCase()) ?? null;
  const costOf: CostOf = (nm) => { const id = itemOf(nm); return id && cost[id] !== undefined ? cost[id] : null; };
  const title = new Map(Object.values(cards).filter((c) => c.nmId).map((c) => [String(c.nmId), c.title ?? ""]));
  const itemById = new Map(items.rows.map((i) => [i.id, i]));
  return { items: items.rows, itemOf, costOf, cost, title, itemById, byNm };
}

export async function dashboard(q: Queryable, orgId: string, fromIn: string, toIn: string) {
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const def = lastWeek(today);
  const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  let from = valid(fromIn) ? fromIn : def.from, to = valid(toIn) ? toIn : def.to;
  if (from > to) [from, to] = [to, from];
  if (dayCount(from, to) > 731) throw new HttpError(400, "Период не больше двух лет");
  const d = loadDaily();
  const r = await costResolver(q, orgId, d);
  const { taxRate } = dashSettings();
  const anyCost = Object.keys(r.cost).length > 0;
  const cur = periodTotals(d, from, to, r.costOf, taxRate, anyCost);
  const pp = prevPeriod(from, to);
  const prev = periodTotals(d, pp.from, pp.to, r.costOf, taxRate, anyCost);
  const stock = await stockInfo(q, orgId, r.cost);
  const prevByNm = new Map(prev.items.map((x) => [x.nm, x]));
  const items = cur.items.map((x) => {
    const id = x.nm ? r.itemOf(x.nm) : null; const it = id ? r.itemById.get(id) : undefined;
    return {
      nmId: x.nm, sku: it?.sku ?? d.sa.get(x.nm) ?? "", name: x.nm ? it?.name || r.title.get(x.nm) || "nm " + x.nm : "Без товара (общие удержания)", itemId: id, costPrice: id ? r.cost[id] ?? null : null,
      sold: x.sold, returned: x.ret, orders: x.orders, ordersRub: r2(x.ordersRub), sales: r2(x.sales), realization: r2(x.realization), payout: r2(x.payout), logistics: r2(x.delivery), storage: r2(x.storage),
      commission: r2(x.commission), tax: r2(x.tax), cost: x.cost === null ? null : r2(x.cost), profit: x.profit === null ? null : r2(x.profit),
      margin: x.profit !== null && x.realization ? r2((x.profit / x.realization) * 100) : null, roi: x.profit !== null && x.cost ? r2((x.profit / x.cost) * 100) : null,
      prevProfit: prevByNm.get(x.nm)?.profit ?? null,
    };
  }).sort((a, b) => b.realization - a.realization);
  const top = items.filter((x) => x.nmId && x.profit !== null).sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0)).slice(0, 5);
  const t = cur.totals, p = prev.totals;
  return {
    from, to, prevFrom: pp.from, prevTo: pp.to, taxRate, rrAt: d.rrAt, rrTo: d.rrTo || null, statTo: d.statTo || null,
    tiles: buildTiles(t, p, stock), byDay: cur.byDay, top, topBy: top.length ? "profit" : "none", items,
    totals: { sales: r2(t.sales), realization: r2(t.realization), payout: r2(t.payout), logistics: r2(t.delivery), profit: t.profit === null ? null : r2(t.profit), estimatedRows: t.est },
    costsCount: Object.keys(r.cost).length,
    costs: r.items.map((i) => ({ itemId: i.id, sku: i.sku, name: i.name, cost: r.cost[i.id] ?? null })).sort((a, b) => a.name.localeCompare(b.name, "ru")),
  };
}

/** Импорт себестоимости из Excel: колонка с артикулом/баркодом/nmId и колонка «Себестоимость». */
export async function importCosts(q: Queryable, orgId: string, body: Row) {
  const b64 = str(body.file).replace(/^data:[^,]*,/, "");
  if (!b64) throw new HttpError(400, "Не выбран файл");
  let rows: string[][];
  try { rows = readXlsx(Buffer.from(b64, "base64")); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : "Не удалось прочитать файл"); }
  const hi = rows.findIndex((r) => r.some((c) => /себест|закуп|cost/i.test(c)));
  if (hi < 0) throw new HttpError(400, "Не найдена колонка «Себестоимость»");
  const h = rows[hi].map((c) => c.toLowerCase());
  const ci = h.findIndex((c) => /себест|закуп|cost/.test(c));
  const keyCols = h.map((c, i) => (/артикул|sku|nm|баркод|штрихкод|barcode/.test(c) ? i : -1)).filter((i) => i >= 0);
  if (!keyCols.length) throw new HttpError(400, "Не найдена колонка «Артикул» (или «Баркод», «nmId»)");
  const items = await q.query<{ id: string; sku: string }>("SELECT id, sku FROM items WHERE organization_id = $1", [orgId]);
  const bc = await q.query<{ item_id: string; barcode: string }>("SELECT item_id, barcode FROM item_barcodes WHERE organization_id = $1", [orgId]);
  const mp = await q.query<{ item_id: string; article: string }>("SELECT item_id, article FROM marketplace_products WHERE organization_id = $1 AND item_id IS NOT NULL", [orgId]);
  const keys = new Map<string, string>();
  for (const i of items.rows) keys.set(i.sku.toLowerCase(), i.id);
  for (const x of bc.rows) keys.set(x.barcode.toLowerCase(), x.item_id);
  for (const x of mp.rows) keys.set(x.article.toLowerCase(), x.item_id);
  let updated = 0; const notFound: string[] = [];
  for (const r of rows.slice(hi + 1)) {
    const raw = str(r[ci]).replace(/\s/g, "").replace(",", ".");
    if (!raw) continue;
    const cost = Number(raw);
    const k = keyCols.map((i) => str(r[i]).trim()).find(Boolean);
    if (!k || !Number.isFinite(cost) || cost < 0) continue;
    const id = keyCols.map((i) => keys.get(str(r[i]).trim().toLowerCase())).find(Boolean);
    if (!id) { notFound.push(k); continue; }
    setCostPrice({ itemId: id, cost }); updated++;
  }
  return { updated, notFound: notFound.slice(0, 50), notFoundCount: notFound.length };
}
