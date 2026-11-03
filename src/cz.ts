import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { errText, logHttp, logInfo } from "./logger.js";
import { importCodes, parseCodes, setStatus } from "./marking.js";
import { readXlsx } from "./xlsx-read.js";

// Честный знак (ГИС МТ, True API). Каркас: настройки, клиент с песочницей, авторизация по УКЭП,
// проверка кодов, импорт КИЗ из файла, привязка КИЗ к заказам FBS. Боевой контур выключен по умолчанию.
export const CZ_HOSTS = {
  sandbox: "https://markirovka.sandbox.crptech.ru/api/v3/true-api",
  prod: "https://markirovka.crpt.ru/api/v3/true-api",
} as const;
export type CzMode = keyof typeof CZ_HOSTS;
export interface CzSettings {
  inn: string; mode: CzMode; allowProd: boolean; productGroup: string;
  signMode: "manual" | "cryptopro"; certThumbprint: string; cryptcpPath: string;
  token?: string; tokenExpires?: string; tokenMode?: CzMode;
}
const dir = () => process.env.CZ_DIR ?? join(process.cwd(), "data");
const file = () => join(dir(), "cz.json");
const DEF: CzSettings = { inn: "", mode: "sandbox", allowProd: false, productGroup: "chemistry", signMode: "manual", certThumbprint: "", cryptcpPath: "" };
export function loadCz(): CzSettings { try { return { ...DEF, ...(existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : {}) }; } catch { return { ...DEF }; } }
function saveCz(s: CzSettings) {
  mkdirSync(dir(), { recursive: true }); writeFileSync(file(), JSON.stringify(s));
  try { chmodSync(file(), 0o600); } catch { /* Windows */ }
}
const tokenValid = (s: CzSettings) => Boolean(s.token && s.tokenExpires && Date.parse(s.tokenExpires) > Date.now() && s.tokenMode === s.mode);
/** Публичный вид настроек: токен не отдаётся, только признак и срок. */
export function czPublic(s = loadCz()) {
  const { token: _t, ...rest } = s;
  return { ...rest, hasToken: tokenValid(s), baseUrl: CZ_HOSTS[s.mode] };
}
export function setCzSettings(body: Record<string, unknown>) {
  const s = loadCz();
  if (body.inn !== undefined) {
    const inn = String(body.inn).trim();
    if (inn && !/^\d{10}$|^\d{12}$/.test(inn)) throw new HttpError(400, "ИНН: 10 цифр (юрлицо) или 12 цифр (ИП)");
    s.inn = inn;
  }
  if (body.mode !== undefined) { const m = String(body.mode); if (m !== "sandbox" && m !== "prod") throw new HttpError(400, "Режим: sandbox или prod"); s.mode = m; }
  if (body.allowProd !== undefined) s.allowProd = Boolean(body.allowProd);
  if (body.productGroup !== undefined) s.productGroup = String(body.productGroup).trim() || "chemistry";
  if (body.signMode !== undefined) s.signMode = body.signMode === "cryptopro" ? "cryptopro" : "manual";
  if (body.certThumbprint !== undefined) s.certThumbprint = String(body.certThumbprint).replace(/\s/g, "");
  if (body.cryptcpPath !== undefined) s.cryptcpPath = String(body.cryptcpPath).trim();
  if (body.token !== undefined) { const t = String(body.token).trim(); s.token = t || undefined; s.tokenExpires = t ? new Date(Date.now() + 10 * 3600_000).toISOString() : undefined; s.tokenMode = s.mode; }
  if (s.mode === "prod" && !s.allowProd) throw new HttpError(400, "Боевой режим включается только вместе с флагом «Разрешить боевой контур»");
  saveCz(s);
  logInfo("cz_settings", { mode: s.mode, inn: s.inn, signMode: s.signMode });
  return czPublic(s);
}

