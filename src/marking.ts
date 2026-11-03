import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";

// Честный знак — локальный учёт кодов без API ГИС МТ.
// Коды из проведённых документов (таблица marking_codes: in_stock / shipped) + реестр data/marking.json
// (импорт вставкой/CSV, статус «продан», ссылки на документы приёмки и отгрузки).
const mdir = () => process.env.MARKING_DIR ?? join(process.cwd(), "data");
const FILE_ = () => join(mdir(), "marking.json");
export type MarkStatus = "in_stock" | "shipped" | "sold";
export const MARK_STATUS: Record<MarkStatus, string> = { in_stock: "На складе", shipped: "Отгружен", sold: "Продан" };
interface Entry { itemId: string; status: MarkStatus; receiptDocId?: string; shipmentDocId?: string; importedAt: string; changedAt: string }
type Reg = Record<string, Entry>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
function load(): Reg { try { return existsSync(FILE_()) ? JSON.parse(readFileSync(FILE_(), "utf8")) : {}; } catch { return {}; } }
function save(r: Reg) { mkdirSync(mdir(), { recursive: true }); writeFileSync(FILE_(), JSON.stringify(r)); }

/** Код из строки: первый столбец CSV, без кавычек и пробелов; служебный символ GS сохраняется. */
export function parseCodes(text: string) {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let c = raw.split(/[;\t]/)[0]!.trim();
    if (c.startsWith('"') && c.endsWith('"')) c = c.slice(1, -1).replace(/""/g, '"');
    if (c.length >= 18 && !/^(код|code|cis|км)/i.test(c)) out.push(c);
  }
  return [...new Set(out)];
}

async function dbCodes(q: Queryable, orgId: string) {
  const r = await q.query<{ code: string; item_id: string; status: string }>("SELECT code, item_id, status FROM marking_codes WHERE organization_id = $1", [orgId]);
  return r.rows;
}

async function docExists(q: Queryable, orgId: string, id: string) {
  if (!id) return;
  const r = await q.query("SELECT id FROM documents WHERE organization_id = $1 AND id = $2", [orgId, id]);
  if (!r.rows[0]) throw new HttpError(400, "Документ не найден: " + id);
}

export async function importCodes(q: Queryable, orgId: string, body: Record<string, unknown>) {
  const itemId = str(body.itemId);
  const it = await q.query("SELECT id FROM items WHERE organization_id = $1 AND id = $2", [orgId, itemId]);
  if (!it.rows[0]) throw new HttpError(400, "Выберите товар");
  const receiptDocId = str(body.receiptDocId);
  await docExists(q, orgId, receiptDocId);
  const codes = parseCodes(str(body.text));
  if (!codes.length) throw new HttpError(400, "Не найдено ни одного кода (по одному в строке или первый столбец CSV)");
  const reg = load();
  const db = new Map((await dbCodes(q, orgId)).map((c) => [c.code, c]));
  const now = new Date().toISOString();
  let added = 0; const conflicts: string[] = []; let existing = 0;
  for (const code of codes) {
    const other = reg[code]?.itemId ?? db.get(code)?.item_id;
    if (other && other !== itemId) { conflicts.push(code); continue; }
    if (reg[code]) { existing++; if (receiptDocId && !reg[code].receiptDocId) reg[code].receiptDocId = receiptDocId; continue; }
    reg[code] = { itemId, status: db.get(code)?.status === "shipped" ? "shipped" : "in_stock", receiptDocId: receiptDocId || undefined, importedAt: now, changedAt: now };
    added++;
  }
  save(reg);
  return { added, existing, conflicts };
}

export async function setStatus(q: Queryable, orgId: string, body: Record<string, unknown>) {
  const status = str(body.status) as MarkStatus;
  if (!(status in MARK_STATUS)) throw new HttpError(400, "Неизвестный статус");
  const docId = str(body.docId);
  await docExists(q, orgId, docId);
  const codes = Array.isArray(body.codes) ? body.codes.map(str) : parseCodes(str(body.text));
  const reg = load();
  const db = new Map((await dbCodes(q, orgId)).map((c) => [c.code, c]));
  const now = new Date().toISOString();
  const missing: string[] = []; let changed = 0;
  for (const code of codes) {
    const e = reg[code] ?? (db.get(code) ? { itemId: db.get(code)!.item_id, status: db.get(code)!.status as MarkStatus, importedAt: now, changedAt: now } : null);
    if (!e) { missing.push(code); continue; }
    e.status = status; e.changedAt = now;
    if (docId && status !== "in_stock") e.shipmentDocId = docId;
    if (docId && status === "in_stock") e.receiptDocId = docId;
    reg[code] = e; changed++;
  }
  save(reg);
  return { changed, missing };
}

/** Сводка по товарам и (если указан itemId) список кодов товара. */
export async function marking(q: Queryable, orgId: string, itemId = "") {
  const items = await q.query<{ id: string; sku: string; name: string; requires_marking: boolean }>("SELECT id, sku, name, requires_marking FROM items WHERE organization_id = $1", [orgId]);
  const reg = load();
  const all = new Map<string, { code: string; itemId: string; status: MarkStatus; source: string; receiptDocId?: string; shipmentDocId?: string; changedAt?: string }>();
  for (const c of await dbCodes(q, orgId)) all.set(c.code, { code: c.code, itemId: c.item_id, status: c.status === "shipped" ? "shipped" : "in_stock", source: "документы" });
  for (const [code, e] of Object.entries(reg)) {
    const d = all.get(code);
    // «продан» и «отгружен» из реестра сильнее, чем «на складе» из документов; отгрузка документом сильнее «на складе» реестра
    const status = d && d.status === "shipped" && e.status === "in_stock" ? "shipped" : e.status;
    all.set(code, { code, itemId: e.itemId, status, source: d ? "документы + импорт" : "импорт", receiptDocId: e.receiptDocId, shipmentDocId: e.shipmentDocId, changedAt: e.changedAt });
  }
  const per = new Map<string, Record<MarkStatus, number>>();
  for (const c of all.values()) { const p = per.get(c.itemId) ?? { in_stock: 0, shipped: 0, sold: 0 }; p[c.status]++; per.set(c.itemId, p); }
  const rows = items.rows.map((i) => ({ itemId: i.id, sku: i.sku, name: i.name, requiresMarking: Boolean(i.requires_marking), ...(per.get(i.id) ?? { in_stock: 0, shipped: 0, sold: 0 }) }))
    .filter((r) => r.requiresMarking || r.in_stock || r.shipped || r.sold)
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  return { statuses: MARK_STATUS, rows, codes: itemId ? [...all.values()].filter((c) => c.itemId === itemId).sort((a, b) => a.code.localeCompare(b.code)) : [], items: items.rows.map((i) => ({ id: i.id, sku: i.sku, name: i.name })).sort((a, b) => a.name.localeCompare(b.name, "ru")) };
}
