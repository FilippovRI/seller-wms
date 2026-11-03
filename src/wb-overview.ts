import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HttpError } from "./http.js";
import { wbRequest } from "./connectors/wb-limiter.js";
import { wbCards } from "./wb-cards.js";
import { ffSnapshot } from "./ff-celicom.js";
import { wbSales } from "./wb-daily.js";
import { channelShares, shareFor } from "./wb-split.js";

import type { Queryable } from "./db.js";
type Row = Record<string, unknown>;
export interface WbStockRow { nmId: string; vendorCode: string; barcode: string; warehouse: string; quantity: number; toClient: number; fromClient: number }
interface Snapshot { at: string; rows: WbStockRow[]; raw?: unknown }

const FILE = join(process.cwd(), "data", "wb-stocks.json");
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;

export function wbSnapshot(): Snapshot | null {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null; } catch { return null; }
}

async function wbToken(q: Queryable, orgId: string) {
  // персональный токен (поле "финансы") приоритетнее базового
  const r = await q.query<{ wb_token: string; wb_finance_token: string }>("SELECT wb_token, wb_finance_token FROM companies WHERE organization_id = $1 AND (wb_token <> '' OR wb_finance_token <> '')", [orgId]);
  const t = r.rows[0]?.wb_finance_token || r.rows[0]?.wb_token;
  if (!t) throw new HttpError(400, "Не задан токен WB в организации");
  return t;
}