export type CzFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text: () => Promise<string> }>;
let fetcher: CzFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
export function setCzFetch(f: CzFetch | null) { fetcher = f ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })); }

/** Запрос к True API. В боевом контуре — только при allowProd и ИНН. */
export async function czRequest(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}, s = loadCz()) {
  if (s.mode === "prod" && (!s.allowProd || !s.inn)) throw new HttpError(400, "Боевой контур ЧЗ выключен");
  const headers: Record<string, string> = { accept: "application/json", "Content-Type": "application/json" };
  if (init.auth !== false) {
    if (!tokenValid(s)) throw new HttpError(400, "Нет действующего токена ЧЗ — выполните вход по УКЭП");
    headers.Authorization = "Bearer " + s.token;
  }
  const url = CZ_HOSTS[s.mode] + path;
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const t0 = Date.now();
  let res;
  try { res = await fetcher(url, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }); }
  catch (e) { logHttp("cz", method, url, null, t0, { error: errText(e) }); throw new HttpError(502, "ЧЗ: нет связи: " + errText(e)); }
  logHttp("cz", method, url, res.status, t0, { mode: s.mode });
  const text = await res.text();
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 300) }; }
  if (res.status >= 400) throw new HttpError(502, `ЧЗ ${res.status}: ${String((json as { error_message?: string }).error_message ?? text).slice(0, 300)}`);
  return json;
}

/** Шаг 1 авторизации: пара uuid/data для подписи. */
export async function czAuthKey() { return (await czRequest("/auth/key", { auth: false })) as { uuid: string; data: string }; }

/** Подпись строки присоединённой подписью CAdES-BES через КриптоПро (cryptcp). Только Windows/сервер с установленным КриптоПро CSP. */
export async function signCryptoPro(data: string, s = loadCz()): Promise<string> {
  if (!s.cryptcpPath || !s.certThumbprint) throw new HttpError(400, "Укажите путь к cryptcp и отпечаток сертификата");
  const d = join(tmpdir(), "cz-sign-" + Date.now());
  mkdirSync(d, { recursive: true });
  const inp = join(d, "data.txt"), out = join(d, "data.txt.sig");
  try {
    writeFileSync(inp, data);
    await promisify(execFile)(s.cryptcpPath, ["-sign", "-thumbprint", s.certThumbprint, "-nochain", "-der", "-strict", inp, out], { timeout: 60_000 });
    return readFileSync(out).toString("base64");
  } catch (e) { throw new HttpError(502, "КриптоПро: " + errText(e)); }
  finally { rmSync(d, { recursive: true, force: true }); }
}

/** Шаг 2: обмен подписанных данных на токен. signature — base64 присоединённой подписи; если не передана и signMode=cryptopro, подписываем сами. */
export async function czSignIn(body: Record<string, unknown>) {
  const s = loadCz();
  let uuid = String(body.uuid ?? ""), signature = String(body.signature ?? "").replace(/\s/g, "");
  if (!uuid || (!signature && s.signMode === "cryptopro")) {
    const k = await czAuthKey(); uuid = k.uuid;
    if (!signature) signature = await signCryptoPro(k.data, s);
  }
  if (!signature) throw new HttpError(400, "Нужна подпись данных /auth/key (base64)");
  const r = (await czRequest("/auth/simpleSignIn", { body: { uuid, data: signature, ...(s.inn ? { inn: s.inn } : {}) }, auth: false }, s)) as { token?: string };
  if (!r.token) throw new HttpError(502, "ЧЗ не вернул токен");
  s.token = r.token; s.tokenExpires = new Date(Date.now() + 10 * 3600_000).toISOString(); s.tokenMode = s.mode;
  saveCz(s);
  logInfo("cz_signin", { mode: s.mode });
  return czPublic(s);
}

/** Проверка статусов кодов в ГИС МТ (метод /cises/info). */
export async function czCheckCodes(codes: string[]) {
  if (!codes.length) throw new HttpError(400, "Нет кодов");
  return czRequest("/cises/info", { body: codes.slice(0, 1000) });
}

