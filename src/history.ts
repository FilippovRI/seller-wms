import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { wbRequest } from "./connectors/wb-limiter.js";
import { cleanWarehouseName, wbSupplyStatusName } from "./wb-status.js";
import { errText, jobFinished, jobStarted, logHttp } from "./logger.js";

// История: отгрузки фулфилмента (Celicom), поставки WB, отчёты WB о реализации.
// Всё пишется в data/*.json; задачи идут в фоне, по одной, с соблюдением лимитов WB.
const DIR = join(process.cwd(), "data");
const F = { ff: join(DIR, "ff-shipments.json"), sup: join(DIR, "wb-supplies.json"), rr: join(DIR, "wb-realization.json") };
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function save(f: string, v: unknown) { mkdirSync(DIR, { recursive: true }); writeFileSync(f, JSON.stringify(v)); }

export const jobs: Record<string, { running: boolean; progress: string; error: string; at: string }> = {};
export function start(name: string, fn: (p: (s: string) => void) => Promise<string>, trigger = "manual") {
  if (jobs[name]?.running) throw new HttpError(409, "Уже идёт загрузка");
  const j: { running: boolean; progress: string; error: string; at: string } = (jobs[name] = { running: true, progress: "старт", error: "", at: new Date().toISOString() });
  const run = jobStarted(name, trigger);
  fn((s) => { j.progress = s; }).then(async (s) => { await jobFinished(await run, name, true, String(s ?? "")); return s; }, async (e) => { await jobFinished(await run, name, false, errText(e)); throw e; }).then((s) => { j.progress = s; }).catch((e) => { j.error = e instanceof Error ? e.message : String(e); }).finally(() => { j.running = false; j.at = new Date().toISOString(); });
  return j;
}

/** Запрос к WB, ждущий своей очереди: лимитер сам решает, когда можно слать. */
export async function wb(url: string, token: string, body?: unknown) {
  let netFails = 0;
  for (let i = 0; i < 200; i++) {
    try { const r = await wbRequest(url, { method: body ? "POST" : "GET", token, body }); netFails = 0; return r; }
    catch (e) {
      if (e instanceof HttpError && e.status === 429) { await sleep((e as { fromWb?: boolean }).fromWb ? 120_000 : 30_000); continue; }
      const msg = e instanceof Error ? e.message + " " + String((e as { cause?: { code?: string } }).cause?.code ?? "") : String(e);
      if ((!(e instanceof HttpError) || e.status === 502) && /fetch failed|timeout|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|socket|network|aborted/i.test(msg)) {
        if (++netFails >= 5) throw new Error("WB: \u043d\u0435\u0442 \u0441\u0432\u044f\u0437\u0438 (5 \u043f\u043e\u043f\u044b\u0442\u043e\u043a \u043f\u043e\u0434\u0440\u044f\u0434): " + msg);
        await sleep(60_000); continue;
      }
      throw e;
    }
  }
  throw new HttpError(429, "WB: too many retries");
}

