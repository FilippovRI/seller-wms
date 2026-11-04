import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { logInfo, trackJob } from "./logger.js";

// Резервная копия: снимок БД (PGlite dumpDataDir -> db.tar.gz, согласованный) или копия каталога DATA_DIR,
// плюс data/*.json, в BACKUP_DIR/<дата-время МСК>. Хранится BACKUP_KEEP (14) последних. После копии — проверка.
const root = () => resolve(process.env.BACKUP_DIR ?? join(process.cwd(), "backups"));
const keep = () => Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
const STAMP = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/;
let last = { at: "", name: "", error: "", verify: "" };

export type Dumper = () => Promise<Blob>;
let dumper: Dumper | null = null;
/** Источник согласованного снимка БД (для PGlite — client.dumpDataDir). */
export function setBackupDumper(d: Dumper | null) { dumper = d; }

export function stampOf(ms = Date.now()) { return new Date(ms + 3 * 3600_000).toISOString().slice(0, 19).replace(/[:T]/g, "-"); }

/** Оставляет keep последних каталогов-копий (по имени-дате); чужие каталоги не трогает. */
export function rotate(dir: string, n: number) {
  const all = readdirSync(dir).filter((x) => STAMP.test(x) && statSync(join(dir, x)).isDirectory()).sort();
  const gone = all.slice(0, Math.max(0, all.length - n));
  for (const x of gone) rmSync(join(dir, x), { recursive: true, force: true });
  return gone;
}

function walk(dir: string, out: Record<string, number> = {}, base = dir) {
  for (const n of readdirSync(dir)) {
    const f = join(dir, n); const s = statSync(f);
    if (s.isDirectory()) walk(f, out, base); else out[f.slice(base.length + 1).replace(/\\/g, "/")] = s.size;
  }
  return out;
}

/** Создаёт копию в каталоге dest. Возвращает манифест (файлы и размеры). */
export async function writeBackup(dest: string, opts: { dump?: Dumper | null; dataDir?: string; jsonDir?: string } = {}) {
  mkdirSync(dest, { recursive: true });
  const dataDir = opts.dataDir ?? resolve(process.env.DATA_DIR ?? "./data");
  const json = opts.jsonDir ?? resolve("data");
  const dump = opts.dump === undefined ? dumper : opts.dump;
  if (dump) {
    const blob = await dump();
    writeFileSync(join(dest, "db.tar.gz"), Buffer.from(await blob.arrayBuffer()));
  } else if (existsSync(dataDir)) cpSync(dataDir, join(dest, "db"), { recursive: true, filter: (s) => !s.endsWith(".lock") && !s.endsWith("postmaster.pid") });
  if (json !== dataDir && existsSync(json)) cpSync(json, join(dest, "data"), { recursive: true, filter: (s) => (statSync(s).isDirectory() ? !/[\\/]videos$/.test(s) : s.endsWith(".json")) });
  const files = walk(dest);
  writeFileSync(join(dest, "manifest.json"), JSON.stringify({ createdAt: new Date().toISOString(), files }, null, 1));
  return files;
}

/**
 * Проверка копии: манифест совпадает с файлами, все JSON читаются,
 * снимок БД распаковывается и открывается в PGlite (в памяти), из него читаются таблицы.
 */
export async function verifyBackup(dir: string, opts: { openDb?: boolean } = {}) {
  const problems: string[] = [];
  const mf = join(dir, "manifest.json");
  if (!existsSync(mf)) return { ok: false, problems: ["нет manifest.json"], summary: "" };
  const manifest = JSON.parse(readFileSync(mf, "utf8")) as { files: Record<string, number> };
  let json = 0;
  for (const [name, size] of Object.entries(manifest.files)) {
    const f = join(dir, name);
    if (!existsSync(f)) { problems.push(`нет файла ${name}`); continue; }
    if (statSync(f).size !== size) problems.push(`размер не совпадает: ${name}`);
    if (name.startsWith("data/") && name.endsWith(".json")) { try { JSON.parse(readFileSync(f, "utf8")); json++; } catch { problems.push(`JSON не читается: ${name}`); } }
  }
  let dbInfo = "";
  const tar = join(dir, "db.tar.gz");
  if (existsSync(tar)) {
    const buf = readFileSync(tar);
    try { gunzipSync(buf); } catch { problems.push("db.tar.gz повреждён (gzip)"); }
    if (opts.openDb !== false && !problems.length) {
      let pg: PGlite | null = null;
      try {
        pg = await PGlite.create({ loadDataDir: new Blob([buf]) });
        const t = await pg.query<{ n: number }>("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'");
        const d = await pg.query<{ n: number }>("SELECT count(*)::int AS n FROM documents").catch(() => ({ rows: [{ n: -1 }] }));
        dbInfo = `БД открыта: таблиц ${t.rows[0]?.n}, документов ${d.rows[0]?.n}`;
        if (!t.rows[0]?.n) problems.push("в снимке БД нет таблиц");
      } catch (e) { problems.push("снимок БД не открывается: " + (e as Error).message); }
      finally { await pg?.close().catch(() => {}); }
    }
  } else if (existsSync(join(dir, "db"))) {
    if (!existsSync(join(dir, "db", "PG_VERSION"))) problems.push("в копии каталога БД нет PG_VERSION");
    else dbInfo = "каталог БД скопирован";
  }
  const summary = `файлов ${Object.keys(manifest.files).length}, JSON ${json}${dbInfo ? ", " + dbInfo : ""}`;
  return { ok: problems.length === 0, problems, summary };
}

export async function runBackup() {
  const stamp = stampOf();
  const dir = root();
  const dest = join(dir, stamp);
  try {
    mkdirSync(dir, { recursive: true });
    const files = await writeBackup(dest);
    const v = await verifyBackup(dest);
    if (!v.ok) throw new Error("проверка копии не пройдена: " + v.problems.slice(0, 5).join("; "));
    const removed = rotate(dir, keep());
    const mb = Object.values(files).reduce((a, b) => a + b, 0) / 1048576;
    last = { at: new Date().toISOString(), name: stamp, error: "", verify: v.summary };
    logInfo("backup_done", { dir: dest, mb: Math.round(mb), removed: removed.length, verify: v.summary });
  } catch (e) { last = { at: new Date().toISOString(), name: stamp, error: (e as Error).message, verify: "" }; }
  return backupState();
}

export function backupState() {
  const dir = root();
  const list = existsSync(dir) ? readdirSync(dir).filter((n) => STAMP.test(n) && statSync(join(dir, n)).isDirectory()).sort().reverse() : [];
  return { dir, keep: keep(), last, list };
}

const backupJob = () => trackJob("backup", async () => { const r = await runBackup(); if (r.last.error) throw new Error(r.last.error); return `${r.last.name}: ${r.last.verify}`; });
export { backupJob };

/** Ежедневно в BACKUP_HOUR (03:00) МСК. */
export function scheduleBackup(hour = Number(process.env.BACKUP_HOUR ?? 3)) {
  const next = () => { const now = Date.now(); const msk = new Date(now + 3 * 3600_000); const t = Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate(), hour) - 3 * 3600_000; return (t > now ? t : t + 86400_000) - now; };
  let timer: NodeJS.Timeout;
  const tick = () => { void backupJob().catch(() => {}); timer = setTimeout(tick, next()); timer.unref?.(); };
  timer = setTimeout(tick, next()); timer.unref?.();
  return () => clearTimeout(timer);
}