/** GTIN из кода маркировки: (01) + 14 цифр в начале. */
export function gtinOf(code: string) { const m = /^01(\d{14})/.exec(code.replace(/^\(01\)/, "01").replace(/^\]C1|^\u00e8/, "")); return m ? m[1]! : ""; }
/** Убирает GS-символы и криптохвост для отображения; сам код хранится как есть. */
export const cisShort = (code: string) => { const g = gtinOf(code); const m = /^01\d{14}21([^\u001d]+)/.exec(code); return g && m ? "01" + g + "21" + m[1] : code; };

/** Коды из CSV/TXT/XLSX: первый столбец (или колонка с заголовком «код»/«КИ»/«cis»). */
export function codesFromFile(name: string, b64: string): string[] {
  const buf = Buffer.from(b64.replace(/^data:[^,]*,/, ""), "base64");
  if (/\.xlsx$/i.test(name) || (buf[0] === 0x50 && buf[1] === 0x4b)) {
    let rows: string[][];
    try { rows = readXlsx(buf); } catch (e) { throw new HttpError(400, "Не удалось прочитать Excel: " + errText(e)); }
    const hi = rows.findIndex((r) => r.some((c) => /^(код|ки|киз|cis|код маркировки)/i.test(String(c).trim())));
    const ci = hi >= 0 ? rows[hi]!.findIndex((c) => /^(код|ки|киз|cis|код маркировки)/i.test(String(c).trim())) : 0;
    return parseCodes(rows.slice(hi + 1).map((r) => String(r[ci] ?? "")).join("\n"));
  }
  return parseCodes(buf.toString("utf8"));
}

/** Импорт КИЗ из файла. Без выбранного товара коды раскладываются по товарам по GTIN (штрихкод товара). */
export async function importCodesFile(q: Queryable, orgId: string, body: Record<string, unknown>) {
  const codes = codesFromFile(String(body.name ?? ""), String(body.file ?? ""));
  if (!codes.length) throw new HttpError(400, "В файле не найдено кодов маркировки");
  const receiptDocId = body.receiptDocId ? String(body.receiptDocId) : undefined;
  if (body.itemId) return { ...(await importCodes(q, orgId, { itemId: body.itemId, receiptDocId, text: codes.join("\n") })), total: codes.length, unmatched: [] as string[] };
  const items = await q.query<{ id: string; barcode: string }>("SELECT id, barcode FROM items WHERE organization_id = $1", [orgId]);
  const extra = await q.query<{ item_id: string; barcode: string }>("SELECT item_id, barcode FROM item_barcodes WHERE organization_id = $1", [orgId]);
  const byGtin = new Map<string, string>();
  for (const i of items.rows) if (/^\d{8,14}$/.test(i.barcode)) byGtin.set(i.barcode.padStart(14, "0"), i.id);
  for (const i of extra.rows) if (/^\d{8,14}$/.test(i.barcode)) byGtin.set(i.barcode.padStart(14, "0"), i.item_id);
  const groups = new Map<string, string[]>(); const unmatched: string[] = [];
  for (const c of codes) { const it = byGtin.get(gtinOf(c)); if (!it) { unmatched.push(cisShort(c)); continue; } groups.set(it, [...(groups.get(it) ?? []), c]); }
  let added = 0, existing = 0; const conflicts: string[] = [];
  for (const [itemId, list] of groups) { const r = await importCodes(q, orgId, { itemId, receiptDocId, text: list.join("\n") }); added += r.added; existing += r.existing; conflicts.push(...r.conflicts); }
  return { added, existing, conflicts, unmatched: unmatched.slice(0, 50), total: codes.length };
}

