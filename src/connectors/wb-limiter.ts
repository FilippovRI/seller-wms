import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HttpError } from "../http.js";
import { logHttp } from "../logger.js";

/**
 * Безопасные запросы к WB API.
 * Лимит WB общий на аккаунт продавца (фулфилмент со своим токеном тратит тот же лимит), поэтому:
 * - по категории строго один запрос за раз и пауза = официальный интервал x2;
 * - 429: категория на паузе X-Ratelimit-Retry/Reset + запас, "global limiter" останавливает все категории (+30 мин);
 * - 4xx (кроме 429) не повторяем; паузы хранятся в data/wb-limits.json и переживают перезапуск.
 */
export const WB_CATEGORIES = {
  marketplace: { prefix: "https://marketplace-api.wildberries.ru", intervalMs: 1200, label: "Маркетплейс" },
  analytics: { prefix: "https://seller-analytics-api.wildberries.ru", intervalMs: 40_000, label: "Аналитика" },
  statistics: { prefix: "https://statistics-api.wildberries.ru", intervalMs: 120_000, label: "Статистика" },
  supplies: { prefix: "https://supplies-api.wildberries.ru", intervalMs: 20_000, label: "Поставки" },
  content: { prefix: "https://content-api.wildberries.ru", intervalMs: 3_000, label: "Контент" },
  finance: { prefix: "https://finance-api.wildberries.ru", intervalMs: 120_000, label: "Финансы" },
  common: { prefix: "https://common-api.wildberries.ru", intervalMs: 120_000, label: "Общее" },
} as const;
export type WbCategory = keyof typeof WB_CATEGORIES;

interface CatState { nextAt: number; blockedUntil: number; lastStatus?: number; lastError?: string; remaining?: number; at?: number }
const FILE = join(process.cwd(), "data", "wb-limits.json");
const SAFETY_MS = 10_000;
const GLOBAL_EXTRA_MS = 30 * 60_000;
const chains = new Map<string, Promise<unknown>>();
let state: Record<string, CatState> = load();

function load(): Record<string, CatState> {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}; } catch { return {}; }
}
function save() {
  try { mkdirSync(join(process.cwd(), "data"), { recursive: true }); writeFileSync(FILE, JSON.stringify(state, null, 1)); } catch { /* ignore */ }
}
function st(c: string): CatState { return (state[c] ??= { nextAt: 0, blockedUntil: 0 }); }

export function wbCategoryOf(url: string): WbCategory {
  for (const [k, v] of Object.entries(WB_CATEGORIES)) if (url.startsWith(v.prefix)) return k as WbCategory;
  return "common";
}

export function wbLimitsStatus() {
  const now = Date.now();
  return [...Object.entries(WB_CATEGORIES), ["global", { label: "Глобальный", intervalMs: 0 }] as const].map(([c, d]) => {
    const s = st(c as string);
    return { category: c, label: d.label, blockedUntil: s.blockedUntil > now ? new Date(s.blockedUntil).toISOString() : null, nextAt: s.nextAt > now ? new Date(s.nextAt).toISOString() : null, lastStatus: s.lastStatus ?? null, lastError: s.lastError ?? null, remaining: s.remaining ?? null, lastAt: s.at ? new Date(s.at).toISOString() : null };
  });
}

/** Запрос к WB через очередь категории. waitSlot=false: если слот не наступил — ошибка, без ожидания. */
export function wbRequest(url: string, init: { method?: string; token: string; body?: unknown; waitSlot?: boolean }): Promise<unknown> {
  const cat = wbCategoryOf(url);
  const run = (chains.get(cat) ?? Promise.resolve()).catch(() => {}).then(() => doRequest(cat, url, init));
  chains.set(cat, run);
  return run;
}

async function doRequest(cat: WbCategory, url: string, init: { method?: string; token: string; body?: unknown; waitSlot?: boolean }) {
  const s = st(cat), g = st("global");
  const now = Date.now();
  const blocked = Math.max(s.blockedUntil, g.blockedUntil);
  if (blocked > now) throw new HttpError(429, "WB: пауза после лимита до " + new Date(blocked).toLocaleString("ru-RU"));
  if (s.nextAt > now) {
    const wait = s.nextAt - now;
    if (init.waitSlot === false || wait > 60_000) throw new HttpError(429, "WB " + WB_CATEGORIES[cat].label + ": следующий запрос после " + new Date(s.nextAt).toLocaleTimeString("ru-RU"));
    await new Promise((r) => setTimeout(r, wait));
  }
  s.nextAt = Date.now() + WB_CATEGORIES[cat].intervalMs;
  save();
  let res: Response | undefined;
  // Повтор только если соединение не установилось (запрос до WB не дошёл и лимит не тратит).
  const t0 = Date.now(); const method = init.method ?? "POST";
  for (let attempt = 0; attempt < 3 && !res; attempt++) {
  try {
    res = await fetch(url, {
      method: init.method ?? "POST",
      headers: { "Content-Type": "application/json", Authorization: init.token },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (e) {
    const c0 = (e as Error & { cause?: { code?: string } }).cause;
    if (c0?.code === "UND_ERR_CONNECT_TIMEOUT" && attempt < 2) { await new Promise((r) => setTimeout(r, 5000)); continue; }
    const c = (e as Error & { cause?: { code?: string; message?: string } }).cause; s.lastError = "Сеть: " + (e as Error).message + (c ? " (" + (c.code ?? "") + " " + (c.message ?? "") + ")" : ""); s.at = Date.now(); save();
    logHttp("wb", method, url, null, t0, { category: cat, error: s.lastError });
    throw new HttpError(502, s.lastError);
  }
  }
  if (!res) throw new HttpError(502, "WB: нет соединения");
  const text = await res.text();
  logHttp("wb", method, url, res.status, t0, { category: cat, ...(res.headers.has("X-Ratelimit-Remaining") ? { remaining: Number(res.headers.get("X-Ratelimit-Remaining")) } : {}), ...(res.ok ? {} : { body: text.slice(0, 200) }) });
  s.lastStatus = res.status; s.at = Date.now();
  const rem = Number(res.headers.get("X-Ratelimit-Remaining"));
  if (Number.isFinite(rem) && res.headers.has("X-Ratelimit-Remaining")) s.remaining = rem;
  if (res.status === 429) {
    const retry = Number(res.headers.get("X-Ratelimit-Retry") ?? 0);
    const reset = Number(res.headers.get("X-Ratelimit-Reset") ?? 0);
    const isGlobal = /global/i.test(text);
    const until = Date.now() + Math.max(retry, reset, 60) * 1000 + SAFETY_MS + (isGlobal ? GLOBAL_EXTRA_MS : 0);
    s.blockedUntil = until; s.lastError = text.slice(0, 300);
    if (isGlobal) { g.blockedUntil = until; g.lastStatus = 429; g.lastError = s.lastError; g.at = s.at; }
    save();
    throw Object.assign(new HttpError(429, (isGlobal ? "WB global limiter" : "WB лимит") + ": пауза до " + new Date(until).toLocaleString("ru-RU")), { fromWb: true });
  }
  s.lastError = res.ok ? undefined : text.slice(0, 300);
  save();
  if (!res.ok) throw new HttpError(502, "WB " + res.status + ": " + text.slice(0, 200));
  return text ? JSON.parse(text) : {};
}
