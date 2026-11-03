import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { history } from "./history.js";
import { channelShares, channelTotals, shareFor } from "./wb-split.js";

// Деньги: выплаты WB (недельные отчёты реализации), реестр расходов, себестоимость, прибыль по товарам.
const DIR = join(process.cwd(), "data");
const F = { exp: join(DIR, "expenses.json"), cost: join(DIR, "cost-prices.json"), rr: join(DIR, "wb-realization.json") };
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
const r2 = (v: number) => Math.round(v * 100) / 100;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function save(f: string, v: unknown) { mkdirSync(DIR, { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 1)); }

export const EXPENSE_CATEGORIES = { fulfillment: "Фулфилмент", logistics: "Логистика", purchase: "Закупка", other: "Прочее" } as const;
export interface Expense { id: string; date: string; category: keyof typeof EXPENSE_CATEGORIES; amount: number; comment: string; createdAt: string }

export const expenses = () => readJson<Expense[]>(F.exp, []);
export const costPrices = () => readJson<Record<string, number>>(F.cost, {});

export function addExpense(body: Row) {
  const date = str(body.date).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "Укажите дату");
  const category = str(body.category) as Expense["category"];
  if (!(category in EXPENSE_CATEGORIES)) throw new HttpError(400, "Неизвестная категория");
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount === 0) throw new HttpError(400, "Укажите сумму");
  const e: Expense = { id: randomUUID(), date, category, amount: r2(amount), comment: str(body.comment).slice(0, 500), createdAt: new Date().toISOString() };
  save(F.exp, [...expenses(), e]);
  return e;
}
export function deleteExpense(id: string) {
  const list = expenses();
  if (!list.some((e) => e.id === id)) throw new HttpError(404, "Расход не найден");
  save(F.exp, list.filter((e) => e.id !== id));
  return { ok: true };
}
export function setCostPrice(body: Row) {
  const itemId = str(body.itemId);
  if (!itemId) throw new HttpError(400, "Не указан товар");
  if (body.cost === null || body.cost === "") { const all = costPrices(); delete all[itemId]; save(F.cost, all); return { itemId, cost: null }; }
  const cost = Number(body.cost);
  if (!Number.isFinite(cost) || cost < 0) throw new HttpError(400, "Себестоимость должна быть числом не меньше 0");
  const all = costPrices();
  all[itemId] = r2(cost);
  save(F.cost, all);
  return { itemId, cost: all[itemId] };
}

