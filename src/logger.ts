import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Queryable } from "./db.js";

// Структурированный журнал: JSON-строки в logs/app-YYYY-MM-DD.log (дата по МСК), хранение 30 дней.
export type Level = "info" | "warn" | "error";
export interface LogEntry { ts: string; level: Level; event: string; [k: string]: unknown }
const KEEP_DAYS = 30;
const logDir = () => process.env.LOG_DIR ?? join(process.cwd(), "logs");
const enabled = () => !process.env.VITEST || Boolean(process.env.LOG_DIR);
const mskDay = (ms = Date.now()) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);
let lastCleanup = "";

const SECRET_KEY = /token|password|passwd|secret|authorization|cookie|api[-_]?key|signature|^data$/i;
/** Маскирует секреты: значения секретных полей, Bearer-токены, JWT, длинные ключи и токен в пути Celicom. */
export function maskString(s: string): string {
  return s
    .replace(/(Bearer\s+)[^\s"']+/gi, "$1***")
    .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/g, "***jwt***")
    .replace(/(\/api\/)[^/?\s]{16,}(\/)/g, "$1***$2")
    .replace(/([?&](?:token|key|apikey|api_key|password)=)[^&\s]+/gi, "$1***")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "***");
}
export function mask(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return maskString(v);
  if (!v || typeof v !== "object" || depth > 5) return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => mask(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = SECRET_KEY.test(k) && x ? "***" : mask(x, depth + 1);
  return out;
}

function cleanup() {
  const day = mskDay();
  if (lastCleanup === day) return;
  lastCleanup = day;
  const border = mskDay(Date.now() - KEEP_DAYS * 864e5);
  try {
    for (const f of readdirSync(logDir())) {
      const m = /^app-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
      if (m && m[1]! < border) rmSync(join(logDir(), f), { force: true });
    }
  } catch { /* нет каталога */ }
}

export function log(level: Level, event: string, fields: Record<string, unknown> = {}) {
  const entry = { ts: new Date().toISOString(), level, event, ...(mask(fields) as Record<string, unknown>) };
  if (!enabled()) return entry;
  try {
    mkdirSync(logDir(), { recursive: true });
    cleanup();
    appendFileSync(join(logDir(), `app-${mskDay()}.log`), JSON.stringify(entry) + "\n");
  } catch { /* журнал не должен ронять приложение */ }
  if (level === "error") console.error(`[${entry.ts}] ${event}`, JSON.stringify(entry).slice(0, 500));
  return entry;
}
export const logInfo = (e: string, f?: Record<string, unknown>) => log("info", e, f);
export const logWarn = (e: string, f?: Record<string, unknown>) => log("warn", e, f);
export const logError = (e: string, f?: Record<string, unknown>) => log("error", e, f);
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Внешний HTTP-запрос: метод, адрес (без секретов), статус, длительность. 429 — warn, 5xx/сеть — error. */
export function logHttp(service: string, method: string, url: string, status: number | null, startedAt: number, extra: Record<string, unknown> = {}) {
  const ms = Date.now() - startedAt;
  const u = url.replace(/^https?:\/\/[^/]+/, (h) => h); // хост оставляем
  const level: Level = status === null || status >= 500 ? "error" : status === 429 || status >= 400 ? "warn" : "info";
  return log(level, "http", { service, method, url: u.split("?")[0], status, ms, ...(status === 429 ? { rateLimited: true } : {}), ...extra });
}

/** Читает записи журнала за последние days дней (новые первыми). */
export function readLog(opts: { days?: number; level?: string; event?: string; q?: string; limit?: number } = {}): LogEntry[] {
  const days = Math.min(Math.max(opts.days ?? 3, 1), KEEP_DAYS);
  const out: LogEntry[] = [];
  const limit = Math.min(opts.limit ?? 300, 2000);
  for (let i = 0; i < days && out.length < limit; i++) {
    const f = join(logDir(), `app-${mskDay(Date.now() - i * 864e5)}.log`);
    if (!existsSync(f)) continue;
    const lines = readFileSync(f, "utf8").split("\n").filter(Boolean).reverse();
    for (const line of lines) {
      let e: LogEntry; try { e = JSON.parse(line); } catch { continue; }
      if (opts.level && opts.level !== "all") { const order = { info: 0, warn: 1, error: 2 }; if (order[e.level] < order[opts.level as Level]) continue; }
      if (opts.event && e.event !== opts.event) continue;
      if (opts.q && !line.toLowerCase().includes(opts.q.toLowerCase())) continue;
      out.push(e); if (out.length >= limit) break;
    }
  }
  return out;
}

// ---- История запусков фоновых заданий (таблица job_runs) ----
type Tx = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;
let jobDb: Tx | null = null;
export function initJobStore(tx: Tx | null) { jobDb = tx; }
async function jobQuery(sql: string, params: unknown[]) {
  if (!jobDb) return;
  try { await jobDb((q) => q.query(sql, params)); } catch (e) { log("warn", "job_store_failed", { error: errText(e) }); }
}
export async function jobStarted(job: string, trigger = "schedule") {
  const id = randomUUID();
  await jobQuery("INSERT INTO job_runs (id, job, trigger_kind, status, started_at) VALUES ($1, $2, $3, 'running', $4)", [id, job, trigger, Date.now()]);
  log("info", "job_start", { job, runId: id, trigger });
  return { id, at: Date.now() };
}
export async function jobFinished(run: { id: string; at: number }, job: string, ok: boolean, result: string) {
  const ms = Date.now() - run.at;
  await jobQuery("UPDATE job_runs SET status = $1, finished_at = $2, duration_ms = $3, result = $4 WHERE id = $5", [ok ? "ok" : "error", Date.now(), ms, mask(result.slice(0, 2000)), run.id]);
  log(ok ? "info" : "error", ok ? "job_ok" : "job_error", { job, runId: run.id, ms, [ok ? "result" : "error"]: result.slice(0, 500) });
}
/** Обёртка: пишет начало и итог задания в журнал и job_runs. */
export async function trackJob<T>(job: string, fn: () => Promise<T>, trigger = "schedule", describe: (v: T) => string = (v) => (typeof v === "string" ? v : JSON.stringify(v ?? "")).slice(0, 500)): Promise<T> {
  const run = await jobStarted(job, trigger);
  try { const v = await fn(); await jobFinished(run, job, true, describe(v)); return v; }
  catch (e) { await jobFinished(run, job, false, errText(e)); throw e; }
}
export async function jobRuns(q: Queryable, opts: { job?: string; status?: string; limit?: number } = {}) {
  const where: string[] = []; const params: unknown[] = [];
  if (opts.job) { params.push(opts.job); where.push(`job = $${params.length}`); }
  if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`); }
  const lim = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  const r = await q.query<{ id: string; job: string; trigger_kind: string; status: string; started_at: string; finished_at: string | null; duration_ms: string | null; result: string | null }>(
    `SELECT id, job, trigger_kind, status, started_at, finished_at, duration_ms, result FROM job_runs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY started_at DESC LIMIT ${lim}`, params);
  return r.rows.map((x) => ({ id: x.id, job: x.job, trigger: x.trigger_kind, status: x.status, startedAt: new Date(Number(x.started_at)).toISOString(), finishedAt: x.finished_at ? new Date(Number(x.finished_at)).toISOString() : null, durationMs: x.duration_ms === null ? null : Number(x.duration_ms), result: x.result ?? "" }));
}
/** Последний запуск по каждому заданию. */
export async function lastJobRuns(q: Queryable) {
  const r = await q.query<{ job: string }>("SELECT DISTINCT job FROM job_runs", []);
  const out: Record<string, Awaited<ReturnType<typeof jobRuns>>[number]> = {};
  for (const { job } of r.rows) { const [x] = await jobRuns(q, { job, limit: 1 }); if (x) out[job] = x; }
  return out;
}
