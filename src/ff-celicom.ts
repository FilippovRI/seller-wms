import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { errText, logHttp } from "./logger.js";
import { join } from "node:path";
import { HttpError } from "./http.js";

// WMS Celicom: https://{client}/api/{token}/... ; items/get max 30 per page.
const DIR = join(process.cwd(), "data");
const CFG = join(DIR, "ff-config.json");
const SNAP = join(DIR, "ff-stocks.json");
export interface FfRow { id: number; article: string; name: string; barcodes: string[]; fbo: number; fbs: number; count: number; cmarkTotal: number; cmarkFree: number }
type Cfg = { url: string; token: string };

function readJson<T>(f: string): T | null { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; } catch { return null; } }
export function ffConfig() {
  const c = readJson<Cfg>(CFG);
  return { url: c?.url ?? "", tokenMask: c?.token ? "\u2022\u2022\u2022\u2022" + c.token.slice(-4) : "" };
}
export function setFfConfig(input: { url?: string; token?: string }) {
  const old = readJson<Cfg>(CFG) ?? { url: "", token: "" };
  let url = (input.url ?? old.url).trim().replace(/\/+$/, "").replace(/^http:/, "https:");
  if (url && !/^https:\/\//.test(url)) url = "https://" + url;
  const next = { url, token: (input.token || old.token).trim() };
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CFG, JSON.stringify(next));
  return ffConfig();
}
export function ffSnapshot() { return readJson<{ at: string; rows: FfRow[] }>(SNAP); }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = false;
export async function syncFfStocks() {
  const c = readJson<Cfg>(CFG);
  if (!c?.url || !c.token) throw new HttpError(400, "\u041d\u0435 \u0437\u0430\u0434\u0430\u043d\u044b \u0430\u0434\u0440\u0435\u0441 \u0438 \u0442\u043e\u043a\u0435\u043d \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430");
  if (running) throw new HttpError(409, "sync already running");
  running = true;
  try {
    const rows: FfRow[] = [];
    for (let page = 1; page <= 500; page++) {
      const t0 = Date.now(); const url = c.url + "/api/" + c.token + "/items/get/?limit=30&page=" + page;
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) }).catch((e) => { logHttp("celicom", "GET", url, null, t0, { error: errText(e) }); throw e; });
      logHttp("celicom", "GET", url, res.status, t0, { page });
      if (!res.ok) throw new HttpError(502, "Celicom HTTP " + res.status);
      const list = (await res.json()) as Record<string, unknown>[];
      if (!Array.isArray(list) || !list.length) break;
      for (const x of list) {
        if (Number(x.CardKind) === 3) continue; // virtual kit: stock derived from parts
        rows.push({ id: Number(x.Id), article: String(x.Article ?? ""), name: String(x.Name ?? ""), barcodes: ((x.Barcodes as unknown[]) ?? []).map(String),
          fbo: Number(x.Fbo) || 0, fbs: Number(x.Fbs) || 0, count: Number(x.Count) || 0, cmarkTotal: Number(x.CMarkTotal) || 0, cmarkFree: Number(x.CMarkFree) || 0 });
      }
      if (list.length < 30) break;
      await sleep(700); // gentle pacing
    }
    mkdirSync(DIR, { recursive: true });
    writeFileSync(SNAP, JSON.stringify({ at: new Date().toISOString(), rows }));
    return { rows: rows.length, total: rows.reduce((s, r) => s + r.count, 0) };
  } finally { running = false; }
}
