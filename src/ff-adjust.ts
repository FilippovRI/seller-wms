import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { ffReconcile } from "./ff-reconcile.js";
import { applyToDocument, saveDocument } from "./store.js";

// Корректировка остатка ФФ по API Celicom (черновики, проводятся кнопкой) и претензии к ФФ.
const dir = () => process.env.FF_CLAIMS_DIR || join(process.cwd(), "data");
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }

export type Claim = { id: string; itemId: string; sku: string; qty: number; reason: string; status: string; comment: string; createdAt: string };
export const CLAIM_STATUSES = ["open", "sent", "accepted", "rejected", "closed"];
const claimsFile = () => join(dir(), "ff-claims.json");
export const loadClaims = () => readJson<Claim[]>(claimsFile(), []);
function saveClaims(c: Claim[]) { mkdirSync(dir(), { recursive: true }); writeFileSync(claimsFile(), JSON.stringify(c, null, 1)); }

/** Добавляет претензии по недостачам, по которым ещё нет открытой; у открытых обновляет количество. */
export function prefillClaims(claims: Claim[], shortages: { itemId: string; sku: string; shortage: number }[], now = new Date().toISOString()) {
  const out = claims.map((c) => ({ ...c }));
  let added = 0;
  for (const s of shortages) {
    if (s.shortage <= 0) continue;
    const open = out.find((c) => c.itemId === s.itemId && c.status === "open");
    if (open) { open.qty = s.shortage; continue; }
    if (out.some((c) => c.itemId === s.itemId && c.status !== "closed" && c.status !== "rejected")) continue;
    out.push({ id: randomUUID(), itemId: s.itemId, sku: s.sku, qty: s.shortage, reason: "\u041d\u0435\u0434\u043e\u0441\u0442\u0430\u0447\u0430 \u043f\u043e \u0441\u0432\u0435\u0440\u043a\u0435 \u0441 \u0424\u0424", status: "open", comment: "", createdAt: now });
    added++;
  }
  return { claims: out, added };
}

async function ffWarehouse(q: Queryable, orgId: string) {
  const wh = await q.query<{ id: string; name: string }>("SELECT id, name FROM warehouses WHERE organization_id = $1 AND type = 'fulfillment' ORDER BY name LIMIT 1", [orgId]);
  if (!wh.rows[0]) throw new HttpError(400, "\u041d\u0435\u0442 \u0441\u043a\u043b\u0430\u0434\u0430 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430");
  return wh.rows[0];
}

export async function ffAdjustState(q: Queryable, orgId: string) {
  const wh = await ffWarehouse(q, orgId);
  const rec = await ffReconcile(q, orgId);
  const sys = new Map<string, number>();
  for (const r of (await q.query<{ item_id: string; q: string }>("SELECT item_id, SUM(on_hand_delta) AS q FROM ledger_entries WHERE organization_id = $1 AND warehouse_id = $2 GROUP BY item_id", [orgId, wh.id])).rows) sys.set(r.item_id, num(r.q));
  const rows = rec.rows.filter((r) => !r.itemId.startsWith("?:")).map((r) => ({ itemId: r.itemId, sku: r.sku, name: r.name, system: sys.get(r.itemId) ?? 0, api: r.ffStock, diff: r.ffStock - (sys.get(r.itemId) ?? 0), shortage: r.identity }))
    .filter((r) => r.system || r.api || r.shortage);
  const drafts = (await q.query<{ id: string; external_id: string; payload: { lines: { itemId: string; onHand: number }[]; system: number; api: number; sku: string }; created_at: string }>(
    "SELECT id, external_id, payload, created_at FROM documents WHERE organization_id = $1 AND status = 'draft' AND external_id LIKE 'ffadj:%' ORDER BY created_at", [orgId])).rows
    .map((d) => ({ id: d.id, sku: d.payload.sku, itemId: d.payload.lines[0]?.itemId, system: d.payload.system, api: d.payload.api, createdAt: d.created_at }));
  const live = new Map(rows.map((r) => [r.itemId, r.shortage]));
  const claims = loadClaims().map((c) => ({ ...c, shortage: live.get(c.itemId) ?? 0 }));
  return { warehouse: wh, rows, drafts, claims };
}

