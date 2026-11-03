import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openPglite, type Db } from "./db.js";
import { buildApp } from "./app.js";
import { ID } from "./ids.js";
import { deny, type SessionUser } from "./auth.js";
import { logHttp, logInfo, mask, maskString, readLog, trackJob, jobRuns } from "./logger.js";
import { syncFbs, loadOrders } from "./fbs-sync.js";
import { codesFromFile, gtinOf, setCzFetch, loadCz } from "./cz.js";

const tmp = mkdtempSync(join(tmpdir(), "swms-"));
process.env.LOG_DIR = join(tmp, "logs");
process.env.CZ_DIR = join(tmp, "cz");
process.env.MARKING_DIR = join(tmp, "mk");
process.env.FBS_DIR = join(tmp, "fbs");

let db: Db; let app: FastifyInstance; let cookie = ""; let BC = "";
const call = async (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => {
  const r = await app.inject({ method, url, payload: payload as never, headers: { cookie } });
  return { status: r.statusCode, body: r.json() as any, raw: r.body };
};
beforeAll(async () => {
  db = await openPglite(); app = await buildApp(db);
  const login = await app.inject({ method: "POST", url: "/api/login", payload: { login: "admin", password: "admin" } });
  cookie = String([login.headers["set-cookie"]].flat()[0]).split(";")[0]!;
  BC = (await db.tx((q) => q.query<{ barcode: string }>("SELECT barcode FROM items WHERE id = $1", [ID.item]))).rows[0]!.barcode;
});
afterAll(async () => { setCzFetch(null); await app?.close(); await db?.close(); });

describe("журнал", () => {
  it("маскирует секреты", () => {
    const m = mask({ token: "abcdef123456", password: "p", nested: { Authorization: "Bearer xyz" }, url: "https://x/api/SECRETTOKEN1234567890abcdef/stocks", ok: "видно" }) as any;
    expect(m.token).not.toContain("abcdef123456"); expect(m.password).not.toBe("p");
    expect(JSON.stringify(m)).not.toContain("xyz"); expect(m.ok).toBe("видно");
    expect(maskString("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")).not.toContain("eyJzdWIiOiIxIn0");
  });
  it("пишет JSON в logs/app-ДАТА.log и читает с фильтром", () => {
    logInfo("test_event", { password: "secret-pass" });
    logHttp("wb", "GET", "https://marketplace-api.wildberries.ru/api/v3/orders", 429, Date.now() - 5);
    const f = readdirSync(process.env.LOG_DIR!).find((x) => /^app-\d{4}-\d{2}-\d{2}\.log$/.test(x))!;
    const text = readFileSync(join(process.env.LOG_DIR!, f), "utf8");
    expect(text).toContain("test_event"); expect(text).not.toContain("secret-pass");
    const http = readLog({ level: "info", event: "http" }).find((e) => e.status === 429)!;
    expect(http).toMatchObject({ service: "wb", method: "GET", status: 429 });
    expect(http.level).toBe("warn");
  });
  it("trackJob пишет историю запусков в БД, ошибки тоже", async () => {
    await trackJob("test_job", async () => "готово", "manual");
    await expect(trackJob("test_job", async () => { throw new Error("сбой"); })).rejects.toThrow("сбой");
    const runs = await db.tx((q) => jobRuns(q, { job: "test_job" }));
    expect(runs.map((r) => r.status).sort()).toEqual(["error", "ok"]);
    expect(runs.find((r) => r.status === "error")!.result).toContain("сбой");
  });
  it("/health и журнал для админа", async () => {
    const h = await app.inject({ method: "GET", url: "/health" });
    expect(h.statusCode).toBe(200); expect(h.json()).toMatchObject({ ok: true, db: "ok" });
    const j = await call("GET", "/api/admin/journal?level=info&days=1");
    expect(j.status).toBe(200); expect(j.body.last.test_job).toBeTruthy(); expect(Array.isArray(j.body.entries)).toBe(true);
  });
});

describe("роли", () => {
  const m = { id: "1", organizationId: "o", login: "manager", role: "manager", warehouseId: null, guideCompleted: true, menus: null } as unknown as SessionUser;
  it("менеджеру закрыты деньги, дашборд, журнал и настройки ЧЗ; маркировка открыта", () => {
    for (const p of ["/api/money", "/api/dashboard", "/api/admin/journal", "/api/admin/cz"]) expect(deny(m, "GET", p), p).toBeTruthy();
    expect(deny(m, "POST", "/api/admin/cz/signin")).toBeTruthy();
    expect(deny(m, "GET", "/api/marking/fbs")).toBeNull();
  });
});

describe("FBS с ответом WB", () => {
  it("разбирает реальный формат ответа и не вызывает запись остатков", async () => {
    const urls: string[] = [];
    const now = new Date().toISOString();
    const fetcher = async (url: string) => {
      urls.push(url);
      if (url.endsWith("/warehouses")) return [{ name: "Склад продавца", officeId: 15, id: 1201, cargoType: 1, deliveryType: 1 }];
      if (url.includes("/orders/new")) return { orders: [] };
      if (url.includes("/orders/status")) return { orders: [{ id: 3456789012, supplierStatus: "new", wbStatus: "waiting" }] };
      return { next: 0, orders: [{ address: null, scanPrice: null, deliveryType: "fbs", supplyId: "", orderUid: "abc_1", article: "SALF-120", colorCode: "", rid: "f1.r1", createdAt: now, offices: ["Москва"], skus: [BC], id: 3456789012, warehouseId: 1201, nmId: 123456789, chrtId: 987654321, price: 15000, convertedPrice: 15000, currencyCode: 643, convertedCurrencyCode: 643, cargoType: 1, isZeroOrder: false }] };
    };
    await syncFbs(db.tx.bind(db), ID.org, null, fetcher);
    const o = loadOrders()["3456789012"]!;
    expect(o).toMatchObject({ article: "SALF-120", wbWh: "1201", supplier: "new", wb: "waiting" });
    expect(urls.some((u) => /stocks/.test(u))).toBe(false);
  });
});

describe("Честный знак", () => {
  const code = (g: string, s: string) => `01${g}21${s}\u001d91EE10\u001d92abc`;
  it("GTIN из кода и коды из CSV", () => {
    expect(gtinOf(code("04601234567893", "AbC123"))).toBe("04601234567893");
    const b64 = Buffer.from(`код\n${code("04601234567893", "X1")}\n${code("04601234567893", "X2")}\n`).toString("base64");
    expect(codesFromFile("k.csv", b64)).toHaveLength(2);
  });
  it("настройки: по умолчанию песочница, токен не отдаётся, боевой без флага запрещён", async () => {
    expect(loadCz().mode).toBe("sandbox");
    let r = await call("POST", "/api/admin/cz", { inn: "123", });
    expect(r.status).toBe(400);
    r = await call("POST", "/api/admin/cz", { inn: "771234567890", token: "very-secret-token-value" });
    expect(r.status).toBe(200); expect(r.raw).not.toContain("very-secret"); expect(r.body.hasToken).toBe(true);
    expect((await call("POST", "/api/admin/cz", { mode: "prod" })).status).toBe(400);
  });
  it("клиент ходит только в песочницу", async () => {
    const seen: string[] = [];
    setCzFetch(async (url) => { seen.push(url); return { status: 200, text: async () => JSON.stringify(url.endsWith("/auth/key") ? { uuid: "u", data: "d" } : [{ cis: "x", status: "INTRODUCED" }]) }; });
    expect((await call("POST", "/api/admin/cz/auth-key")).body).toEqual({ uuid: "u", data: "d" });
    expect((await call("POST", "/api/marking/cz/check", { codes: ["x"] })).status).toBe(200);
    expect(seen.every((u) => u.startsWith("https://markirovka.sandbox.crptech.ru/"))).toBe(true);
  });
  it("импорт по GTIN и привязка к заданию FBS", async () => {
    const g = BC.padStart(14, "0");
    expect(g).toMatch(/^\d{14}$/);
    const c1 = code(g, "S1"), c2 = code(g, "S2");
    const file = Buffer.from(`${c1}\n${c2}\n${code("09999999999999", "Z")}\n`).toString("base64");
    const imp = await call("POST", "/api/marking/import-file", { name: "k.csv", file });
    expect(imp.body).toMatchObject({ added: 2, total: 3 }); expect(imp.body.unmatched).toHaveLength(1);
    const b = await call("POST", "/api/marking/fbs/3456789012", { text: c1 });
    expect(b.body.added).toBe(1);
    expect((await call("POST", "/api/marking/fbs/111", { text: c1 })).body.errors[0]).toContain("3456789012");
    expect((await call("GET", "/api/marking/fbs?orderId=3456789012")).body).toHaveLength(1);
    expect((await call("DELETE", "/api/marking/fbs-code?code=" + encodeURIComponent(c1))).status).toBe(200);
    expect(existsSync(join(process.env.MARKING_DIR!, "marking.json"))).toBe(true);
  });
});
