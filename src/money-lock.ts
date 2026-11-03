import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hashPassword, verifyPassword, type SessionUser } from "./auth.js";
import { HttpError } from "./http.js";

// \u041e\u0442\u0434\u0435\u043b\u044c\u043d\u044b\u0439 \u043f\u0430\u0440\u043e\u043b\u044c \u043d\u0430 \u0440\u0430\u0437\u0434\u0435\u043b \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb. \u0425\u0435\u0448 (scrypt, \u0441\u043e\u043b\u044c) \u0445\u0440\u0430\u043d\u0438\u0442\u0441\u044f \u0432 data/money-lock.json.
// \u0420\u0430\u0437\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u043a\u0430 \u043f\u0440\u0438\u0432\u044f\u0437\u0430\u043d\u0430 \u043a \u0441\u0435\u0441\u0441\u0438\u0438 \u0432\u0445\u043e\u0434\u0430 (cookie wms_session) \u0438 \u0436\u0438\u0432\u0451\u0442 \u0432 \u043f\u0430\u043c\u044f\u0442\u0438 \u0441\u0435\u0440\u0432\u0435\u0440\u0430:
// \u0433\u0430\u0441\u043d\u0435\u0442 \u0447\u0435\u0440\u0435\u0437 IDLE_MS \u0431\u0435\u0437 \u043e\u0431\u0440\u0430\u0449\u0435\u043d\u0438\u0439 \u043a \u0434\u0435\u043d\u0435\u0436\u043d\u044b\u043c \u0434\u0430\u043d\u043d\u044b\u043c, \u043f\u043e \u043a\u043d\u043e\u043f\u043a\u0435 \u00ab\u0417\u0430\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u0430\u0442\u044c\u00bb \u0438 \u043f\u0440\u0438 \u043f\u0435\u0440\u0435\u0437\u0430\u043f\u0443\u0441\u043a\u0435.
export const IDLE_MS = 30 * 60 * 1000;
const MAX_FAILS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const file = () => process.env.MONEY_LOCK_FILE || join(process.cwd(), "data", "money-lock.json");
const unlocked = new Map<string, number>();
const fails = new Map<string, { n: number; until: number }>();

