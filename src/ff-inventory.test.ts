import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openPglite, type Db } from "./db.js";
import { buildApp } from "./app.js";
import { ID } from "./ids.js";
import { saveDocument } from "./store.js";
import { xlsx } from "./xlsx.js";
import { fromCelicom, loadFromApi, loadInventories, parseInventoryXlsx } from "./ff-inventory.js";

let db: Db; let app: FastifyInstance; let cookie = ""; let BC = ""; let SKU = ""; let dir = "";
const org = ID.org;
const call = async (method: "GET" | "POST", url: string, payload?: Record<string, unknown>) => { const r = await app.inject({ method, url, payload, headers: { cookie } }); return { status: r.statusCode, body: r.headers["content-type"]?.toString().includes("json") ? r.json() : r.body }; };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "ffinv-"));
  process.env.FF_DATA_DIR = dir;
  db = await openPglite();
  app = await buildApp(db);
  const login = await app.inject({ method: "POST", url: "/api/login", payload: { login: "admin", password: "admin" } });
  const raw = login.headers["set-cookie"]; cookie = String(Array.isArray(raw) ? raw[0] : raw).split(";")[0] ?? "";
  const it = (await db.tx((q) => q.query<{ barcode: string; sku: string }>("SELECT barcode, sku FROM items WHERE id = $1", [ID.item]))).rows[0];
  BC = it.barcode; SKU = it.sku;
  await db.tx((q) => saveDocument(q, org, { type: "inventory", status: "posted", payload: {}, command: { type: "fulfillment_sync", warehouseId: ID.fulfillment, lines: [{ itemId: ID.item, onHand: 10 }] } }));
});
afterAll(async () => { delete process.env.FF_DATA_DIR; await app?.close(); await db?.close?.(); });

const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const ru = today.split("-").reverse().join(".");
const file = () => xlsx([{ name: "Инв", rows: [[`Инвентаризация № 7 от ${ru}`], ["Артикул", "Штрихкод", "Наименование", "Учёт", "Факт"], [SKU, BC, "x", 10, 8], ["NOPE", "000", "y", 1, 1]] }]).toString("base64");

describe("Инвентаризации ФФ", () => {
  it("разбор Celicom-документа", () => {
    const i = fromCelicom({ id: 5, date_time: "2026-10-01 10:00:00", comment: "c", items: [{ article: "A", barcode: "1", name: "n", count: 3 }] });
    expect(i).toMatchObject({ key: "cel:inv:5", number: "5", status: "—", lines: [{ article: "A", counted: 3, expected: null }] });
  });
  it("разбор Excel: заголовки, дата и номер", () => {
    const i = parseInventoryXlsx("inv.xlsx", file());
    expect(i).toMatchObject({ date: today, number: "7", source: "excel" });
    expect(i.lines).toHaveLength(2);
    expect(i.lines[0]).toMatchObject({ expected: 10, counted: 8 });
  });
  it("API выключен по умолчанию — ничего не вызывается", async () => {
    let called = 0;
    await expect(loadFromApi((async () => { called++; return new Response("{}"); }) as typeof fetch)).rejects.toThrow(/выключена/);
    expect(called).toBe(0);
    expect((await call("POST", "/api/ff-inventory/load")).status).toBe(400);
  });
  it("импорт идемпотентен, сверка с нашим учётом, черновик без проведения", async () => {
    const r1 = await call("POST", "/api/ff-inventory/import", { name: "inv.xlsx", file: file() });
    expect(r1.body).toMatchObject({ added: 1, total: 1 });
    const r2 = await call("POST", "/api/ff-inventory/import", { name: "inv.xlsx", file: file() });
    expect(r2.body).toMatchObject({ added: 0, updated: 1, total: 1 });
    const key = loadInventories()[0]!.key;
    const d = await call("GET", "/api/ff-inventory/item?key=" + encodeURIComponent(key));
    const row = d.body.rows.find((r: { barcode: string }) => r.barcode === BC);
    expect(row).toMatchObject({ itemId: ID.item, diffFf: -2, diffOurs: -2 });
    expect(d.body.rows.find((r: { barcode: string }) => r.barcode === "000").itemId).toBeNull();
    const before = (await db.tx((q) => q.query("SELECT count(*)::int AS n FROM ledger_entries"))).rows[0];
    const dr = await call("POST", "/api/ff-inventory/draft", { key });
    expect(dr.body).toMatchObject({ lines: 1, created: true });
    const again = await call("POST", "/api/ff-inventory/draft", { key });
    expect(again.body.created).toBe(false);
    const doc = (await db.tx((q) => q.query<{ status: string; payload: { lines: { onHand: number }[] } }>("SELECT status, payload FROM documents WHERE external_id = $1", ["ffinv:" + key]))).rows;
    expect(doc).toHaveLength(1);
    expect(doc[0]!.status).toBe("draft");
    expect(doc[0]!.payload.lines[0]!.onHand).toBe(8);
    expect((await db.tx((q) => q.query("SELECT count(*)::int AS n FROM ledger_entries"))).rows[0]).toEqual(before);
    const x = await app.inject({ method: "GET", url: "/api/ff-inventory/xlsx?key=" + encodeURIComponent(key), headers: { cookie } });
    expect(x.statusCode).toBe(200);
    const list = await call("GET", "/api/ff-inventory?from=" + today + "&to=" + today);
    expect(list.body.list).toHaveLength(1);
    expect(list.body.settings.apiEnabled).toBe(false);
  });
  it("включённая загрузка из API — только чтение и без дублей", async () => {
    writeFileSync(join(dir, "ff-config.json"), JSON.stringify({ url: "https://x", token: "t" }));
    writeFileSync(join(dir, "ff-inventory.json"), JSON.stringify({ apiEnabled: true }));
    const urls: string[] = [];
    const f = (async (u: string) => { urls.push(String(u)); return new Response(JSON.stringify({ status: "OK", data: [{ id: 9, date_time: "2026-10-05 10:00:00", items: [{ article: SKU, barcode: BC, count: 4 }] }] })); }) as unknown as typeof fetch;
    expect(await loadFromApi(f)).toMatchObject({ fetched: 1, added: 1 });
    expect(await loadFromApi(f)).toMatchObject({ added: 0, updated: 1 });
    expect(urls.every((u) => u.includes("/inventory/list/"))).toBe(true);
  });
});
