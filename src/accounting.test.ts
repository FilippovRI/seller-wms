import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { openPglite, type Db } from "./db.js";
import { ID } from "./ids.js";

let db: Db;
let app: FastifyInstance;
let cookie = "";
let op = 0;
let companyId = "";

beforeAll(async () => {
  db = await openPglite();
  app = await buildApp(db);
  const login = await app.inject({ method: "POST", url: "/api/login", payload: { login: "admin", password: "admin" } });
  const raw = login.headers["set-cookie"];
  cookie = String(Array.isArray(raw) ? raw[0] : raw).split(";")[0] ?? "";
  await call("PATCH", `/api/marketplace/accounts/${ID.ozon}`, { enabled: true });
  const company = await call("POST", "/api/companies", { name: "TEST org", kind: "person", inn: "500100732259" });
  companyId = company.body.id ?? company.body.company?.id ?? company.body.companies?.[0]?.id;
  if (!companyId) throw new Error(JSON.stringify(company.body));
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) {
  const response = await app.inject({ method, url, payload, headers: { cookie } });
  return { status: response.statusCode, body: response.json() as any };
}

async function stock(itemId: string = ID.item, warehouseId: string = ID.own) {
  const rows = await db.query<{ on_hand: number; reserved: number }>(
    "SELECT COALESCE(SUM(on_hand), 0) AS on_hand, COALESCE(SUM(reserved), 0) AS reserved FROM balances WHERE item_id = $1 AND warehouse_id = $2",
    [itemId, warehouseId],
  );
  return { onHand: Number(rows.rows[0]!.on_hand), reserved: Number(rows.rows[0]!.reserved) };
}

async function journal(type: string, body: Record<string, unknown>, basisDocumentId?: string) {
  const draft = await call("POST", "/api/documents", { type, companyId, ...body, basisDocumentId });
  expect(draft.status, JSON.stringify(draft.body)).toBe(200);
  const posted = await call("POST", `/api/documents/${draft.body.id}/post`);
  expect(posted.status, JSON.stringify(posted.body)).toBe(200);
  return posted.body;
}

async function task(id: string) {
  const tasks = await call("GET", "/api/tasks");
  return (tasks.body.tasks as any[]).find((row) => row.id === id);
}

async function scan(taskId: string, lineId: string, locationBarcode: string, qty: number, extra: Record<string, unknown> = {}) {
  return call("POST", `/api/tasks/${taskId}/confirm`, {
    clientOperationId: `acc-${++op}`,
    lineId,
    locationBarcode,
    itemBarcode: "4601111111111",
    qty,
    ...extra,
  });
}

async function seedStock(qty: number) {
  await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty }] });
  await journal("transfer", { fromWarehouseId: ID.own, toWarehouseId: ID.own, lines: [{ itemId: ID.item, qty, locationId: ID.receiving, targetLocationId: ID.cell }] }).catch(() => undefined);
}

