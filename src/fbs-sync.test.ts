import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPglite, type Db } from "./db.js";
import { buildApp } from "./app.js";
import { ID } from "./ids.js";
import { saveDocument, loadState } from "./store.js";
import { applyAll, targetStage, syncFbs, loadOrders, type FbsOrder, type FbsSettings } from "./fbs-sync.js";

let db: Db;
let BC = "";
const org = ID.org;
const bal = async (wh: string) => (await db.tx((q) => loadState(q, org))).balances.filter((b) => b.warehouseId === wh && b.itemId === ID.item).reduce((s, b) => ({ onHand: s.onHand + b.onHand, reserved: s.reserved + b.reserved }), { onHand: 0, reserved: 0 });
const order = (id: string, wbWh: string): FbsOrder => ({ id, wbWh, createdAt: "2026-11-03T10:00:00Z", article: "x", skus: [BC], nmId: "1", supplier: "new", wb: "waiting", stage: "none" });
const settings: FbsSettings = { startDate: "2026-11-02", map: { "1": ID.own, "2": ID.fulfillment }, wbWarehouses: [] };

beforeAll(async () => {
  process.env.FBS_DIR = mkdtempSync(join(tmpdir(), "fbs-"));
  db = await openPglite();
  await buildApp(db);
  BC = (await db.tx((q) => q.query<{ barcode: string }>("SELECT barcode FROM items WHERE id = $1", [ID.item]))).rows[0].barcode;
  await db.tx((q) => saveDocument(q, org, { type: "receipt", status: "posted", payload: {}, command: { type: "receipt", warehouseId: ID.own, locationId: ID.cell, lines: [{ itemId: ID.item, qty: 5 }] } as never }));
  await db.tx((q) => saveDocument(q, org, { type: "inventory", status: "posted", payload: {}, command: { type: "fulfillment_sync", warehouseId: ID.fulfillment, lines: [{ itemId: ID.item, onHand: 3 }] } }));
});
afterAll(async () => { await db?.close?.(); });

describe("FBS WB", () => {
  it("statuses", () => {
    expect(targetStage("new", "waiting")).toBe("reserved");
    expect(targetStage("complete", "waiting")).toBe("written");
    expect(targetStage("confirm", "canceled_by_client")).toBe("canceled");
    expect(targetStage("cancel", "waiting")).toBe("canceled");
  });
  it("own: reserve -> write-off -> idempotent; cancel returns", async () => {
    const base = await bal(ID.own);
    const orders: Record<string, FbsOrder> = { a: order("a", "1"), b: order("b", "1") };
    await applyAll(db.tx.bind(db), org, null, orders, settings);
    expect(orders.a.stage).toBe("reserved");
    expect((await bal(ID.own)).reserved).toBe(base.reserved + 2);
    orders.a.supplier = "complete"; orders.b.supplier = "cancel";
    await applyAll(db.tx.bind(db), org, null, orders, settings);
    await applyAll(db.tx.bind(db), org, null, orders, settings);
    expect(orders.a.stage).toBe("written");
    expect(orders.b.stage).toBe("canceled");
    let b = await bal(ID.own);
    expect(b).toEqual({ onHand: base.onHand - 1, reserved: base.reserved });
    orders.a.wb = "canceled_by_client";
    await applyAll(db.tx.bind(db), org, null, orders, settings);
    b = await bal(ID.own);
    expect(b).toEqual(base);
  });
  it("fulfillment: since FF FBS start the write-off comes from Celicom, not from WB sync", async () => {
    const orders: Record<string, FbsOrder> = { c: { ...order("c", "2"), supplier: "complete" } };
    await applyAll(db.tx.bind(db), org, null, orders, settings);
    expect(orders.c.stage).toBe("written");
    expect(orders.c.docId).toBeUndefined();
    expect((await bal(ID.fulfillment)).onHand).toBe(3);
  });
  it("sync with fake WB, start date filter", async () => {
    const fetcher = async (url: string) => {
      if (url.endsWith("/warehouses")) return [{ id: 1, name: "NVRSK" }];
      if (url.includes("/orders/new")) return { orders: [] };
      if (url.includes("/orders/status")) return { orders: [{ id: 10, supplierStatus: "confirm", wbStatus: "waiting" }] };
      return { next: 0, orders: [{ id: 10, createdAt: "2026-11-05T10:00:00Z", warehouseId: 1, article: "x", skus: [BC], nmId: 1 }, { id: 11, createdAt: "2026-10-30T10:00:00Z", warehouseId: 1, skus: [] }] };
    };
    await syncFbs(db.tx.bind(db), org, null, fetcher);
    const o = loadOrders();
    expect(Object.keys(o)).toEqual(["10"]);
    expect(o["10"].stage).toBe("reserved");
  });
});
