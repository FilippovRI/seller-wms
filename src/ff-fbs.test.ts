import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPglite, type Db } from "./db.js";
import { buildApp } from "./app.js";
import { ID } from "./ids.js";
import { saveDocument, loadState } from "./store.js";
import { importFfHistory, mergeFfFbsOrders, ffFbsStart } from "./ff-import.js";

let db: Db; let BC = ""; let dir = "";
const org = ID.org;
const ff = async () => (await db.tx((q) => loadState(q, org))).balances.filter((b) => b.warehouseId === ID.fulfillment && b.itemId === ID.item).reduce((s, b) => s + b.onHand, 0);
const order = (orderid: string, status: string, shipped: string | null, count = 1) => ({ orderid, datetime: "2026-11-01 10:00:00", datetime_shipped: shipped, status, marketplace: "Wildberries", items: [{ barcode: BC, article: "x", count }] });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "fffbs-"));
  process.env.FF_DATA_DIR = dir;
  db = await openPglite();
  await buildApp(db);
  BC = (await db.tx((q) => q.query<{ barcode: string }>("SELECT barcode FROM items WHERE id = $1", [ID.item]))).rows[0].barcode;
  await db.tx((q) => saveDocument(q, org, { type: "inventory", status: "posted", payload: {}, command: { type: "fulfillment_sync", warehouseId: ID.fulfillment, lines: [{ itemId: ID.item, onHand: 10 }] } }));
});
afterAll(async () => { delete process.env.FF_DATA_DIR; await db?.close?.(); });

describe("FBS-заказы с ФФ (Celicom)", () => {
  it("дата начала по умолчанию и из настроек", () => {
    expect(ffFbsStart()).toBe("2026-11-02");
    writeFileSync(join(dir, "ff-fbs.json"), JSON.stringify({ startDate: "2026-11-02" }));
    expect(ffFbsStart()).toBe("2026-11-02");
  });
  it("списывает только отгруженные с даты начала, без дублей", async () => {
    mergeFfFbsOrders([
      order("A1", "delivered", "2026-11-02 12:00:00", 2),      // списать 2
      order("A2", "ondeliverybylogistic", "2026-11-03 09:00:00"), // списать 1
      order("OLD", "delivered", "2026-10-30 12:00:00", 5),     // до даты начала — не трогаем (закрывается корректировкой)
      order("P", "processing", null, 3),                        // ещё на сборке
      order("C", "canceled", "2026-11-02 12:00:00", 4),         // отменён
    ]);
    const r1 = await db.tx((q) => importFfHistory(q, org, null));
    expect(r1.created).toBe(2);
    expect(await ff()).toBe(7);
    // повторный импорт и повторная выгрузка тех же заказов не дублируют
    mergeFfFbsOrders([order("A1", "delivered", "2026-11-02 12:00:00", 2)]);
    const r2 = await db.tx((q) => importFfHistory(q, org, null));
    expect(r2.created).toBe(0);
    expect(await ff()).toBe(7);
    // P отгрузили позже — списывается при следующем импорте
    mergeFfFbsOrders([order("P", "ondeliverymp", "2026-11-04 08:00:00", 3)]);
    expect((await db.tx((q) => importFfHistory(q, org, null))).created).toBe(1);
    expect(await ff()).toBe(4);
  });
  it("не списывает заказ, уже списанный синхронизацией WB (wbfbs:N)", async () => {
    await db.tx((q) => saveDocument(q, org, { type: "sale", status: "posted", payload: {}, externalId: "wbfbs:W9", command: { type: "fulfillment_sync", warehouseId: ID.fulfillment, lines: [{ itemId: ID.item, onHand: 3 }] } }));
    mergeFfFbsOrders([order("W9", "delivered", "2026-11-05 10:00:00")]);
    expect((await db.tx((q) => importFfHistory(q, org, null))).created).toBe(0);
    expect(await ff()).toBe(3);
  });
});
