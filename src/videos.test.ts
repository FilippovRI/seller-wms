import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openPglite, type Db } from "./db.js";
import { buildApp } from "./app.js";
import { deny, type Role, type SessionUser } from "./auth.js";
import { catalog, parseRange } from "./videos.js";
import { writeBackup } from "./backup.js";

const tmp = mkdtempSync(join(tmpdir(), "swms-vid-"));
process.env.VIDEO_DIR = join(tmp, "videos");
process.env.LOG_DIR = join(tmp, "logs");
mkdirSync(process.env.VIDEO_DIR, { recursive: true });
const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
writeFileSync(join(process.env.VIDEO_DIR, "01-accounting.mp4"), bytes);

let db: Db; let app: FastifyInstance;
const cookies: Record<string, string> = {};
const login = async (l: string, p: string) => {
  const r = await app.inject({ method: "POST", url: "/api/login", payload: { login: l, password: p } });
  return String([r.headers["set-cookie"]].flat()[0]).split(";")[0]!;
};
beforeAll(async () => {
  db = await openPglite(); app = await buildApp(db);
  cookies.admin = await login("admin", "admin");
  for (const role of ["manager", "warehouse"]) {
    const r = await app.inject({ method: "POST", url: "/api/users", headers: { cookie: cookies.admin }, payload: { login: `v-${role}`, password: "pw-12345678", role } });
    expect(r.statusCode).toBe(200);
    cookies[role] = await login(`v-${role}`, "pw-12345678");
  }
});
afterAll(async () => { await app?.close(); await db?.close(); });

const get = (who: string, url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers: { ...(who ? { cookie: cookies[who]! } : {}), ...headers } });

describe("видеоинструкции", () => {
  it("каталог: 11 глав по порядку", () => {
    expect(catalog).toHaveLength(11);
    expect(catalog[0]!.file).toBe("01-accounting.mp4"); expect(catalog[10]!.file).toBe("11-admin.mp4");
    expect(catalog.some((v) => /tokens|tracker/.test(v.file))).toBe(false);
  });
  it("администратор: список и Range → 206 video/mp4", async () => {
    const l = await get("admin", "/api/admin/videos");
    expect(l.statusCode).toBe(200);
    const v = l.json().videos; expect(v).toHaveLength(11); expect(v[0]).toMatchObject({ available: true, size: 1000 }); expect(v[1].available).toBe(false);
    const r = await get("admin", "/api/admin/videos/01-accounting.mp4", { range: "bytes=10-19" });
    expect(r.statusCode).toBe(206);
    expect(r.headers["content-type"]).toBe("video/mp4");
    expect(r.headers["content-range"]).toBe("bytes 10-19/1000");
    expect(r.rawPayload.equals(bytes.subarray(10, 20))).toBe(true);
    const full = await get("admin", "/api/admin/videos/01-accounting.mp4");
    expect(full.statusCode).toBe(200); expect(full.headers["accept-ranges"]).toBe("bytes"); expect(full.rawPayload.length).toBe(1000);
    expect((await get("admin", "/api/admin/videos/01-accounting.mp4", { range: "bytes=5000-" })).statusCode).toBe(416);
    expect((await get("admin", "/api/admin/videos/..%2F..%2Fsecret.mp4")).statusCode).toBe(404);
    expect((await get("admin", "/api/admin/videos/02-purchase-order.mp4")).statusCode).toBe(404);
  });
  it("менеджер и кладовщик получают 403, без входа — 401", async () => {
    for (const who of ["manager", "warehouse"]) {
      expect((await get(who, "/api/admin/videos")).statusCode).toBe(403);
      expect((await get(who, "/api/admin/videos/01-accounting.mp4", { range: "bytes=0-1" })).statusCode).toBe(403);
    }
    expect((await get("", "/api/admin/videos/01-accounting.mp4")).statusCode).toBe(401);
    for (const role of ["manager", "warehouse", "fulfillment"] as Role[]) {
      const u = { id: "u", organizationId: "o", login: role, role, warehouseId: null, guideCompleted: true, menus: null } as unknown as SessionUser;
      expect(deny(u, "GET", "/api/admin/videos/01-accounting.mp4")).not.toBeNull();
    }
  });
  it("parseRange", () => {
    expect(parseRange("bytes=0-", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange("bytes=5-100", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange("bytes=10-", 10)).toBe("bad");
  });
  it("видео не попадают в резервную копию", async () => {
    const jsonDir = join(tmp, "data"); mkdirSync(join(jsonDir, "videos"), { recursive: true });
    writeFileSync(join(jsonDir, "a.json"), "{}"); writeFileSync(join(jsonDir, "videos", "01-accounting.mp4"), bytes);
    const dbDir = join(tmp, "db"); mkdirSync(dbDir); writeFileSync(join(dbDir, "x"), "1");
    const dest = join(tmp, "bk");
    await writeBackup(dest, { dump: null, dataDir: dbDir, jsonDir });
    expect(existsSync(join(dest, "data", "a.json"))).toBe(true);
    expect(existsSync(join(dest, "data", "videos"))).toBe(false);
  });
});