// ---- Привязка КИЗ к заказам FBS (для передачи в WB: PUT /api/v3/orders/{id}/meta/sgtin) ----
export async function fbsCodes(q: Queryable, orgId: string, orderId?: string) {
  const r = await q.query<{ code: string; order_id: string; item_id: string | null; created_at: string; sent_at: string | null }>(
    `SELECT code, order_id, item_id, created_at, sent_at FROM cz_fbs_codes WHERE organization_id = $1${orderId ? " AND order_id = $2" : ""} ORDER BY created_at DESC LIMIT 500`, orderId ? [orgId, orderId] : [orgId]);
  return r.rows.map((x) => ({ code: x.code, short: cisShort(x.code), orderId: x.order_id, itemId: x.item_id, createdAt: new Date(Number(x.created_at)).toISOString(), sentAt: x.sent_at ? new Date(Number(x.sent_at)).toISOString() : null }));
}
export async function bindFbsCodes(q: Queryable, orgId: string, orderId: string, body: Record<string, unknown>, order?: { itemId?: string }) {
  if (!/^\d+$/.test(orderId)) throw new HttpError(400, "Номер сборочного задания WB — число");
  const codes = Array.isArray(body.codes) ? body.codes.map(String).map((c) => c.trim()).filter(Boolean) : parseCodes(String(body.text ?? ""));
  if (!codes.length) throw new HttpError(400, "Нет кодов");
  const known = await q.query<{ code: string; item_id: string }>("SELECT code, item_id FROM marking_codes WHERE organization_id = $1", [orgId]);
  const reg = new Map(known.rows.map((r) => [r.code, r.item_id]));
  const { marking } = await import("./marking.js");
  const all = new Map((await marking(q, orgId, order?.itemId ?? "")).codes.map((c) => [c.code, c]));
  const errors: string[] = []; const ok: string[] = [];
  for (const code of codes) {
    const used = await q.query<{ order_id: string }>("SELECT order_id FROM cz_fbs_codes WHERE organization_id = $1 AND code = $2", [orgId, code]);
    if (used.rows[0] && used.rows[0].order_id !== orderId) { errors.push(`${cisShort(code)}: уже привязан к заказу ${used.rows[0].order_id}`); continue; }
    if (used.rows[0]) continue;
    const itemId = all.get(code)?.itemId ?? reg.get(code);
    if (order?.itemId && itemId && itemId !== order.itemId) { errors.push(`${cisShort(code)}: код другого товара`); continue; }
    if (order?.itemId && !itemId) { errors.push(`${cisShort(code)}: кода нет в справочнике КИЗ`); continue; }
    if (all.get(code)?.status === "sold") { errors.push(`${cisShort(code)}: код уже продан`); continue; }
    await q.query("INSERT INTO cz_fbs_codes (organization_id, code, order_id, item_id, created_at) VALUES ($1, $2, $3, $4, $5)", [orgId, code, orderId, itemId ?? order?.itemId ?? null, Date.now()]);
    ok.push(code);
  }
  if (ok.length) await setStatus(q, orgId, { status: "shipped", codes: ok }).catch(() => undefined);
  logInfo("cz_fbs_bind", { orderId, added: ok.length, errors: errors.length });
  return { added: ok.length, errors, codes: await fbsCodes(q, orgId, orderId) };
}
export async function unbindFbsCode(q: Queryable, orgId: string, code: string) {
  const r = await q.query("DELETE FROM cz_fbs_codes WHERE organization_id = $1 AND code = $2 AND sent_at IS NULL", [orgId, code]);
  if (!r.rowCount) throw new HttpError(400, "Код не найден или уже передан в WB");
  await setStatus(q, orgId, { status: "in_stock", codes: [code] }).catch(() => undefined);
  return { ok: true };
}
/** Тело запроса WB для передачи КИЗ сборочного задания. Сама отправка не выполняется без CZ_WB_SEND=1. */
export const wbSgtinPayload = (codes: string[]) => ({ sgtins: codes });