export async function wbToken(q: Queryable, orgId: string) {
  const r = await q.query<{ wb_token: string; wb_finance_token: string }>("SELECT wb_token, wb_finance_token FROM companies WHERE organization_id = $1 AND (wb_token <> '' OR wb_finance_token <> '')", [orgId]);
  const t = r.rows[0]?.wb_finance_token || r.rows[0]?.wb_token;
  if (!t) throw new HttpError(400, "Не задан токен WB в организации");
  return t;
}
function ffCfg() {
  const c = readJson<{ url: string; token: string } | null>(join(DIR, "ff-config.json"), null);
  if (!c?.url || !c.token) throw new HttpError(400, "Не заданы адрес и токен фулфилмента");
  return c.url + "/api/" + c.token;
}
async function ffList(base: string, path: string, extra = "") {
  const out: Row[] = [];
  for (let page = 1; page <= 1000; page++) {
    const t0 = Date.now(); const url = `${base}/${path}/?limit=30&page=${page}${extra}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(90_000) }).catch((e) => { logHttp("celicom", "GET", url, null, t0, { error: errText(e) }); throw e; });
    logHttp("celicom", "GET", url, res.status, t0, { page });
    if (!res.ok) throw new HttpError(502, "Celicom HTTP " + res.status);
    const j = (await res.json()) as { data?: Record<string, Row> | Row[] };
    const list = Array.isArray(j.data) ? j.data : Object.values(j.data ?? {});
    out.push(...list);
    if (list.length < 30) break;
    await sleep(700);
  }
  return out;
}

export function startFfShipments() {
  return start("ff", async (p) => {
    const base = ffCfg();
    p("отгрузки FBO");
    const ships = await ffList(base, "shipmentsfbo/list", "&with_packages=1&with_items=1");
    p("заявки на отгрузку");
    const orders = await ffList(base, "dispatchorders/list");
    const byShip = new Map<number, Row>();
    for (const o of orders) byShip.set(num(o.shipmentid), o);
    const rows = ships.map((s) => {
      const o = byShip.get(num(s.shipment_fbo_id));
      const info = (o?.addit_info as Row) ?? {};
      const items = new Map<string, { barcode: string; name: string; count: number }>();
      let boxes = 0;
      for (const pk of Object.values((s.packages as Record<string, Row>) ?? {})) {
        boxes++;
        for (const it of (pk.items as Row[]) ?? []) {
          const b = str(it.barcode);
          const cur = items.get(b) ?? { barcode: b, name: str(it.name), count: 0 };
          cur.count += num(it.count); items.set(b, cur);
        }
      }
      const list = [...items.values()];
      return { id: num(s.shipment_fbo_id), date: str(s.date_time), shipped: str(s.shipped_datetime), dispatchDate: str(s.dispatch_date), status: str(s.status), target: str(s.shipped_target),
        wbSupplyId: str(info.shipmentid), wbWarehouse: cleanWarehouseName(o?.warehouse), comment: str(o?.comment), boxes, qty: list.reduce((a, b) => a + b.count, 0), items: list };
    });
    save(F.ff, { at: new Date().toISOString(), rows });
    return `готово: ${rows.length} отгрузок`;
  });
}

export async function startWbSupplies(q: Queryable, orgId: string) {
  const t = await wbToken(q, orgId);
  return start("sup", (p) => syncWbSupplies(t, p));
}

/** Загрузка списка поставок WB с составом в data/wb-supplies.json (ручная кнопка и ежедневная загрузка). */
export async function syncWbSupplies(t: string, p: (s: string) => void = () => {}) {
  {
    const list: Row[] = [];
    for (let offset = 0; offset < 50_000; offset += 1000) {
      p(`список поставок: ${list.length}`);
      const r = (await wb(`https://supplies-api.wildberries.ru/api/v1/supplies?limit=1000&offset=${offset}`, t, { dates: [{ from: "2023-01-01", till: new Date().toISOString().slice(0, 10), type: "createDate" }] })) as Row[] | null;
      const arr = Array.isArray(r) ? r : [];
      list.push(...arr);
      if (arr.length < 1000) break;
    }
    const old = readJson<{ rows: Row[] }>(F.sup, { rows: [] });
    const known = new Map(old.rows.map((x) => [str(x.supplyId) + "/" + str(x.preorderId), x]));
    const rows: Row[] = [];
    let i = 0;
    for (const s of list) {
      i++;
      const supplyId = str(s.supplyID), preorderId = str(s.preorderID);
      const prev = known.get(supplyId + "/" + preorderId);
      const done = str(s.factDate) !== "";
      let goods = prev && done && Array.isArray(prev.goods) && (prev.goods as Row[]).length ? (prev.goods as Row[]) : null;
      if (!goods) {
        p(`состав поставок: ${i}/${list.length}`);
        const id = supplyId || preorderId;
        const g = (await wb(`https://supplies-api.wildberries.ru/api/v1/supplies/${id}/goods?limit=1000&offset=0&isPreorderID=${supplyId ? "false" : "true"}`, t)) as Row[] | null;
        goods = (Array.isArray(g) ? g : []).map((x) => ({ barcode: str(x.barcode), vendorCode: str(x.vendorCode), nmId: str(x.nmID), quantity: num(x.quantity), accepted: num(x.acceptedQuantity ?? x.readyForSaleQuantity) }));
      }
      rows.push({ supplyId, preorderId, createDate: str(s.createDate), supplyDate: str(s.supplyDate), factDate: str(s.factDate), status: str(s.statusName ?? s.statusID), warehouse: str(s.warehouseName ?? s.actualWarehouseName), boxType: str(s.boxTypeName), goods });
      if (i % 10 === 0) save(F.sup, { at: new Date().toISOString(), rows: [...rows, ...old.rows.filter((x) => !rows.some((r) => r.supplyId === x.supplyId && r.preorderId === x.preorderId))] });
    }
    save(F.sup, { at: new Date().toISOString(), rows });
    return `готово: ${rows.length} поставок`;
  }
}