/** Ручной учёт из Excel (лист Остатки): data/manual-stock.json */
export function manualStock(): { sku: string; barcode: string; nmId: string; remainder: number }[] {
  try { const f = join(process.cwd(), "data", "manual-stock.json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : []; } catch { return []; }
}

/** Остатки на склаРґах WB через Аналитику (supplier/stocks отключён 23.06.2026). Нужен персональный/сервисный токен СЃ категорией "Аналитика". */
export async function syncWbStocks(q: Queryable, orgId: string) {
  const token = await wbToken(q, orgId);
  const limit = 250_000;
  const items: Row[] = [];
  let first: unknown;
  for (let offset = 0, page = 0; page < 10; page++, offset += limit) {
    const r = (await wbRequest("https://seller-analytics-api.wildberries.ru/api/analytics/v1/stocks-report/wb-warehouses", { token, body: { limit, offset } })) as Row;
    first ??= r;
    const d = (r?.data ?? r) as Row;
    const list = (d?.items ?? d?.rows ?? (Array.isArray(d) ? d : [])) as Row[];
    items.push(...list);
    if (list.length < limit) break;
  }
  const rows: WbStockRow[] = items.map((x) => ({
    nmId: str(x.nmId ?? x.nmID), vendorCode: str(x.vendorCode ?? x.supplierArticle), barcode: str(x.barcode),
    warehouse: str(x.warehouseName ?? x.officeName ?? x.warehouseId) || "?",
    quantity: num(x.quantity ?? x.stockCount ?? x.quantityFull), toClient: num(x.inWayToClient ?? x.toClientCount), fromClient: num(x.inWayFromClient ?? x.fromClientCount),
  }));
  const snap: Snapshot = { at: new Date().toISOString(), rows, raw: rows.length ? undefined : JSON.stringify(first).slice(0, 2000) };
  mkdirSync(join(process.cwd(), "data"), { recursive: true });
  writeFileSync(FILE, JSON.stringify(snap));
  return { at: snap.at, rows: rows.length, raw: snap.raw };
}

/** СвоРґка "где Рё сколько" по товару: свои склады, фулфилмент, РІ пути, FBO по учёту, факт WB Рё расхожРґения. */
export async function overview(q: Queryable, orgId: string) {
  const shares = channelShares();
  const items = await q.query<{ id: string; sku: string; name: string; barcode: string }>("SELECT id, sku, name, barcode FROM items WHERE organization_id = $1", [orgId]);
  const bal = await q.query<{ item_id: string; type: string; wname: string; on_hand: number; reserved: number }>(
    `SELECT b.item_id, w.type, w.name AS wname, SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved
     FROM balances b JOIN warehouses w ON w.id = b.warehouse_id
     WHERE b.organization_id = $1 GROUP BY b.item_id, w.type, w.name`, [orgId]);
  const snap = wbSnapshot();
  const cards = wbCards();
  const mp = await q.query<{ item_id: string; article: string }>("SELECT item_id, article FROM marketplace_products WHERE organization_id = $1 AND platform = 'wildberries'", [orgId]);
  type R = Row & { flags: string[]; byWarehouse: Row[]; byWb: Row[] };
  const blank = (itemId: string | null, sku: string, name: string): R => ({ itemId, sku, name, own: 0, fulfillment: 0, transit: 0, fboBook: 0, ffApi: 0, reserved: 0, wb: 0, toClient: 0, fromClient: 0, nvrsk: 0, manual: null, manualDiff: null, flags: [], byWarehouse: [], byWb: [] });
  const map = new Map<string, R>();
  const keys = new Map<string, string>();
  for (const i of items.rows) {
    map.set(i.id, blank(i.id, i.sku, i.name));
    for (const k of [i.sku, i.barcode]) if (k) keys.set(k, i.id);
  }
  for (const m of mp.rows) if (m.item_id) keys.set(m.article, m.item_id);
  for (const b of bal.rows) {
    const r = map.get(b.item_id); if (!r) continue;
    const qty = num(b.on_hand);
    const f = b.type === "own" ? "own" : b.type === "fulfillment" ? "fulfillment" : b.type === "transit" ? "transit" : "fboBook";
    r[f] = num(r[f]) + qty; r.reserved = num(r.reserved) + num(b.reserved);
    if (b.wname === "\u041d\u0412\u0420\u0421\u041a") r.nvrsk = num(r.nvrsk) + qty;
    r.byWarehouse.push({ name: b.wname, type: b.type, qty });
  }
  for (const w of snap?.rows ?? []) {
    const id = keys.get(w.barcode) || keys.get(w.vendorCode) || keys.get(w.nmId);
    const key = id ?? "wb:" + (w.vendorCode || w.nmId || w.barcode);
    let r = map.get(key);
    if (!r) { r = blank(null, w.vendorCode, w.vendorCode || w.nmId); r.flags.push("нет в номенклатуре"); map.set(key, r); }
    if (!r.nmId && w.nmId) r.nmId = w.nmId;
    r.wb = num(r.wb) + w.quantity; r.toClient = num(r.toClient) + w.toClient; r.fromClient = num(r.fromClient) + w.fromClient;
    if (w.quantity) r.byWb.push({ name: w.warehouse, qty: w.quantity });
  }
  const ff = ffSnapshot();
  if (ff) for (const x of ff.rows) {
    const id = x.barcodes.map((b) => keys.get(b)).find(Boolean) || keys.get(x.article);
    const key = id ?? "ff:" + x.article;
    let r = map.get(key);
    if (!r) { r = blank(id ?? null, x.article, x.name); if (!id) r.flags.push("\u043d\u0435\u0442 \u0432 \u043d\u043e\u043c\u0435\u043d\u043a\u043b\u0430\u0442\u0443\u0440\u0435 (\u0424\u0424)"); map.set(key, r); }
    r.ffApi = num(r.ffApi) + x.count;
  }
  const manual = new Map<string, number>();
  for (const m of manualStock()) { const id = keys.get(m.barcode) || keys.get(m.sku) || keys.get(m.nmId); if (id) manual.set(id, (manual.get(id) ?? 0) + num(m.remainder)); }
  const fboKept = [...map.values()].some((r) => num(r.fboBook) !== 0);
  const byItem = new Map(Object.values(cards).filter((c) => c.itemId).map((c) => [c.itemId!, c]));
  const rows = [...map.values()].map((r) => {
    const card = (r.itemId ? byItem.get(String(r.itemId)) : undefined) ?? Object.values(cards).find((c) => c.vendorCode && c.vendorCode === r.sku);
    if (card) { r.nmId = card.nmId; r.card = { nmId: card.nmId, photo: card.photo, photoBig: card.photoBig, brand: card.brand, subject: card.subject, title: card.title, vendorCode: card.vendorCode, dimensions: card.dimensions, sizes: card.sizes.map((s) => s.techSize || s.wbSize).filter(Boolean), characteristics: card.characteristics.slice(0, 12) }; if (!r.itemId) r.name = card.title || r.name; }
    // Учёт FBO сравниваем с WB только если склады FBO вообще ведутся в документах — иначе флаг просто повторял бы остаток WB.
    if (snap && r.itemId && fboKept && num(r.fboBook) !== num(r.wb)) r.flags.push("WB − учёт FBO: " + (num(r.wb) - num(r.fboBook)));
    // Остаток ФФ: по программе ФФ (если выгрузка есть), иначе по нашим документам.
    const ffQty = ff ? num(r.ffApi) : num(r.fulfillment);
    if (ff && r.itemId && num(r.ffApi) !== num(r.fulfillment)) r.flags.push("ФФ: программа ФФ − наш учёт: " + (num(r.ffApi) - num(r.fulfillment)));
    r.total = num(r.own) + ffQty + num(r.transit) + num(r.wb) + num(r.toClient) + num(r.fromClient);
    const sh = shareFor(shares, r.nmId, r.sku, r.card ? (r.card as Row).vendorCode : "");
    r.ffShare = sh ? sh.ffShare : null;
    const mq = r.itemId ? manual.get(String(r.itemId)) : undefined;
    // Ручной учёт (лист «Остатки») ведётся только по ФФ — сравниваем его с остатком ФФ, а не с «Итого» (там ещё НВРСК и WB).
    if (mq !== undefined) { r.manual = mq; r.manualDiff = ffQty - mq; if (r.manualDiff) r.flags.push("ФФ − ручной учёт: " + r.manualDiff); }
    return r;
  }).filter((r) => num(r.total) || num(r.fboBook) || r.flags.length);
  rows.sort((a, b) => str(a.name).localeCompare(str(b.name), "ru"));
  return { wbAt: snap?.at ?? null, rows, ...salesByDay() };
}

/** Продажи WB по дням из отчётов о реализации: nmId -> { yyyy-mm-dd: продажи минус возвраты }, за последние 400 дней. */
export function salesByDay() {
  const out: Record<string, Record<string, number>> = {};
  let rr: { at?: string; rows?: Row[] } = {};
  try { const f = join(process.cwd(), "data", "wb-realization.json"); if (existsSync(f)) rr = JSON.parse(readFileSync(f, "utf8")); } catch { /* нет данных */ }
  const min = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  let maxDate = "";
  for (const x of rr.rows ?? []) {
    const doc = str(x.doc ?? x.docTypeName).toLowerCase();
    const sign = doc.startsWith("\u043f\u0440\u043e\u0434\u0430\u0436") ? 1 : doc.startsWith("\u0432\u043e\u0437\u0432\u0440\u0430\u0442") ? -1 : 0;
    const date = str(x.date ?? x.rrDate).slice(0, 10), nm = str(x.nmId), qty = num(x.qty ?? x.quantity);
    if (!sign || !nm || !qty || date < min) continue;
    const m = (out[nm] ??= {});
    m[date] = (m[date] ?? 0) + sign * qty;
    if (date > maxDate) maxDate = date;
  }
  // после отчёта реализации — продажи/возвраты из statistics
  const st = wbSales();
  let stTo = maxDate;
  for (const x of st.rows) {
    const date = str(x.date).slice(0, 10);
    if (!x.nmId || date <= maxDate || date < min) continue;
    const m = (out[x.nmId] ??= {});
    m[date] = (m[date] ?? 0) + (x.isReturn ? -1 : 1);
    if (date > stTo) stTo = date;
  }
  return { sales: out, salesAt: st.at ?? rr.at ?? null, salesTo: stTo || null };
}
