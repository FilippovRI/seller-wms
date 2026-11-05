import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { jobs, start, syncWbSupplies, wb, wbToken } from "./history.js";

// Ежедневная инкрементальная загрузка WB: заказы, продажи/возвраты (statistics), остатки.
// Данные в data/wb-orders.json и data/wb-sales.json, курсор — максимальный lastChangeDate.
const DIR = join(process.cwd(), "data");
const F = { orders: join(DIR, "wb-orders.json"), sales: join(DIR, "wb-sales.json"), state: join(DIR, "wb-daily.json") };
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function save(f: string, v: unknown) { mkdirSync(DIR, { recursive: true }); writeFileSync(f, JSON.stringify(v)); }

export interface WbOrder { srid: string; date: string; lastChangeDate: string; nmId: string; sa: string; barcode: string; warehouse: string; region: string; price: number; isCancel: boolean }
export interface WbSale { saleId: string; srid: string; date: string; lastChangeDate: string; nmId: string; sa: string; barcode: string; warehouse: string; price: number; forPay: number; isReturn: boolean }
interface Store<T> { at?: string; cursor?: string; rows: T[] }

export function wbOrders() { return readJson<Store<WbOrder>>(F.orders, { rows: [] }); }
export function wbSales() { return readJson<Store<WbSale>>(F.sales, { rows: [] }); }
export function wbDailyState() { return readJson<{ lastRunDay?: string; lastRunAt?: string }>(F.state, {}); }

const START = "2024-01-01T00:00:00";
/** statistics отдаёт до ~80 тыс. строк за запрос; при полном ответе продолжаем с последнего lastChangeDate. */
async function pull(token: string, kind: "orders" | "sales", cursor: string, p: (s: string) => void) {
  const out: Row[] = [];
  let from = cursor;
  for (let i = 0; i < 50; i++) {
    p(`${kind}: c ${from}, получено ${out.length}`);
    const r = (await wb(`https://statistics-api.wildberries.ru/api/v1/supplier/${kind}?dateFrom=${encodeURIComponent(from)}&flag=0`, token)) as Row[] | null;
    const arr = Array.isArray(r) ? r : [];
    out.push(...arr);
    if (arr.length < 50_000) break;
    const last = str(arr[arr.length - 1].lastChangeDate);
    if (!last || last === from) break;
    from = last;
  }
  return out;
}

function merge<T extends { lastChangeDate: string }>(f: string, prev: Store<T>, fresh: T[], key: (x: T) => string) {
  const map = new Map(prev.rows.map((x) => [key(x), x]));
  for (const x of fresh) map.set(key(x), x);
  const rows = [...map.values()];
  const cursor = rows.reduce((m, x) => (x.lastChangeDate > m ? x.lastChangeDate : m), prev.cursor ?? START);
  save(f, { at: new Date().toISOString(), cursor, rows });
  return fresh.length;
}

/** Остатки (сбой не валит загрузку) и поставки WB (сбой валит загрузку → повтор 15/30/60 мин и алерт). */
export async function dailyExtras(stocks: () => Promise<unknown>, supplies: (p: (s: string) => void) => Promise<unknown>, p: (s: string) => void) {
  p("остатки WB");
  let st = "";
  try { await stocks(); st = ", остатки обновлены"; } catch (e) { st = ", остатки: " + (e instanceof Error ? e.message : String(e)); }
  p("поставки WB");
  try { await supplies(p); } catch (e) { throw new Error("поставки WB: " + (e instanceof Error ? e.message : String(e))); }
  return st + ", поставки обновлены";
}

