import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openPglite, type Db } from "./db.js";

let db: Db;
let app: FastifyInstance;
let cookie = "";

beforeAll(async () => {
  process.env.MONEY_LOCK_FILE = join(mkdtempSync(join(tmpdir(), "ml-")), "money-lock.json");
  db = await openPglite();
  app = await buildApp(db);
  const login = await app.inject({ method: "POST", url: "/api/login", payload: { login: "admin", password: "admin" } });
  const raw = login.headers["set-cookie"];
  cookie = String(Array.isArray(raw) ? raw[0] : raw).split(";")[0] ?? "";
});
afterAll(async () => { await app?.close(); await db?.close(); delete process.env.MONEY_LOCK_FILE; });

const call = async (method: "GET" | "POST", url: string, payload?: Record<string, unknown>) => {
  const r = await app.inject({ method, url, payload: method === "POST" ? payload ?? {} : undefined, headers: { cookie } });
  return { status: r.statusCode, body: r.json() as any };
};

describe("\u043f\u0430\u0440\u043e\u043b\u044c \u0440\u0430\u0437\u0434\u0435\u043b\u0430 \u0414\u0435\u043d\u044c\u0433\u0438", () => {
  it("\u0437\u0430\u043a\u0440\u044b\u0432\u0430\u0435\u0442 \u0432\u0441\u0435 \u0434\u0435\u043d\u0435\u0436\u043d\u044b\u0435 API \u0434\u043e \u0437\u0430\u0434\u0430\u043d\u0438\u044f \u043f\u0430\u0440\u043e\u043b\u044f \u0438 \u043f\u043e\u0441\u043b\u0435 \u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u043a\u0438", async () => {
    expect((await call("GET", "/api/money")).status).toBe(403);
    expect((await call("POST", "/api/money/expenses", { date: "2026-01-01", category: "other", amount: 1 })).status).toBe(403);
    expect((await call("POST", "/api/money/cost", { itemId: "x", cost: 1 })).status).toBe(403);
    expect((await call("GET", "/api/money-lock")).body.configured).toBe(false);

    expect((await call("POST", "/api/money-lock/password", { password: "123" })).status).toBe(400);
    expect((await call("POST", "/api/money-lock/password", { password: "secret1" })).status).toBe(200);
    expect((await call("GET", "/api/money-lock")).body.unlocked).toBe(true);
    expect((await call("GET", "/api/money?from=2026-01-01&to=2026-01-31")).status).toBe(200);

    expect((await call("POST", "/api/money-lock/lock")).status).toBe(200);
    expect((await call("GET", "/api/money")).status).toBe(403);
    expect((await call("POST", "/api/money/expenses/abc/delete")).status).toBe(403);
    const h = await call("GET", "/api/history");
    expect(h.body.moneyLocked).toBe(true);
  });

  it("\u0441\u043c\u0435\u043d\u0430 \u043f\u0430\u0440\u043e\u043b\u044f \u0442\u0440\u0435\u0431\u0443\u0435\u0442 \u0441\u0442\u0430\u0440\u044b\u0439", async () => {
    expect((await call("POST", "/api/money-lock/password", { password: "secret2" })).status).toBe(401);
    expect((await call("POST", "/api/money-lock/password", { password: "secret2", oldPassword: "secret1" })).status).toBe(200);
    await call("POST", "/api/money-lock/lock");
    expect((await call("POST", "/api/money-lock/unlock", { password: "secret2" })).status).toBe(200);
    expect((await call("GET", "/api/money")).status).toBe(200);
    await call("POST", "/api/money-lock/lock");
  });

  it("\u043f\u043e\u0441\u043b\u0435 5 \u043d\u0435\u0432\u0435\u0440\u043d\u044b\u0445 \u043f\u043e\u043f\u044b\u0442\u043e\u043a \u0431\u043b\u043e\u043a\u0438\u0440\u0443\u0435\u0442 \u0432\u0445\u043e\u0434 \u043d\u0430 5 \u043c\u0438\u043d\u0443\u0442", async () => {
    for (let i = 0; i < 4; i++) expect((await call("POST", "/api/money-lock/unlock", { password: "bad" })).status).toBe(401);
    expect((await call("POST", "/api/money-lock/unlock", { password: "bad" })).status).toBe(429);
    expect((await call("POST", "/api/money-lock/unlock", { password: "secret2" })).status).toBe(429);
    expect((await call("GET", "/api/money")).status).toBe(403);
  });
});