/** Сводка за период [from, to] (yyyy-mm-dd, по дате операции в отчёте реализации). */
export async function money(q: Queryable, orgId: string, from: string, to: string) {
  const inP = (d: string) => (!from || d >= from) && (!to || d <= to);
  const items = await q.query<{ id: string; sku: string; name: string }>("SELECT id, sku, name FROM items WHERE organization_id = $1", [orgId]);
  const mp = await q.query<{ item_id: string; article: string }>("SELECT item_id, article FROM marketplace_products WHERE organization_id = $1 AND platform = 'wildberries'", [orgId]);
  const byNm = new Map(mp.rows.filter((m) => m.item_id).map((m) => [m.article, m.item_id]));
  const bySku = new Map(items.rows.map((i) => [i.sku, i.id]));
  const cost = costPrices();
  type P = { itemId: string | null; nmId: string; sku: string; name: string; sold: number; returned: number; revenue: number; pay: number; fees: number; logistics: number; storage: number; other: number; costPrice: number | null; cost: number; profit: number; ffShare: number | null; soldOwn: number | null; soldFf: number | null; revenueOwn: number | null; revenueFf: number | null };
  const per = new Map<string, P>();
  const rr = readJson<{ at?: string; rows: Row[] }>(F.rr, { rows: [] });
  const tot = { revenue: 0, pay: 0, fees: 0, logistics: 0, storage: 0, other: 0 };
  for (const x of rr.rows) {
    const d = str(x.date || x.to);
    if (!inP(d)) continue;
    const nm = str(x.nmId);
    const itemId = byNm.get(nm) ?? bySku.get(str(x.sa)) ?? null;
    const key = itemId ?? (nm ? "nm:" + nm : "—");
    const item = itemId ? items.rows.find((i) => i.id === itemId) : undefined;
    const p = per.get(key) ?? { itemId, nmId: nm, sku: item?.sku ?? str(x.sa), name: item?.name ?? (nm ? "nm " + nm : "Без товара (общие удержания)"), sold: 0, returned: 0, revenue: 0, pay: 0, fees: 0, logistics: 0, storage: 0, other: 0, costPrice: itemId ? cost[itemId] ?? null : null, cost: 0, profit: 0, ffShare: null, soldOwn: null, soldFf: null, revenueOwn: null, revenueFf: null };
    const doc = str(x.doc).toLowerCase();
    const sign = doc.startsWith("продаж") ? 1 : doc.startsWith("возврат") ? -1 : 0;
    if (sign) {
      if (sign > 0) p.sold += num(x.qty); else p.returned += num(x.qty);
      p.revenue += sign * num(x.retail);
      p.pay += sign * num(x.pay);
    } else p.pay += num(x.pay);
    p.logistics += num(x.delivery);
    p.storage += num(x.storage);
    p.other += num(x.penalty) + num(x.deduction) + num(x.acceptance);
    per.set(key, p);
  }
  const shares = channelShares();
  const rows = [...per.values()].map((p) => {
    p.fees = p.revenue - p.pay;
    const sh = shareFor(shares, p.nmId, p.sku);
    p.ffShare = sh ? sh.ffShare : null;
    const net = p.sold - p.returned;
    p.soldFf = p.ffShare === null ? null : Math.round(net * p.ffShare); p.soldOwn = p.soldFf === null ? null : net - p.soldFf;
    p.revenueFf = p.ffShare === null ? null : r2(p.revenue * p.ffShare); p.revenueOwn = p.revenueFf === null ? null : r2(p.revenue - p.revenueFf);
    p.cost = (p.costPrice ?? 0) * (p.sold - p.returned);
    p.profit = p.pay - p.logistics - p.storage - p.other - p.cost;
    for (const k of ["revenue", "pay", "fees", "logistics", "storage", "other", "cost", "profit"] as const) p[k] = r2(p[k]);
    tot.revenue += p.revenue; tot.pay += p.pay; tot.fees += p.fees; tot.logistics += p.logistics; tot.storage += p.storage; tot.other += p.other;
    return p;
  }).sort((a, b) => b.revenue - a.revenue);
  const exp = expenses().filter((e) => inP(e.date)).sort((a, b) => b.date.localeCompare(a.date));
  const expByCat: Record<string, number> = {};
  for (const e of exp) expByCat[e.category] = r2((expByCat[e.category] ?? 0) + e.amount);
  const expTotal = r2(exp.reduce((a, e) => a + e.amount, 0));
  const purchaseExp = expByCat.purchase ?? 0;
  const itemsProfit = r2(rows.reduce((a, r) => a + r.profit, 0));
  // закупка как расход уже учтена в себестоимости проданного, поэтому в итог «после расходов» не вычитается
  const net = r2(itemsProfit - (expTotal - purchaseExp));
  const weeks = (history().weeks.rows as Row[]).filter((w) => inP(str(w.to)) || inP(str(w.from)));
  return {
    from, to, rrAt: rr.at ?? null, categories: EXPENSE_CATEGORIES,
    payouts: weeks, payoutTotal: r2(weeks.reduce((a, w) => a + num(w.total), 0)),
    expenses: exp, expByCat, expTotal,
    channels: channelTotals(rows), items: rows, totals: { ...Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, r2(v)])), cost: r2(rows.reduce((a, r) => a + r.cost, 0)), profit: itemsProfit, net },
    costs: items.rows.map((i) => ({ itemId: i.id, sku: i.sku, name: i.name, cost: cost[i.id] ?? null })).sort((a, b) => a.name.localeCompare(b.name, "ru")),
  };
}