function readHash(): string | null { try { const f = file(); return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")).hash as string) || null : null; } catch { return null; } }
function writeHash(hash: string) { const f = file(); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify({ hash, at: new Date().toISOString() })); }

export function isUnlocked(token: string | null, touch = true): boolean {
  if (!token || !readHash()) return false;
  const at = unlocked.get(token);
  if (!at || Date.now() - at > IDLE_MS) { unlocked.delete(token); return false; }
  if (touch) unlocked.set(token, Date.now());
  return true;
}

/** \u041f\u0443\u0442\u044c \u043e\u0442\u043d\u043e\u0441\u0438\u0442\u0441\u044f \u043a \u0434\u0435\u043d\u0435\u0436\u043d\u044b\u043c \u0434\u0430\u043d\u043d\u044b\u043c \u0438 \u0442\u0440\u0435\u0431\u0443\u0435\u0442 \u0440\u0430\u0437\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u043a\u0438. */
export function isMoneyPath(path: string): boolean {
  return path === "/api/money" || path.startsWith("/api/money/") || path === "/api/dashboard" || path.startsWith("/api/dashboard/");
}

export function assertMoney(token: string | null) {
  if (!readHash()) throw new HttpError(403, "\u0420\u0430\u0437\u0434\u0435\u043b \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb \u0437\u0430\u043a\u0440\u044b\u0442: \u0430\u0434\u043c\u0438\u043d\u0438\u0441\u0442\u0440\u0430\u0442\u043e\u0440 \u0434\u043e\u043b\u0436\u0435\u043d \u0437\u0430\u0434\u0430\u0442\u044c \u043f\u0430\u0440\u043e\u043b\u044c");
  if (!isUnlocked(token)) throw new HttpError(403, "\u0420\u0430\u0437\u0434\u0435\u043b \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb \u0437\u0430\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u0430\u043d: \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u043f\u0430\u0440\u043e\u043b\u044c");
}

function checkPassword(user: SessionUser, password: string): boolean {
  const key = user.id;
  const f = fails.get(key);
  if (f && f.until > Date.now()) throw new HttpError(429, "\u0421\u043b\u0438\u0448\u043a\u043e\u043c \u043c\u043d\u043e\u0433\u043e \u043d\u0435\u0432\u0435\u0440\u043d\u044b\u0445 \u043f\u043e\u043f\u044b\u0442\u043e\u043a, \u043f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u0435 \u0447\u0435\u0440\u0435\u0437 " + Math.ceil((f.until - Date.now()) / 60000) + " \u043c\u0438\u043d");
  const hash = readHash();
  if (hash && verifyPassword(password, hash)) { fails.delete(key); return true; }
  const n = (f && f.until <= Date.now() && f.until ? 0 : f?.n ?? 0) + 1;
  fails.set(key, { n: n >= MAX_FAILS ? 0 : n, until: n >= MAX_FAILS ? Date.now() + LOCKOUT_MS : 0 });
  if (n >= MAX_FAILS) throw new HttpError(429, "\u041d\u0435\u0432\u0435\u0440\u043d\u044b\u0439 \u043f\u0430\u0440\u043e\u043b\u044c. \u0412\u0445\u043e\u0434 \u0432 \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb \u0437\u0430\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u0430\u043d \u043d\u0430 5 \u043c\u0438\u043d\u0443\u0442");
  throw new HttpError(401, "\u041d\u0435\u0432\u0435\u0440\u043d\u044b\u0439 \u043f\u0430\u0440\u043e\u043b\u044c, \u043e\u0441\u0442\u0430\u043b\u043e\u0441\u044c \u043f\u043e\u043f\u044b\u0442\u043e\u043a: " + (MAX_FAILS - n));
}

export function lockStatus(user: SessionUser, token: string | null) {
  const f = fails.get(user.id);
  return { configured: !!readHash(), unlocked: isUnlocked(token, false), canSet: user.role === "admin", lockedUntil: f && f.until > Date.now() ? new Date(f.until).toISOString() : null, idleMinutes: IDLE_MS / 60000 };
}

export function setMoneyPassword(user: SessionUser, token: string | null, body: Record<string, unknown>) {
  if (user.role !== "admin") throw new HttpError(403, "\u041f\u0430\u0440\u043e\u043b\u044c \u0440\u0430\u0437\u0434\u0435\u043b\u0430 \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb \u0437\u0430\u0434\u0430\u0451\u0442 \u0442\u043e\u043b\u044c\u043a\u043e \u0430\u0434\u043c\u0438\u043d\u0438\u0441\u0442\u0440\u0430\u0442\u043e\u0440");
  const next = String(body.password ?? "");
  if (next.length < 6) throw new HttpError(400, "\u041f\u0430\u0440\u043e\u043b\u044c \u0434\u043e\u043b\u0436\u0435\u043d \u0431\u044b\u0442\u044c \u043d\u0435 \u043a\u043e\u0440\u043e\u0447\u0435 6 \u0441\u0438\u043c\u0432\u043e\u043b\u043e\u0432");
  if (readHash()) checkPassword(user, String(body.oldPassword ?? ""));
  writeHash(hashPassword(next));
  unlocked.clear();
  if (token) unlocked.set(token, Date.now());
  return { ok: true };
}

export function unlockMoney(user: SessionUser, token: string | null, body: Record<string, unknown>) {
  if (!readHash()) throw new HttpError(400, "\u041f\u0430\u0440\u043e\u043b\u044c \u0435\u0449\u0451 \u043d\u0435 \u0437\u0430\u0434\u0430\u043d");
  if (!token) throw new HttpError(400, "\u041d\u0443\u0436\u0435\u043d \u0432\u0445\u043e\u0434 \u0447\u0435\u0440\u0435\u0437 \u0431\u0440\u0430\u0443\u0437\u0435\u0440");
  checkPassword(user, String(body.password ?? ""));
  unlocked.set(token, Date.now());
  return { ok: true };
}

export function lockMoney(token: string | null) { if (token) unlocked.delete(token); return { ok: true }; }

/** \u0414\u043b\u044f \u0442\u0435\u0441\u0442\u043e\u0432. */
export function resetMoneyLock() { unlocked.clear(); fails.clear(); }
