import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { allocateOwn } from "./domain/stock.js";
import { loadState, saveDocument } from "./store.js";
import { unpostDocument } from "./documents.js";
import { wb, wbToken, start, jobs } from "./history.js";
import { ffFbsStart } from "./ff-import.js";

// FBS-заказы WB: резерв при new/confirm, списание при complete, распроведение при отмене.
const MP = "https://marketplace-api.wildberries.ru";
const dir = () => process.env.FBS_DIR ?? join(process.cwd(), "data");
type Row = Record<string, unknown>;
export type Stage = "none" | "reserved" | "written" | "canceled";
export interface FbsSettings { startDate: string; map: Record<string, string>; wbWarehouses: { id: string; name: string }[]; lastRun?: string; lastResult?: string; lastError?: string }
export interface FbsOrder {
  id: string; wbWh: string; createdAt: string; article: string; skus: string[]; nmId: string;
  supplier: string; wb: string; stage: Stage; reserveDocId?: string; docId?: string; ourWh?: string; itemId?: string; error?: string; updatedAt?: string;
}
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function save(f: string, v: unknown) { mkdirSync(dir(), { recursive: true }); writeFileSync(f, JSON.stringify(v)); }
export const loadSettings = (): FbsSettings => ({ startDate: "2026-11-02", map: {}, wbWarehouses: [], ...readJson<Partial<FbsSettings>>(join(dir(), "fbs-sync.json"), {}) });
export const saveSettings = (s: FbsSettings) => save(join(dir(), "fbs-sync.json"), s);
export const loadOrders = (): Record<string, FbsOrder> => readJson(join(dir(), "fbs-orders.json"), {});
const saveOrders = (o: Record<string, FbsOrder>) => save(join(dir(), "fbs-orders.json"), o);

const CANCEL = new Set(["canceled", "canceled_by_client", "declined_by_client", "defect", "canceled_by_seller"]);
const SHIPPED = new Set(["sorted", "sold", "ready_for_pickup", "postponed_delivery"]);
export function targetStage(supplier: string, wbStatus: string): Stage {
  if (supplier === "cancel" || supplier === "reject" || CANCEL.has(wbStatus)) return "canceled";
  if (supplier === "complete" || SHIPPED.has(wbStatus)) return "written";
  if (supplier === "new" || supplier === "confirm") return "reserved";
  return "none";
}

async function findItem(q: Queryable, orgId: string, o: FbsOrder): Promise<string | null> {
  for (const bc of o.skus) {
    const it = await q.query<{ id: string }>("SELECT id FROM items WHERE organization_id = $1 AND barcode = $2", [orgId, bc]);
    if (it.rows[0]) return it.rows[0].id;
    const r = await q.query<{ item_id: string }>("SELECT item_id FROM item_barcodes WHERE organization_id = $1 AND barcode = $2", [orgId, bc]);
    if (r.rows[0]) return r.rows[0].item_id;
  }
  const keys = [o.article, o.nmId].filter(Boolean);
  for (const k of keys) {
    const r = await q.query<{ item_id: string }>("SELECT item_id FROM marketplace_products WHERE organization_id = $1 AND platform = 'wildberries' AND article = $2 AND item_id IS NOT NULL", [orgId, k]);
    if (r.rows[0]) return r.rows[0].item_id;
  }
  if (o.article) {
    const r = await q.query<{ id: string }>("SELECT id FROM items WHERE organization_id = $1 AND sku = $2", [orgId, o.article]);
    if (r.rows[0]) return r.rows[0].id;
  }
  return null;
}
async function docByExt(q: Queryable, orgId: string, ext: string) {
  const r = await q.query<{ id: string; status: string }>("SELECT id, status FROM documents WHERE organization_id = $1 AND external_id = $2 ORDER BY number DESC LIMIT 1", [orgId, ext]);
  return r.rows[0] ?? null;
}
async function unpost(q: Queryable, orgId: string, id?: string) {
  if (!id) return;
  const r = await q.query<{ status: string }>("SELECT status FROM documents WHERE organization_id = $1 AND id = $2", [orgId, id]);
  if (r.rows[0]?.status === "posted") await unpostDocument(q, orgId, id);
}
const payload = (o: FbsOrder, warehouseId: string, lines: { itemId: string; qty: number; locationId: string | null; countedOnHand?: number | null }[]) => ({
  supplierId: null, warehouseId, fromWarehouseId: null, toWarehouseId: null, externalRef: `WB FBS ${o.id}`, customerId: null, plannedReceiptDate: null, marks: [],
  comment: `WB FBS ${o.id} (${o.article})`, date: o.createdAt,
  lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, locationId: l.locationId, targetLocationId: null, countedOnHand: l.countedOnHand ?? null, markingCodes: [] })),
});

