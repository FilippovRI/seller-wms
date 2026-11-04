import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { rotate, verifyBackup, writeBackup } from "./backup";

describe("резервные копии", () => {
  it("снимок БД и JSON пишутся и проходят проверку; порча обнаруживается", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "bk-"));
    const json = join(tmp, "data"); mkdirSync(json); writeFileSync(join(json, "a.json"), JSON.stringify({ rows: [1, 2] }));
    const pg = new PGlite(); await pg.exec("CREATE TABLE documents (id int); INSERT INTO documents VALUES (1),(2),(3);");
    const dest = join(tmp, "out", "2026-11-04-03-00-00");
    await writeBackup(dest, { dump: async () => (await pg.dumpDataDir("gzip")) as Blob, dataDir: join(tmp, "nodb"), jsonDir: json });
    await pg.close();
    const v = await verifyBackup(dest);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.summary).toContain("документов 3");
    writeFileSync(join(dest, "data", "a.json"), "{битый");
    const bad = await verifyBackup(dest, { openDb: false });
    expect(bad.ok).toBe(false);
    expect(bad.problems.join(" ")).toMatch(/JSON не читается|размер/);
  }, 60_000);

  it("ротация оставляет N последних и не трогает чужие каталоги", () => {
    const dir = mkdtempSync(join(tmpdir(), "rot-"));
    for (let d = 1; d <= 16; d++) mkdirSync(join(dir, `2026-10-${String(d).padStart(2, "0")}-03-00-00`));
    mkdirSync(join(dir, "data-local-20261103-before-x"));
    const gone = rotate(dir, 14);
    expect(gone).toEqual(["2026-10-01-03-00-00", "2026-10-02-03-00-00"]);
    expect(readdirSync(dir)).toContain("data-local-20261103-before-x");
    expect(readdirSync(dir).length).toBe(15);
  });
});
