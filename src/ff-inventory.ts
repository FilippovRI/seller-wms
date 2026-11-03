import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { readXlsx } from "./xlsx-read.js";
import { saveDocument } from "./store.js";

// Инвентаризации ФФ: загрузка из Celicom (inventory/list, только чтение) или из Excel-файла ФФ.
// Хранение — data/ff-inventories.json, ключ идемпотентности: cel:inv:<id> или xls:<хеш файла>.
// Загрузка из API выключена по умолчанию (data/ff-inventory.json {apiEnabled}), в расписание не входит.
const dir = () => process.env.FF_DATA_DIR ?? join(process.cwd(), "data");
const file = () => join(dir(), "ff-inventories.json");
const settingsFile = () => join(dir(), "ff-inventory.json");
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const numOrNull = (v: unknown) => { const s = str(v).replace(/\s/g, "").replace(",", "."); if (!s) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function writeJson(f: string, v: unknown) { mkdirSync(dir(), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 1)); }

export type InvLine = { article: string; barcode: string; name: string; expected: number | null; counted: number };
export type Inventory = { key: string; source: "api" | "excel"; number: string; date: string; status: string; comment: string; fileName?: string; loadedAt: string; lines: InvLine[] };

export const loadInventories = () => readJson<Inventory[]>(file(), []);
export const inventorySettings = () => ({ apiEnabled: false, ...readJson<{ apiEnabled?: boolean }>(settingsFile(), {}) });
export function setInventorySettings(body: Row) { const s = { ...inventorySettings(), apiEnabled: body.apiEnabled === true }; writeJson(settingsFile(), s); return s; }

/** Добавляет/обновляет инвентаризации по ключу. Повторная загрузка не плодит дубли. */
export function mergeInventories(list: Inventory[]) {
  const all = loadInventories();
  let added = 0, updated = 0;
  for (const inv of list) {
    const i = all.findIndex((x) => x.key === inv.key);
    if (i >= 0) { all[i] = inv; updated++; } else { all.push(inv); added++; }
  }
  all.sort((a, b) => b.date.localeCompare(a.date));
  writeJson(file(), all);
  return { added, updated, total: all.length };
}

/** Документ Celicom inventory/list → наша инвентаризация. count позиции — фактически посчитано. */
export function fromCelicom(d: Row, now = new Date().toISOString()): Inventory {
  const src = (d.items ?? []) as Row[] | Record<string, Row>;
  const items = Array.isArray(src) ? src : Object.values(src);
  return {
    key: "cel:inv:" + str(d.id), source: "api", number: str(d.id), date: str(d.date_time), status: str(d.status_text) || "—", comment: str(d.comment), loadedAt: now,
    lines: items.map((x) => ({ article: str(x.article), barcode: str(x.barcode), name: str(x.name), expected: numOrNull(x.count_plan ?? x.expected ?? x.count_system), counted: numOrNull(x.count_fact ?? x.fact ?? x.count) ?? 0 })),
  };
}

