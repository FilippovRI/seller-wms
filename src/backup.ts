import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { trackJob } from "./logger.js";
import { join, resolve } from "node:path";

// Резервная копия: каталог БД (DATA_DIR) и data/*.json в backups/<дата-время>, хранится 14 последних.
const ROOT = join(process.cwd(), "backups");
const KEEP = 14;
let last = { at: "", name: "", error: "" };

export function runBackup() {
  const stamp = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const dest = join(ROOT, stamp);
  try {
    mkdirSync(dest, { recursive: true });
    const dataDir = resolve(process.env.DATA_DIR ?? "./data");
    const json = resolve("data");
    if (existsSync(dataDir)) cpSync(dataDir, join(dest, "db"), { recursive: true, filter: (s) => !s.endsWith(".lock") });
    if (json !== dataDir && existsSync(json)) cpSync(json, join(dest, "data"), { recursive: true, filter: (s) => statSync(s).isDirectory() || s.endsWith(".json") });
    const all = readdirSync(ROOT).filter((n) => statSync(join(ROOT, n)).isDirectory()).sort();
    for (const n of all.slice(0, Math.max(0, all.length - KEEP))) rmSync(join(ROOT, n), { recursive: true, force: true });
    last = { at: new Date().toISOString(), name: stamp, error: "" };
  } catch (e) { last = { at: new Date().toISOString(), name: stamp, error: (e as Error).message }; }
  return backupState();
}

export function backupState() {
  const list = existsSync(ROOT) ? readdirSync(ROOT).filter((n) => statSync(join(ROOT, n)).isDirectory()).sort().reverse() : [];
  return { last, list };
}

// Ежедневно в 03:00 МСК.
export function scheduleBackup() {
  const next = () => { const now = Date.now(); const msk = new Date(now + 3 * 3600_000); const t = Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate(), 3) - 3 * 3600_000; return (t > now ? t : t + 86400_000) - now; };
  const tick = () => { void trackJob("backup", async () => { const r = runBackup(); if (r.last.error) throw new Error(r.last.error); return r.last.name; }).catch(() => {}); setTimeout(tick, next()); };
  setTimeout(tick, next());
}