export async function createAdjustDrafts(q: Queryable, orgId: string, userId: string | null) {
  const st = await ffAdjustState(q, orgId);
  let created = 0;
  for (const r of st.rows) {
    const old = st.drafts.find((d) => d.itemId === r.itemId);
    if (r.diff === 0) { if (old) await q.query("UPDATE documents SET status = 'cancelled' WHERE organization_id = $1 AND id = $2", [orgId, old.id]); continue; }
    const payload = { warehouseId: st.warehouse.id, sku: r.sku, system: r.system, api: r.api, comment: "\u041a\u043e\u0440\u0440\u0435\u043a\u0442\u0438\u0440\u043e\u0432\u043a\u0430 \u043f\u043e \u043e\u0441\u0442\u0430\u0442\u043a\u0443 Celicom", lines: [{ itemId: r.itemId, onHand: r.api }] };
    if (old) await q.query("UPDATE documents SET payload = $1::jsonb WHERE organization_id = $2 AND id = $3", [JSON.stringify(payload), orgId, old.id]);
    else { await saveDocument(q, orgId, { type: "fulfillment_sync", status: "draft", payload, externalId: `ffadj:${r.itemId}:${Date.now()}`, responsibleUserId: userId, command: null }); created++; }
  }
  return { created, total: (await ffAdjustState(q, orgId)).drafts.length };
}

export async function postAdjustDrafts(q: Queryable, orgId: string, ids?: string[]) {
  const st = await ffAdjustState(q, orgId);
  let posted = 0;
  for (const d of st.drafts) {
    if (ids?.length && !ids.includes(d.id)) continue;
    const doc = (await q.query<{ payload: { warehouseId: string; lines: { itemId: string; onHand: number }[] } }>("SELECT payload FROM documents WHERE id = $1", [d.id])).rows[0];
    await applyToDocument(q, orgId, { id: d.id, status: "posted", payload: doc.payload, command: { type: "fulfillment_sync", warehouseId: doc.payload.warehouseId, lines: doc.payload.lines } });
    posted++;
  }
  return { posted };
}

export async function prefillFromShortages(q: Queryable, orgId: string) {
  const st = await ffAdjustState(q, orgId);
  const r = prefillClaims(loadClaims(), st.rows);
  saveClaims(r.claims);
  return { added: r.added };
}
export function addClaim(body: Partial<Claim>) {
  const c: Claim = { id: randomUUID(), itemId: String(body.itemId ?? ""), sku: String(body.sku ?? ""), qty: num(body.qty), reason: String(body.reason ?? ""), status: "open", comment: String(body.comment ?? ""), createdAt: new Date().toISOString() };
  if (!c.sku) throw new HttpError(400, "\u0423\u043a\u0430\u0436\u0438\u0442\u0435 \u0442\u043e\u0432\u0430\u0440");
  saveClaims([...loadClaims(), c]);
  return c;
}
export function updateClaim(id: string, body: Partial<Claim>) {
  const all = loadClaims();
  const c = all.find((x) => x.id === id);
  if (!c) throw new HttpError(404, "\u041f\u0440\u0435\u0442\u0435\u043d\u0437\u0438\u044f \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430");
  if (body.status !== undefined) { if (!CLAIM_STATUSES.includes(String(body.status))) throw new HttpError(400, "\u041d\u0435\u0432\u0435\u0440\u043d\u044b\u0439 \u0441\u0442\u0430\u0442\u0443\u0441"); c.status = String(body.status); }
  if (body.qty !== undefined) c.qty = num(body.qty);
  if (body.reason !== undefined) c.reason = String(body.reason);
  if (body.comment !== undefined) c.comment = String(body.comment);
  saveClaims(all);
  return c;
}