/** recent=true: догрузка только двух последних месяцев, строки объединяются с уже загруженными по rrId. */
export async function startWbRealization(q: Queryable, orgId: string, recent = false) {
  const t = await wbToken(q, orgId);
  return start("rr", async (p) => {
    const rows: Row[] = [];
    const months: [string, string][] = [];
    const now = new Date();
    const first = recent ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)) : new Date(Date.UTC(2024, 0, 1));
    const prev = recent ? readJson<{ at?: string; rows: Row[] }>(F.rr, { rows: [] }).rows : [];
    const finish = () => { if (!recent) return rows; const m = new Map<number, Row>(); for (const x of prev) m.set(num(x.rrId), x); for (const x of rows) m.set(num(x.rrId), x); return [...m.values()]; };
    for (let d = first; d < new Date(); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
      const e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
      months.push([d.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]);
    }
    for (const [mFrom, to] of months) {
    let rrd = 0;
    for (let page = 1; page < 500; page++) {
      p(`строк отчёта: ${rows.length}`);
      const r = (await wb("https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed", t, { dateFrom: mFrom + "T00:00:00+03:00", dateTo: to + "T23:59:59+03:00", period: "weekly", limit: 100000, rrdId: rrd })) as Row[] | { data?: Row[] } | null;
      const arr = Array.isArray(r) ? r : Array.isArray((r as { data?: Row[] } | null)?.data) ? ((r as { data: Row[] }).data) : [];
      if (!arr.length) break;
      for (const x of arr) rows.push({
        report: num(x.reportId ?? x.realizationreport_id), from: str(x.dateFrom ?? x.date_from).slice(0, 10), to: str(x.dateTo ?? x.date_to).slice(0, 10), rrId: num(x.rrdId ?? x.rrd_id), date: str(x.rrDate ?? x.rr_dt).slice(0, 10),
        nmId: str(x.nmId ?? x.nm_id), sa: str(x.vendorCode ?? x.sa_name), barcode: str(x.barcode), doc: str(x.docTypeName ?? x.doc_type_name), oper: str(x.sellerOperName ?? x.supplier_oper_name), qty: num(x.quantity),
        retail: num(x.retailPriceWithDisc ?? x.retail_price_withdisc_rub), pay: num(x.forPay ?? x.ppvz_for_pay), delivery: num(x.deliveryService ?? x.delivery_rub), storage: num(x.paidStorage ?? x.storage_fee), penalty: num(x.penalty),
        deduction: num(x.deduction), acceptance: num(x.paidAcceptance ?? x.acceptance), office: str(x.officeName ?? x.office_name), srid: str(x.srid),
        ...realizationExtra(x),
      });
      rrd = num(arr[arr.length - 1].rrdId ?? arr[arr.length - 1].rrd_id);
      if (!recent) save(F.rr, { at: new Date().toISOString(), rows });
      if (arr.length < 100_000) break;
    }
    }
    const all = finish();
    save(F.rr, { at: new Date().toISOString(), rows: all });
    return recent ? `готово: обновлено ${rows.length} строк, всего ${all.length}` : `готово: ${rows.length} строк`;
  });
}

/** Доп. поля отчёта реализации для дашборда (эквайринг, комиссия, СПП, возмещения). */
export function realizationExtra(x: Row): Row {
  return {
    retailPrice: num(x.retailPrice ?? x.retail_price), retailAmount: num(x.retailAmount ?? x.retail_amount), spp: num(x.spp ?? x.ppvz_spp_prc),
    acquiring: num(x.acquiringFee ?? x.acquiring_fee), commission: num(x.ppvzSalesCommission ?? x.ppvz_sales_commission), rebill: num(x.rebillLogisticCost ?? x.rebill_logistic_cost),
    pvzReward: num(x.ppvzReward ?? x.ppvz_reward), cashback: num(x.cashbackAmount ?? x.cashback_amount) + num(x.cashbackCommissionChange ?? x.cashback_commission_change),
    ext: 1,
  };
}

export function history() {
  const ff = readJson<{ at?: string; rows: Row[] }>(F.ff, { rows: [] });
  const sup = readJson<{ at?: string; rows: Row[] }>(F.sup, { rows: [] });
  const rr = readJson<{ at?: string; rows: Row[] }>(F.rr, { rows: [] });
  const ffIds = new Set(ff.rows.map((x) => str(x.wbSupplyId)).filter(Boolean));
  const supplies = sup.rows.map((s): Row => {
    const g = (s.goods as Row[]) ?? [];
    return { ...s, warehouse: cleanWarehouseName(s.warehouse), statusName: wbSupplyStatusName(s.status), goods: undefined, qty: g.reduce((a, b) => a + num(b.quantity), 0), accepted: g.reduce((a, b) => a + num(b.accepted), 0), source: ffIds.has(str(s.supplyId)) ? "ff" : "own" };
  }).sort((a, b) => str(b.createDate).localeCompare(str(a.createDate)));
  const reports = new Map<number, Row & { from: string; to: string }>();
  for (const x of rr.rows) {
    const k = num(x.report);
    const r = reports.get(k) ?? { report: k, from: str(x.from), to: str(x.to), sales: 0, returns: 0, pay: 0, delivery: 0, storage: 0, penalty: 0, deduction: 0, acceptance: 0 };
    const doc = str(x.doc);
    if (doc.startsWith("Продажа")) { r.sales = num(r.sales) + num(x.qty); r.pay = num(r.pay) + num(x.pay); }
    else if (doc.startsWith("Возврат")) { r.returns = num(r.returns) + num(x.qty); r.pay = num(r.pay) - num(x.pay); }
    else r.pay = num(r.pay) + num(x.pay);
    for (const f of ["delivery", "storage", "penalty", "deduction", "acceptance"]) r[f] = num(r[f]) + num(x[f]);
    reports.set(k, r);
  }
  const weeks = [...reports.values()].map((r) => ({ ...r, total: num(r.pay) - num(r.delivery) - num(r.storage) - num(r.penalty) - num(r.deduction) - num(r.acceptance) }))
    .sort((a, b) => b.from.localeCompare(a.from));
  return { jobs, ff: { at: ff.at, rows: ff.rows.map((x) => ({ ...x, wbWarehouse: cleanWarehouseName(x.wbWarehouse), items: undefined })) }, supplies: { at: sup.at, rows: supplies }, weeks: { at: rr.at, rows: weeks } };
}
