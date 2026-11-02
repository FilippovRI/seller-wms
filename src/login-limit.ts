// Login brute-force guard: 5 failures for the same IP+login, or 20 from one IP -> 5 min lockout.
const MAX = 5, MAX_IP = 20, LOCK_MS = 5 * 60_000;
type Entry = { n: number; until: number };
const byKey = new Map<string, Entry>();
const byIp = new Map<string, Entry>();
function blocked(m: Map<string, Entry>, k: string, now: number) { const e = m.get(k); return e && e.until > now ? e.until : 0; }
export function loginBlockedUntil(ip: string, login: string, now = Date.now()): number {
  return Math.max(blocked(byKey, ip + "|" + login.toLowerCase(), now), blocked(byIp, ip, now));
}
function bump(m: Map<string, Entry>, k: string, max: number, now: number) {
  const e = m.get(k); const n = (e && e.until && e.until <= now ? 0 : e?.n ?? 0) + 1;
  m.set(k, n >= max ? { n: 0, until: now + LOCK_MS } : { n, until: 0 });
}
export function loginFailed(ip: string, login: string, now = Date.now()) { bump(byKey, ip + "|" + login.toLowerCase(), MAX, now); bump(byIp, ip, MAX_IP, now); }
export function loginOk(ip: string, login: string) { byKey.delete(ip + "|" + login.toLowerCase()); }
export function resetLoginLimits() { byKey.clear(); byIp.clear(); }