/** Приводит учёт по одному заказу к целевой стадии. Идемпотентно. */
export async function applyOrder(q: Queryable, orgId: string, userId: string | null, o: FbsOrder, target: Stage, settings: FbsSettings) {
  if (target === o.stage || target === "none" || o.stage === "canceled") return;
  if (o.stage === "written" && target === "reserved") return;
  if (target === "canceled") {
    await unpost(q, orgId, o.docId);
    await unpost(q, orgId, o.reserveDocId);
    o.stage = "canceled"; o.error = undefined; return;
  }
  const ourWh = settings.map[o.wbWh];
  if (!ourWh) { o.error = `\u041d\u0435\u0442 \u0441\u043e\u043f\u043e\u0441\u0442\u0430\u0432\u043b\u0435\u043d\u0438\u044f \u0441\u043a\u043b\u0430\u0434\u0430 WB ${o.wbWh}`; return; }
  const itemId = o.itemId ?? (await findItem(q, orgId, o));
  if (!itemId) { o.error = `\u0422\u043e\u0432\u0430\u0440 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d: ${o.article} / ${o.skus.join(",")}`; return; }
  o.itemId = itemId; o.ourWh = ourWh;
  const state = await loadState(q, orgId);
  const wh = state.warehouses.find((w) => w.id === ourWh);
  if (!wh) { o.error = "\u0421\u043a\u043b\u0430\u0434 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d"; return; }
  if (target === "reserved") {
    if (wh.type !== "own") { o.stage = "reserved"; o.error = undefined; return; }
    const ext = `wbfbs:res:${o.id}`;
    const ex = await docByExt(q, orgId, ext);
    if (ex?.status === "posted") { o.reserveDocId = ex.id; o.stage = "reserved"; o.error = undefined; return; }
    if (ex) { o.error = "\u0420\u0435\u0437\u0435\u0440\u0432 \u0440\u0430\u043d\u0435\u0435 \u0441\u043d\u044f\u0442"; return; }
    const lines = allocateOwn(state, ourWh, itemId, 1).map((a) => ({ itemId, qty: a.qty, locationId: a.locationId }));
    const doc = await saveDocument(q, orgId, { type: "customer_order", status: "posted", payload: payload(o, ourWh, lines), externalId: ext, responsibleUserId: userId,
      command: { type: "reservation", warehouseId: ourWh, lines: lines.map((l) => ({ itemId, locationId: l.locationId, qty: l.qty })) } as never });
    o.reserveDocId = (doc as { id: string }).id; o.stage = "reserved"; o.error = undefined; return;
  }
  // written
  const ext = `wbfbs:${o.id}`;
  const ex = await docByExt(q, orgId, ext);
  if (ex?.status === "posted") { o.docId = ex.id; o.stage = "written"; o.error = undefined; return; }
  if (wh.type === "own") {
    if (o.reserveDocId) { await unpost(q, orgId, o.reserveDocId); o.reserveDocId = undefined; o.stage = "none"; }
    const fresh = await loadState(q, orgId);
    const lines = allocateOwn(fresh, ourWh, itemId, 1).map((a) => ({ itemId, qty: a.qty, locationId: a.locationId }));
    const doc = await saveDocument(q, orgId, { type: "sale", status: "posted", payload: payload(o, ourWh, lines), externalId: ext, responsibleUserId: userId,
      command: { type: "shipment", warehouseId: ourWh, consumeReservation: false, lines: lines.map((l) => ({ itemId, locationId: l.locationId, qty: l.qty })) } as never });
    o.docId = (doc as { id: string }).id;
  } else if (o.createdAt.slice(0, 10) >= ffFbsStart()) {
    // Склад ФФ: списание приходит из программы ФФ (Celicom, cel:fbs:N), здесь только отмечаем — иначе было бы двойное списание.
    o.stage = "written"; o.error = undefined; return;
  } else {
    const cur = state.balances.filter((b) => b.warehouseId === ourWh && b.itemId === itemId && !b.locationId).reduce((s, b) => s + b.onHand, 0);
    if (cur < 1) { o.error = "\u041d\u0435\u0442 \u043e\u0441\u0442\u0430\u0442\u043a\u0430 \u043d\u0430 \u0441\u043a\u043b\u0430\u0434\u0435 \u0424\u0424"; return; }
    const doc = await saveDocument(q, orgId, { type: "sale", status: "posted", payload: payload(o, ourWh, [{ itemId, qty: 1, locationId: null, countedOnHand: cur - 1 }]), externalId: ext, responsibleUserId: userId,
      command: { type: "fulfillment_sync", warehouseId: ourWh, lines: [{ itemId, onHand: cur - 1 }] } as never });
    o.docId = (doc as { id: string }).id;
  }
  o.stage = "written"; o.error = undefined;
}

