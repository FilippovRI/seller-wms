import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.js";
import { errText, jobFinished, jobStarted, logError, logWarn } from "./logger.js";
import { enableSystemAlertsOnce, notifySystem } from "./notify.js";

// Мониторинг: сбои фоновых заданий, давность успешной загрузки WB и резервной копии, доступность БД.
// Проверка раз в 10 минут; одинаковые предупреждения не чаще раза в COOLDOWN.
export const STALE_WB_H = 26;
export const STALE_BACKUP_H = 26;
const COOLDOWN_MS = 6 * 3600_000;

export interface FailedRun { id: string; job: string; trigger: string; result: string; at: number }
export interface MonitorInput { now: number; startedAt: number; dbOk: boolean; lastOk: Record<string, number | undefined>; failed: FailedRun[] }
export interface Alert { key: string; text: string }

const fmt = (ms: number) => { const d = new Date(ms + 3 * 3600_000); const p = (n: number) => String(n).padStart(2, "0"); return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} МСК`; };
const JOB_TITLES: Record<string, string> = { daily: "Ежедневная загрузка WB", fbs: "FBS (сборочные задания)", backup: "Резервная копия", backup_verify: "Проверка резервной копии", rr: "Отчёт реализации WB", celicom_stocks: "Остатки Селиком" };

/** Чистая логика: какие предупреждения поднять. Плановые попытки daily не дублируем — о них пишет механизм повторов. */
export function evaluate(x: MonitorInput): Alert[] {
  const out: Alert[] = [];
  if (!x.dbOk) out.push({ key: "db", text: "База данных недоступна (health)." });
  const stale = (job: string, h: number, what: string) => {
    const last = x.lastOk[job];
    const ref = last ?? x.startedAt;
    if (x.now - ref > h * 3600_000) out.push({ key: `stale:${job}`, text: last ? `${what}: последний успех ${fmt(last)} — больше ${h} ч назад.` : `${what}: нет ни одного успешного запуска за ${h} ч работы.` });
  };
  stale("daily", STALE_WB_H, "Нет успешной загрузки данных WB");
  stale("backup", STALE_BACKUP_H, "Нет свежей резервной копии");
  const byJob = new Map<string, FailedRun>();
  for (const f of x.failed) {
    if (f.job === "daily" && (f.trigger === "schedule" || f.trigger.startsWith("retry-"))) continue;
    if (!byJob.has(f.job) || byJob.get(f.job)!.at < f.at) byJob.set(f.job, f);
  }
  for (const f of byJob.values()) out.push({ key: `fail:${f.job}`, text: `Сбой задания «${JOB_TITLES[f.job] ?? f.job}» (${fmt(f.at)}): ${f.result.slice(0, 300)}` });
  return out;
}

/** Отсекает повторы одного ключа в пределах cooldown; sent — ключ → время последней отправки. */
export function throttle(alerts: Alert[], sent: Record<string, number>, now: number, cooldown = COOLDOWN_MS) {
  return alerts.filter((a) => !(sent[a.key] && now - sent[a.key]! < cooldown));
}

const stateFile = () => join(process.cwd(), "data", "monitor-state.json");
interface State { checkedAt?: number; sent: Record<string, number>; systemAlertDefaulted?: boolean }
function readState(): State { try { return existsSync(stateFile()) ? JSON.parse(readFileSync(stateFile(), "utf8")) : { sent: {} }; } catch { return { sent: {} }; } }
function saveState(s: State) { try { mkdirSync(join(process.cwd(), "data"), { recursive: true }); writeFileSync(stateFile(), JSON.stringify(s)); } catch { /* не критично */ } }

let lastAlerts: Array<Alert & { at: string }> = [];
export const monitorState = () => ({ alerts: lastAlerts });

export async function collect(db: Db, now: number, since: number, startedAt: number): Promise<MonitorInput> {
  let dbOk = true;
  try { await db.query("SELECT 1"); } catch { dbOk = false; }
  const lastOk: Record<string, number | undefined> = {};
  const failed: FailedRun[] = [];
  if (dbOk) {
    const r = await db.query<{ job: string; t: string | number | null }>("SELECT job, MAX(finished_at) AS t FROM job_runs WHERE status = 'ok' GROUP BY job", []);
    for (const x of r.rows) if (x.t !== null) lastOk[x.job] = Number(x.t);
    const f = await db.query<{ id: string; job: string; trigger_kind: string; result: string | null; started_at: string | number }>(
      "SELECT id, job, trigger_kind, result, started_at FROM job_runs WHERE status = 'error' AND started_at > $1 AND job <> 'monitor' ORDER BY started_at", [since]);
    for (const x of f.rows) failed.push({ id: x.id, job: x.job, trigger: x.trigger_kind, result: x.result ?? "", at: Number(x.started_at) });
  }
  return { now, startedAt, dbOk, lastOk, failed };
}

/** Одна проверка: собрать, оценить, разослать новые предупреждения, записать в журнал и job_runs (только если есть что сказать). */
export async function runMonitor(db: Db, orgId: string, startedAt: number, now = Date.now()) {
  const st = readState();
  if (!st.systemAlertDefaulted) { await enableSystemAlertsOnce(db).catch(() => {}); st.systemAlertDefaulted = true; }
  const since = st.checkedAt ?? now - 15 * 60_000;
  const input = await collect(db, now, since, startedAt);
  const fresh = throttle(evaluate(input), st.sent, now);
  st.checkedAt = now;
  if (fresh.length) {
    const text = fresh.map((a) => a.text).join("\n");
    let delivery = "";
    try { const d = await notifySystem(db, orgId, text); delivery = d.disabled ? "уведомления о сбоях выключены" : d.configured ? `отправлено ${d.sent}, ошибок ${d.failed}` : "каналы уведомлений не настроены"; }
    catch (e) { delivery = "не отправлено: " + errText(e); }
    for (const a of fresh) { st.sent[a.key] = now; logError("alert", { key: a.key, text: a.text, delivery }); }
    lastAlerts = [...fresh.map((a) => ({ ...a, at: new Date(now).toISOString() })), ...lastAlerts].slice(0, 50);
    if (input.dbOk) { const run = await jobStarted("monitor", "schedule"); await jobFinished(run, "monitor", false, `${text} [${delivery}]`); }
  }
  saveState(st);
  return { alerts: fresh, input };
}

/** Отдельное сообщение о финальном сбое ежедневной загрузки после всех повторов. */
export async function alertDailyFailed(db: Db, orgId: string, error: string, attempts: number) {
  const text = `Ежедневная загрузка WB не прошла после ${attempts} попыток: ${error.slice(0, 300)}`;
  let delivery = "";
  try { const d = await notifySystem(db, orgId, text); delivery = d.configured ? `отправлено ${d.sent}` : "каналы не настроены"; } catch (e) { delivery = errText(e); }
  logError("alert", { key: "fail:daily", text, delivery });
  lastAlerts = [{ key: "fail:daily", text, at: new Date().toISOString() }, ...lastAlerts].slice(0, 50);
}

export function scheduleMonitor(db: Db, orgId: string, startedAt: number, everyMs = 10 * 60_000) {
  const tick = () => { runMonitor(db, orgId, startedAt).catch((e) => logWarn("monitor_failed", { error: errText(e) })); };
  const t = setInterval(tick, everyMs); t.unref?.();
  const first = setTimeout(tick, 2 * 60_000); first.unref?.();
  return () => { clearInterval(t); clearTimeout(first); };
}