function ffCfg() {
  const c = readJson<{ url?: string; token?: string } | null>(join(dir(), "ff-config.json"), null);
  if (!c?.url || !c.token) throw new HttpError(400, "Не задан адрес и токен фулфилмента");
  return c.url.replace(/\/+$/, "") + "/api/" + c.token;
}
/** Ручная загрузка из API (только чтение). Работает, только если включена в настройках. */
export async function loadFromApi(fetchFn: typeof fetch = fetch) {
  if (!inventorySettings().apiEnabled) throw new HttpError(400, "Загрузка инвентаризаций из API выключена в настройках");
  const base = ffCfg();
  const docs: Row[] = [];
  for (let page = 1; page <= 200; page++) {
    const res = await fetchFn(`${base}/inventory/list/?limit=30&page=${page}`, { signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new HttpError(502, "Celicom HTTP " + res.status + " inventory/list");
    const j = (await res.json()) as { status?: string; data?: Row[] | Record<string, Row> };
    if (j.status && j.status !== "OK") throw new HttpError(502, "Celicom: ошибка inventory/list");
    const l = Array.isArray(j.data) ? j.data : Object.values(j.data ?? {});
    docs.push(...l);
    if (l.length < 30) break;
    await new Promise((r) => setTimeout(r, 700));
  }
  return { fetched: docs.length, ...mergeInventories(docs.map((d) => fromCelicom(d))) };
}

const H = {
  article: /^(артикул|арт\.?|sku|article)/i,
  barcode: /штрих|barcode|ean/i,
  name: /^(наименование|название|товар|name)/i,
  expected: /(учет|учёт|ожида|план|по данным|систем|книжн|expected)/i,
  counted: /(факт|посчит|подсч|наличие|counted)/i,
};
/** Excel-файл инвентаризации ФФ: ищем строку заголовков с артикулом/штрихкодом и колонкой «Факт». */
export function parseInventoryXlsx(name: string, b64: string, now = new Date().toISOString()): Inventory {
  const buf = Buffer.from(b64.replace(/^data:[^,]*,/, ""), "base64");
  let rows: string[][];
  try { rows = readXlsx(buf); } catch (e) { throw new HttpError(400, "Не удалось прочитать Excel: " + (e as Error).message); }
  const hi = rows.findIndex((r) => r.some((c) => H.counted.test(str(c))) && r.some((c) => H.article.test(str(c)) || H.barcode.test(str(c))));
  if (hi < 0) throw new HttpError(400, "Не найдена строка заголовков: нужны «Артикул» или «Штрихкод» и «Факт»");
  const head = rows[hi]!.map(str);
  const col = (re: RegExp, not?: RegExp) => head.findIndex((c) => re.test(c) && !(not && not.test(c)));
  const ci = { article: col(H.article), barcode: col(H.barcode), name: col(H.name), counted: col(H.counted), expected: col(H.expected, H.counted) };
  const lines: InvLine[] = [];
  for (const r of rows.slice(hi + 1)) {
    const article = ci.article >= 0 ? str(r[ci.article]) : "", barcode = ci.barcode >= 0 ? str(r[ci.barcode]) : "";
    const counted = numOrNull(r[ci.counted]);
    if ((!article && !barcode) || counted === null) continue;
    lines.push({ article, barcode, name: ci.name >= 0 ? str(r[ci.name]) : "", expected: ci.expected >= 0 ? numOrNull(r[ci.expected]) : null, counted });
  }
  if (!lines.length) throw new HttpError(400, "В файле нет строк с фактическим количеством");
  const before = rows.slice(0, hi).flat().map(str).join(" ");
  const dm = /(\d{2})\.(\d{2})\.(\d{4})/.exec(before + " " + name) ?? null;
  const im = /(\d{4})-(\d{2})-(\d{2})/.exec(before + " " + name);
  const date = dm ? `${dm[3]}-${dm[2]}-${dm[1]}` : im ? im[0] : now.slice(0, 10);
  const nm = /№\s*([\w-]+)/.exec(before);
  return { key: "xls:" + createHash("sha1").update(buf).digest("hex").slice(0, 16), source: "excel", number: nm?.[1] ?? name.replace(/\.xlsx$/i, ""), date, status: "Из файла", comment: "", fileName: name, loadedAt: now, lines };
}
export function importInventoryFile(body: Row) {
  const inv = parseInventoryXlsx(str(body.name), str(body.file));
  if (body.date && /^\d{4}-\d{2}-\d{2}/.test(str(body.date))) inv.date = str(body.date);
  return { key: inv.key, lines: inv.lines.length, ...mergeInventories([inv]) };
}
export function deleteInventory(key: string) {
  const all = loadInventories(); const rest = all.filter((x) => x.key !== key);
  if (rest.length === all.length) throw new HttpError(404, "Инвентаризация не найдена");
  writeJson(file(), rest); return { ok: true };
}

async function ffWarehouse(q: Queryable, orgId: string) {
  const wh = await q.query<{ id: string; name: string }>("SELECT id, name FROM warehouses WHERE organization_id = $1 AND type = 'fulfillment' ORDER BY name LIMIT 1", [orgId]);
  if (!wh.rows[0]) throw new HttpError(400, "Нет склада фулфилмента");
  return wh.rows[0];
}
/** Строки инвентаризации с нашим учётом: на дату инвентаризации (конец дня) и сейчас. */
export async function inventoryDetail(q: Queryable, orgId: string, key: string) {
  const inv = loadInventories().find((x) => x.key === key);
  if (!inv) throw new HttpError(404, "Инвентаризация не найдена");
  const wh = await ffWarehouse(q, orgId);
  const items = (await q.query<{ id: string; sku: string; barcode: string; name: string }>("SELECT id, sku, barcode, name FROM items WHERE organization_id = $1", [orgId])).rows;
  const extra = (await q.query<{ item_id: string; barcode: string }>("SELECT item_id, barcode FROM item_barcodes WHERE organization_id = $1", [orgId]).catch(() => ({ rows: [] as { item_id: string; barcode: string }[] }))).rows;
  const bySku = new Map(items.map((i) => [i.sku.toLowerCase(), i]));
  const byBc = new Map(items.map((i) => [i.barcode, i]));
  for (const e of extra) { const it = items.find((i) => i.id === e.item_id); if (it) byBc.set(e.barcode, it); }
  const end = (inv.date.slice(0, 10) || "2100-01-01") + "T23:59:59+03:00";
  const at = new Map<string, number>(), now = new Map<string, number>();
  for (const r of (await q.query<{ item_id: string; a: string; n: string }>(
    "SELECT item_id, SUM(CASE WHEN created_at <= $3 THEN on_hand_delta ELSE 0 END) AS a, SUM(on_hand_delta) AS n FROM ledger_entries WHERE organization_id = $1 AND warehouse_id = $2 GROUP BY item_id", [orgId, wh.id, end])).rows) {
    at.set(r.item_id, Number(r.a) || 0); now.set(r.item_id, Number(r.n) || 0);
  }
  const rows = inv.lines.map((l) => {
    const it = byBc.get(l.barcode) ?? bySku.get(l.article.toLowerCase());
    const ours = it ? at.get(it.id) ?? 0 : null;
    return { itemId: it?.id ?? null, sku: it?.sku ?? l.article, barcode: l.barcode, name: it?.name ?? l.name, expected: l.expected, counted: l.counted,
      diffFf: l.expected === null ? null : l.counted - l.expected, ours, diffOurs: ours === null ? null : l.counted - ours, oursNow: it ? now.get(it.id) ?? 0 : null };
  });
  return { inventory: { ...inv, lines: undefined }, warehouse: wh, rows };
}
export function inventoryList(filter: { from?: string; to?: string; source?: string; search?: string }) {
  const s = (filter.search ?? "").toLowerCase();
  return loadInventories().filter((i) => (!filter.from || i.date.slice(0, 10) >= filter.from) && (!filter.to || i.date.slice(0, 10) <= filter.to) && (!filter.source || i.source === filter.source)
    && (!s || i.number.toLowerCase().includes(s) || i.lines.some((l) => l.article.toLowerCase().includes(s) || l.barcode.includes(s))))
    .map((i) => ({ key: i.key, source: i.source, number: i.number, date: i.date, status: i.status, comment: i.comment, fileName: i.fileName, lines: i.lines.length,
      counted: i.lines.reduce((a, l) => a + l.counted, 0), diffFf: i.lines.reduce((a, l) => a + (l.expected === null ? 0 : l.counted - l.expected), 0) }));
}
/** ЧЕРНОВИК корректировки ФФ по инвентаризации. Никогда не проводится автоматически.
 *  Новый остаток = наш текущий + (факт − наш на дату инвентаризации), т.е. учитывает движения после пересчёта. */
export async function inventoryDraft(q: Queryable, orgId: string, key: string, userId: string | null) {
  const d = await inventoryDetail(q, orgId, key);
  const lines = d.rows.filter((r) => r.itemId && r.diffOurs).map((r) => ({ itemId: r.itemId!, onHand: Math.max(0, (r.oursNow ?? 0) + (r.diffOurs ?? 0)) }));
  if (!lines.length) throw new HttpError(400, "Расхождений с нашим учётом нет");
  const ext = "ffinv:" + key;
  const payload = { warehouseId: d.warehouse.id, comment: `Корректировка по инвентаризации ФФ №${d.inventory.number} от ${d.inventory.date.slice(0, 10)}`, inventoryKey: key, lines };
  const old = (await q.query<{ id: string; status: string }>("SELECT id, status FROM documents WHERE organization_id = $1 AND external_id = $2", [orgId, ext])).rows[0];
  if (old && old.status !== "draft") throw new HttpError(400, "Корректировка по этой инвентаризации уже проведена");
  if (old) { await q.query("UPDATE documents SET payload = $1::jsonb WHERE organization_id = $2 AND id = $3", [JSON.stringify(payload), orgId, old.id]); return { id: old.id, lines: lines.length, created: false }; }
  const doc = await saveDocument(q, orgId, { type: "fulfillment_sync", status: "draft", payload, externalId: ext, responsibleUserId: userId, command: null });
  return { id: (doc as { id: string }).id, lines: lines.length, created: true };
}