export function defaultMap(wbWhs: { id: string; name: string }[], ours: { id: string; name: string; type: string }[], map: Record<string, string>) {
  const ff = ours.find((w) => w.type === "fulfillment" && /\u0430\u043b\u044c\u0444\u0430/i.test(w.name)) ?? ours.find((w) => w.type === "fulfillment");
  const own = ours.find((w) => w.type === "own" && /\u043d\u0432\u0440\u0441\u043a|nvrsk/i.test(w.name)) ?? ours.find((w) => w.type === "own");
  const out = { ...map };
  for (const w of wbWhs) if (!out[w.id]) { const t = /\u0444\u0444|\u0444\u0443\u043b\u0444|\u0430\u043b\u044c\u0444\u0430|ff|fulf|celicom/i.test(w.name) ? ff : own; if (t) out[w.id] = t.id; }
  return out;
}

export type Fetcher = (url: string, body?: unknown) => Promise<unknown>;
type Tx = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;
export async function syncFbs(tx: Tx, orgId: string, userId: string | null, fetcher?: Fetcher, progress: (s: string) => void = () => {}) {
  let token = "";
  const f: Fetcher = fetcher ?? (async (url, body) => wb(url, token || (token = await tx((q) => wbToken(q, orgId))), body));
  const settings = loadSettings();
  const orders = loadOrders();
  const whs = ((await f(`${MP}/api/v3/warehouses`)) as Row[] ?? []).map((w) => ({ id: String(w.id), name: String(w.name ?? "") }));
  const ours = (await tx((q) => q.query<{ id: string; name: string; type: string }>("SELECT id, name, type FROM warehouses WHERE organization_id = $1", [orgId]))).rows;
  settings.wbWarehouses = whs; settings.map = defaultMap(whs, ours, settings.map);
  const startMs = new Date(`${settings.startDate}T00:00:00+03:00`).getTime();
  const from = Math.floor(Math.max(startMs, Date.now() - 29 * 864e5) / 1000);
  const add = (r: Row) => {
    const id = String(r.id); const created = String(r.createdAt ?? "");
    if (orders[id] || new Date(created).getTime() < startMs) return;
    orders[id] = { id, wbWh: String(r.warehouseId ?? ""), createdAt: created, article: String(r.article ?? ""), skus: ((r.skus as unknown[]) ?? []).map(String), nmId: String(r.nmId ?? ""), supplier: "", wb: "", stage: "none" };
  };
  progress("\u0437\u0430\u043a\u0430\u0437\u044b");
  for (let next = 0, i = 0; i < 50; i++) {
    const r = (await f(`${MP}/api/v3/orders?limit=1000&next=${next}&dateFrom=${from}`)) as Row;
    const list = (r?.orders as Row[]) ?? [];
    list.forEach(add);
    next = Number(r?.next ?? 0);
    if (list.length < 1000 || !next) break;
  }
  (((await f(`${MP}/api/v3/orders/new`)) as Row)?.orders as Row[] ?? []).forEach(add);
  const open = Object.values(orders).filter((o) => o.stage !== "canceled" && !(o.stage === "written" && o.wb === "sold"));
  progress("\u0441\u0442\u0430\u0442\u0443\u0441\u044b");
  for (let i = 0; i < open.length; i += 1000) {
    const chunk = open.slice(i, i + 1000);
    const r = (await f(`${MP}/api/v3/orders/status`, { orders: chunk.map((o) => Number(o.id)) })) as Row;
    for (const s of (r?.orders as Row[]) ?? []) { const o = orders[String(s.id)]; if (o) { o.supplier = String(s.supplierStatus ?? ""); o.wb = String(s.wbStatus ?? ""); } }
  }
  const res = await applyAll(tx, orgId, userId, orders, settings);
  settings.lastRun = new Date().toISOString(); settings.lastResult = res; settings.lastError = "";
  saveSettings(settings); saveOrders(orders);
  return res;
}
export async function applyAll(tx: Tx, orgId: string, userId: string | null, orders: Record<string, FbsOrder>, settings: FbsSettings) {
  const c = { reserved: 0, written: 0, canceled: 0, errors: 0 };
  for (const o of Object.values(orders)) {
    const before = o.stage;
    const target = targetStage(o.supplier, o.wb);
    if (target === o.stage && !o.error) continue;
    const snap = { ...o };
    try { await tx((q) => applyOrder(q, orgId, userId, o, target, settings)); }
    catch (e) { Object.assign(o, snap, { error: e instanceof Error ? e.message : String(e) }); }
    if (o.stage !== before) { o.updatedAt = new Date().toISOString(); if (o.stage !== "none") c[o.stage]++; }
    if (o.error) c.errors++;
  }
  return `\u0440\u0435\u0437\u0435\u0440\u0432 ${c.reserved}, \u0441\u043f\u0438\u0441\u0430\u043d\u043e ${c.written}, \u043e\u0442\u043c\u0435\u043d\u0435\u043d\u043e ${c.canceled}, \u043e\u0448\u0438\u0431\u043e\u043a ${c.errors}`;
}

export function startFbsJob(tx: Tx, orgId: string, userId: string | null, trigger = "manual") {
  if (jobs.fbs?.running) return jobs.fbs;
  return start("fbs", (p) => syncFbs(tx, orgId, userId, undefined, p).catch((e) => {
    const s = loadSettings(); s.lastRun = new Date().toISOString(); s.lastError = e instanceof Error ? e.message : String(e); saveSettings(s); throw e;
  }), trigger);
}
export function scheduleFbs(run: () => void) {
  return setInterval(run, 15 * 60_000);
}
export function fbsStatus() {
  const s = loadSettings(); const o = Object.values(loadOrders()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const counts: Record<string, number> = {};
  for (const x of o) counts[x.stage] = (counts[x.stage] ?? 0) + 1;
  return { settings: s, counts, errors: o.filter((x) => x.error).length, orders: o.slice(0, 100), job: jobs.fbs ?? null };
}