export async function startWbDaily(q: Queryable, orgId: string, stocks: () => Promise<unknown>, trigger = "manual", supplies?: (p: (s: string) => void) => Promise<unknown>) {
  const token = await wbToken(q, orgId);
  return start("daily", async (p) => {
    const o = wbOrders();
    const on = merge(F.orders, o, (await pull(token, "orders", o.cursor ?? START, p)).map((x): WbOrder => ({
      srid: str(x.srid), date: str(x.date), lastChangeDate: str(x.lastChangeDate), nmId: str(x.nmId), sa: str(x.supplierArticle), barcode: str(x.barcode),
      warehouse: str(x.warehouseName), region: str(x.regionName), price: num(x.priceWithDisc), isCancel: Boolean(x.isCancel),
    })), (x) => x.srid);
    const s = wbSales();
    const sn = merge(F.sales, s, (await pull(token, "sales", s.cursor ?? START, p)).map((x): WbSale => ({
      saleId: str(x.saleID), srid: str(x.srid), date: str(x.date), lastChangeDate: str(x.lastChangeDate), nmId: str(x.nmId), sa: str(x.supplierArticle), barcode: str(x.barcode),
      warehouse: str(x.warehouseName), price: num(x.priceWithDisc), forPay: num(x.forPay), isReturn: str(x.saleID).startsWith("R"),
    })), (x) => x.saleId || x.srid);
    const st = await dailyExtras(stocks, supplies ?? ((pp) => syncWbSupplies(token, pp)), p);
    const now = new Date();
    save(F.state, { lastRunDay: mskDay(now), lastRunAt: now.toISOString() });
    return `Готово: заказов +${on}, продаж/возвратов +${sn}${st}`;
  }, trigger);
}

const mskDay = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);

/** Раз в минуту: в 06:00 МСК (и позже, если сервер был выключен) запускает загрузку один раз в сутки. */
export function scheduleWbDaily(run: () => Promise<unknown>, hour = 6) {
  const tick = () => {
    const now = new Date();
    const mskHour = new Date(now.getTime() + 3 * 3600_000).getUTCHours();
    if (mskHour < hour || wbDailyState().lastRunDay === mskDay(now) || jobs.daily?.running) return;
    save(F.state, { ...wbDailyState(), lastRunDay: mskDay(now) });
    run().catch(() => { /* ошибка видна в jobs.daily при запуске; токена может не быть */ });
  };
  const t = setInterval(tick, 60_000);
  t.unref?.();
  return t;
}

// ---- Повтор ежедневной загрузки при сбое ----
const sleepMs = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); });

/** Ждёт окончания фонового задания name (jobs[name]) и возвращает текст ошибки ("" — успех). */
export async function waitJob(name: string, pollMs = 5000, sleep = sleepMs) {
  for (;;) {
    const j = jobs[name];
    if (!j || !j.running) return j?.error ?? "";
    await sleep(pollMs);
  }
}

/** Паузы перед повторами, минуты: 3 повтора за ~1 ч 45 мин. */
export const RETRY_DELAYS_MIN = [15, 30, 60];

/**
 * Запускает attempt(trigger); при ошибке повторяет после пауз delaysMin с trigger retry-1, retry-2, …
 * Каждая попытка пишется в job_runs самим заданием. onFinalFail — после последней неудачи.
 */
export async function runWithRetry(
  attempt: (trigger: string) => Promise<void>,
  opts: { delaysMin?: number[]; sleep?: (ms: number) => Promise<void>; onRetry?: (n: number, error: string, delayMin: number) => void; onFinalFail?: (error: string, attempts: number) => void | Promise<void> } = {},
) {
  const delays = opts.delaysMin ?? RETRY_DELAYS_MIN;
  const sleep = opts.sleep ?? sleepMs;
  let error = "";
  for (let n = 0; n <= delays.length; n++) {
    if (n > 0) { opts.onRetry?.(n, error, delays[n - 1]!); await sleep(delays[n - 1]! * 60_000); }
    try { await attempt(n === 0 ? "schedule" : `retry-${n}`); return { ok: true, attempts: n + 1, error: "" }; }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
  }
  await opts.onFinalFail?.(error, delays.length + 1);
  return { ok: false, attempts: delays.length + 1, error };
}