describe("accounting without and with TSD", () => {
  it("receipt: post/unpost via web, and unpost after TSD putaway restores everything", async () => {
    const before = await stock();
    const receipt = await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 5 }] });
    expect((await stock()).onHand).toBe(before.onHand + 5);
    expect((await call("POST", `/api/documents/${receipt.id}/post`)).status).toBe(400);
    expect((await call("POST", `/api/documents/${receipt.id}/unpost`)).status).toBe(200);
    expect(await stock()).toEqual(before);
    expect((await task(receipt.taskId)).status).toBe("cancelled");

    const second = await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 4, targetLocationId: ID.cell }] });
    let t = await task(second.taskId);
    expect((await scan(t.id, t.payload.lines[0].id, "LOC-PRIEM", 4)).status).toBe(200);
    t = await task(second.taskId);
    expect((await scan(t.id, t.payload.lines[0].id, "LOC-A01", 4)).body.status).toBe("done");
    expect((await stock()).onHand).toBe(before.onHand + 4);
    const unposted = await call("POST", `/api/documents/${second.id}/unpost`);
    expect(unposted.status, JSON.stringify(unposted.body)).toBe(200);
    expect(await stock()).toEqual(before);
  });

  it("customer order -> sale -> customer return, reserve limits, rollback", async () => {
    await journal("transfer", { fromWarehouseId: ID.own, toWarehouseId: ID.own, lines: [] }).catch(() => undefined);
    await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 6 }] });
    const before = await stock();
    const over = await call("POST", "/api/documents", { type: "customer_order", companyId, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: before.onHand - before.reserved + 1 }] });
    expect((await call("POST", `/api/documents/${over.body.id}/post`)).status).toBe(400);
    await call("DELETE", `/api/documents/${over.body.id}`);

    const order = await journal("customer_order", { warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 3 }] });
    expect((await stock()).reserved).toBe(before.reserved + 3);
    const saleDraft = await call("POST", `/api/documents/${order.id}/derive`);
    const sale = await call("POST", `/api/documents/${saleDraft.body.id}/post`);
    expect(sale.status, JSON.stringify(sale.body)).toBe(200);
    expect(await stock()).toEqual({ onHand: before.onHand - 3, reserved: before.reserved });
    const retDraft = await call("POST", `/api/documents/${sale.body.id}/derive`);
    const ret = await call("POST", `/api/documents/${retDraft.body.id}/post`);
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    expect((await stock()).onHand).toBe(before.onHand);
    expect((await call("POST", `/api/documents/${sale.body.id}/unpost`)).status).toBe(400);
    expect((await call("POST", `/api/documents/${ret.body.id}/unpost`)).status).toBe(200);
    expect((await call("POST", `/api/documents/${sale.body.id}/unpost`)).status).toBe(200);
    expect((await call("POST", `/api/documents/${order.id}/unpost`)).status).toBe(200);
    expect(await stock()).toEqual(before);
  });

  it("supplier return, inventory, transfers post/unpost", async () => {
    const before = await stock();
    const receipt = await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 5 }] });
    const retDraft = await call("POST", `/api/documents/${receipt.id}/derive`);
    const ret = await call("POST", `/api/documents/${retDraft.body.id}/post`);
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    expect((await stock()).onHand).toBe(before.onHand);
    expect((await call("POST", `/api/documents/${ret.body.id}/unpost`)).status).toBe(200);
    expect((await stock()).onHand).toBe(before.onHand + 5);

    const mid = await stock();
    const inv = await journal("inventory", { warehouseId: ID.own, lines: [{ itemId: ID.item, locationId: ID.receiving, countedOnHand: 0 }] });
    expect((await stock()).onHand).toBeLessThan(mid.onHand);
    expect((await call("POST", `/api/documents/${inv.id}/unpost`)).status).toBe(200);
    expect(await stock()).toEqual(mid);

    const ff = await journal("transfer", { fromWarehouseId: ID.own, toWarehouseId: ID.fulfillment, externalRef: "ACC-FF", lines: [{ itemId: ID.item, locationId: ID.receiving, qty: 2 }] });
    expect(ff.status).toBe("in_transit");
    expect((await stock(ID.item, ID.transit)).onHand).toBeGreaterThanOrEqual(2);
    expect((await call("POST", `/api/documents/${ff.id}/unpost`)).status).toBe(200);
    expect(await stock()).toEqual(mid);
    await call("POST", `/api/documents/${receipt.id}/unpost`);
    expect(await stock()).toEqual(before);
  });

  it("FBO supply is shippable and cancellable without TSD; TSD shipment unpost rolls back", async () => {
    await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 6 }] });
    const before = await stock();
    const fboBefore = await stock(ID.item, ID.ozonFbo);

    const s1 = await call("POST", `/api/marketplace/accounts/${ID.ozon}/fbo-supplies`, { lines: [{ itemId: ID.item, qty: 2 }] });
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    expect((await stock()).reserved).toBe(before.reserved + 2);
    const shipped = await call("POST", `/api/fbo-supplies/${s1.body.supplyId}/ship`);
    expect(shipped.body.status, JSON.stringify(shipped.body)).toBe("in_transit");
    expect(await stock()).toEqual({ onHand: before.onHand - 2, reserved: before.reserved });
    expect((await call("POST", `/api/fbo-supplies/${s1.body.supplyId}/receive`)).body.status).toBe("received");
    expect((await stock(ID.item, ID.ozonFbo)).onHand).toBe(fboBefore.onHand + 2);

    const s2 = await call("POST", `/api/marketplace/accounts/${ID.ozon}/fbo-supplies`, { lines: [{ itemId: ID.item, qty: 1 }] });
    expect((await call("POST", `/api/fbo-supplies/${s2.body.supplyId}/cancel`)).body.status).toBe("cancelled");
    expect((await stock()).reserved).toBe(before.reserved);

    const s3 = await call("POST", `/api/marketplace/accounts/${ID.ozon}/fbo-supplies`, { lines: [{ itemId: ID.item, qty: 1 }] });
    const t = await task(s3.body.taskId);
    const body = { clientOperationId: "acc-fbo-once", lineId: t.payload.lines[0].id, locationBarcode: t.payload.lines[0].locationBarcode, itemBarcode: "4601111111111", qty: 1 };
    const first = await call("POST", `/api/tasks/${t.id}/confirm`, body);
    const replay = await call("POST", `/api/tasks/${t.id}/confirm`, body);
    expect(replay.body).toEqual(first.body);
    expect((await stock()).onHand).toBe(before.onHand - 3);
    const unpost = await call("POST", `/api/documents/${first.body.documentId}/unpost`);
    expect(unpost.status, JSON.stringify(unpost.body)).toBe(200);
    expect(await stock()).toEqual({ onHand: before.onHand - 2, reserved: before.reserved + 1 });
    expect((await task(t.id)).status).toBe("open");
    expect((await call("POST", `/api/fbo-supplies/${s3.body.supplyId}/ship`)).body.status).toBe("in_transit");
    expect(await stock()).toEqual({ onHand: before.onHand - 3, reserved: before.reserved });
  });

  it("marked item needs codes on receipt; codes rewound on unpost", async () => {
    const no = await call("POST", "/api/documents", { type: "receipt", companyId, supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.markedItem, qty: 1 }] });
    expect((await call("POST", `/api/documents/${no.body.id}/post`)).status).toBe(400);
    const yes = await journal("receipt", { supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.markedItem, qty: 1, markingCodes: ["ACC-CODE-1"] }] });
    expect((await call("POST", `/api/documents/${yes.id}/unpost`)).status).toBe(200);
    const again = await call("POST", `/api/documents/${yes.id}/post`);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });
});
