import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { chatsFromUpdates } from "./notify.js";
import { openPglite, type Db } from "./db.js";
import { ID } from "./ids.js";

let db: Db;
let app: FastifyInstance;
let cookie = "";

beforeAll(async () => {
  db = await openPglite();
  app = await buildApp(db);
  const login = await app.inject({ method: "POST", url: "/api/login", payload: { login: "admin", password: "admin" } });
  if (login.statusCode !== 200) throw new Error(login.body);
  const setCookie = login.headers["set-cookie"];
  const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  cookie = String(raw).split(";")[0] ?? "";
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

async function call(method: "GET" | "POST" | "PATCH", url: string, payload?: Record<string, unknown>) {
  const response = await app.inject({ method, url, payload, headers: { cookie } });
  return { status: response.statusCode, body: response.json() as any };
}

describe("контур селлера", () => {
  it("проводит свой склад, фулфилмент, FBS и FBO", async () => {
    const receipt = await call("POST", "/api/documents/receipt", {
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId: ID.item, qty: 10, targetLocationId: ID.cell }],
    });
    expect(receipt.status).toBe(200);
    const taskId = receipt.body.taskId as string;
    const tasks = await call("GET", "/api/tasks");
    const task = (tasks.body.tasks as Array<{ id: string; payload: { lines: Array<{ id: string }> } }>).find((item) => item.id === taskId);
    const lineId = task!.payload.lines[0]!.id;

    const posted = await call("GET", `/api/documents/${receipt.body.id}`);
    expect(posted.body.task.text).toBe("0/2");

    const wrong = await call("POST", `/api/tasks/${taskId}/confirm`, {
      clientOperationId: "putaway-wrong",
      lineId,
      locationBarcode: "LOC-SHIP",
      itemBarcode: "4601111111111",
      qty: 10,
    });
    expect(wrong.status).toBe(400);

    const counted = await call("POST", `/api/tasks/${taskId}/confirm`, {
      clientOperationId: "putaway-count",
      lineId,
      locationBarcode: "LOC-PRIEM",
      itemBarcode: "4601111111111",
      qty: 10,
    });
    expect(counted.status, JSON.stringify(counted.body)).toBe(200);
    expect(counted.body.status).toBe("open");
    const afterCount = await call("GET", `/api/documents/${receipt.body.id}`);
    expect(afterCount.body.task.text).toBe("Подсчёт 1/2");
    const placementTasks = await call("GET", "/api/tasks");
    const placement = (placementTasks.body.tasks as Array<{ id: string; payload: { lines: Array<{ id: string }> } }>).find((item) => item.id === taskId);
    const placeLineId = placement!.payload.lines[0]!.id;

    const confirm = await call("POST", `/api/tasks/${taskId}/confirm`, {
      clientOperationId: "putaway-1",
      lineId: placeLineId,
      locationBarcode: "LOC-A01",
      itemBarcode: "4601111111111",
      qty: 10,
    });
    expect(confirm.status, JSON.stringify(confirm.body)).toBe(200);
    expect(confirm.body.status).toBe("done");
    const afterPlace = await call("GET", `/api/documents/${receipt.body.id}`);
    expect(afterPlace.body.task.text).toBe("Размещение 2/2");
    const replay = await call("POST", `/api/tasks/${taskId}/confirm`, {
      clientOperationId: "putaway-1",
      lineId: placeLineId,
      locationBarcode: "LOC-A01",
      itemBarcode: "4601111111111",
      qty: 10,
    });
    expect(replay.body).toEqual(confirm.body);

    let balances = await call("GET", "/api/balances");
    expect(balances.body.fbs.find((row: { sku: string }) => row.sku === "WATER").available).toBe(10);

    await call("POST", `/api/marketplace/accounts/${ID.ozon}/inbox`, {
      externalId: "OZ-1",
      lines: [{ sku: "WATER", qty: 4 }],
    });
    const imported = await call("POST", `/api/marketplace/accounts/${ID.ozon}/import`);
    expect(imported.body.orders[0].status).toBe("reserved");
    await call("POST", `/api/marketplace/accounts/${ID.ozon}/inbox`, {
      externalId: "OZ-TOO-MUCH",
      lines: [{ sku: "WATER", qty: 20 }],
    });
    const rejected = await call("POST", `/api/marketplace/accounts/${ID.ozon}/import`);
    expect(rejected.body.orders.find((order: { externalId: string }) => order.externalId === "OZ-TOO-MUCH").status).toBe("rejected");

    const pushed = await call("POST", `/api/marketplace/accounts/${ID.ozon}/push`);
    expect(pushed.body.rows.find((row: { sku: string }) => row.sku === "WATER").available).toBe(6);
    expect(pushed.body.payload.stocks[0].offer_id).toBeDefined();

    const transfer = await call("POST", "/api/documents/transfer", {
      fromWarehouseId: ID.own,
      toWarehouseId: ID.fulfillment,
      externalRef: "FF-1",
      lines: [{ itemId: ID.item, locationId: ID.cell, qty: 3 }],
    });
    expect(transfer.status).toBe(200);
    balances = await call("GET", "/api/balances");
    expect(balances.body.fbs.find((row: { sku: string }) => row.sku === "WATER").available).toBe(3);
    expect(balances.body.rows.some((row: { warehouseType: string; onHand: number }) => row.warehouseType === "transit" && row.onHand === 3)).toBe(true);

    const pending = await call("POST", `/api/documents/${transfer.body.id}/pull-receipt`);
    expect(pending.body.status).toBe("pending");
    await call("POST", "/api/fulfillment/receipts", { externalRef: "FF-1", warehouseId: ID.fulfillment, status: "accepted" });
    const received = await call("POST", `/api/documents/${transfer.body.id}/pull-receipt`);
    expect(received.body.status).toBe("received");

    const sync = await call("POST", `/api/fulfillment/${ID.fulfillment}/sync`, {
      externalId: "mirror-1",
      lines: [{ sku: "WATER", onHand: 9 }],
    });
    expect(sync.status).toBe(200);
    const replaySync = await call("POST", `/api/fulfillment/${ID.fulfillment}/sync`, {
      externalId: "mirror-1",
      lines: [{ sku: "WATER", onHand: 1 }],
    });
    expect(replaySync.body.replayed).toBe(true);
    balances = await call("GET", "/api/balances");
    expect(balances.body.fbs.find((row: { sku: string }) => row.sku === "WATER").available).toBe(3);
    expect(balances.body.rows.find((row: { warehouseType: string }) => row.warehouseType === "fulfillment").onHand).toBe(9);

    const supply = await call("POST", `/api/marketplace/accounts/${ID.ozon}/fbo-supplies`, {
      lines: [{ itemId: ID.item, qty: 2 }],
    });
    expect(supply.status).toBe(200);
    const fboTasks = await call("GET", "/api/tasks");
    const fboTask = (fboTasks.body.tasks as Array<{ id: string; action: string; payload: { lines: Array<{ id: string }> } }>).find(
      (item) => item.id === supply.body.taskId,
    );
    const fboConfirm = await call("POST", `/api/tasks/${fboTask!.id}/confirm`, {
      clientOperationId: "fbo-ship-1",
      lineId: fboTask!.payload.lines[0]!.id,
      locationBarcode: "LOC-A01",
      itemBarcode: "4601111111111",
      qty: 2,
    });
    expect(fboConfirm.status).toBe(200);
    const fboReceive = await call("POST", `/api/fbo-supplies/${supply.body.supplyId}/receive`);
    expect(fboReceive.body.status).toBe("received");
    balances = await call("GET", "/api/balances");
    expect(balances.body.fbs.find((row: { sku: string }) => row.sku === "WATER").available).toBe(1);
    expect(balances.body.rows.find((row: { warehouseType: string }) => row.warehouseType === "marketplace_fbo").onHand).toBe(2);
    const afterFbo = await call("POST", `/api/marketplace/accounts/${ID.ozon}/push`);
    expect(afterFbo.body.rows.find((row: { sku: string }) => row.sku === "WATER").available).toBe(1);

    await call("PATCH", `/api/marketplace/accounts/${ID.wb}`, { enabled: true });
    await call("POST", `/api/marketplace/accounts/${ID.wb}/inbox`, { externalId: "WB-1", lines: [{ sku: "WATER", qty: 1 }] });
    const wb = await call("POST", `/api/marketplace/accounts/${ID.wb}/import`);
    expect(wb.body.orders[0].status).toBe("reserved");
    const wbPush = await call("POST", `/api/marketplace/accounts/${ID.wb}/push`);
    expect(wbPush.body.payload.stocks[0].amount).toBe(0);

    await call("PATCH", `/api/marketplace/accounts/${ID.ym}`, { enabled: true });
    await call("POST", `/api/marketplace/accounts/${ID.ym}/inbox`, { externalId: "YM-1", lines: [{ sku: "WATER", qty: 1 }] });
    const ym = await call("POST", `/api/marketplace/accounts/${ID.ym}/import`);
    expect(ym.body.orders[0].status).toBe("rejected");
  });

  it("хранит коды маркировки и список задач команды", async () => {
    const marked = await call("POST", "/api/documents/receipt", {
      warehouseId: ID.own,
      lines: [{ itemId: ID.markedItem, qty: 1, markingCodes: ["MARK-1"] }],
    });
    expect(marked.status).toBe(200);
    const duplicate = await call("POST", "/api/documents/receipt", {
      warehouseId: ID.own,
      lines: [{ itemId: ID.markedItem, qty: 1, markingCodes: ["MARK-1"] }],
    });
    expect(duplicate.status).toBe(400);

    const bug = await call("POST", "/api/tracker", { title: "Расхождение ячейки A-01", description: "Скан не сошёлся", kind: "bug" });
    expect(bug.status).toBe(200);
    const backlog = await call("POST", "/api/tracker", { title: "Подписать зону отгрузки", description: "", kind: "backlog" });
    await call("PATCH", `/api/tracker/${bug.body.id}`, { status: "in_progress" });
    const bugs = await call("GET", "/api/tracker?kind=bug&status=in_progress");
    expect(bugs.body.items).toHaveLength(1);
    expect(bugs.body.items[0].title).toBe("Расхождение ячейки A-01");
    const openBacklog = await call("GET", "/api/tracker?kind=backlog&status=open");
    expect(openBacklog.body.items.some((item: { id: string }) => item.id === backlog.body.id)).toBe(true);
    expect(bugs.body.items[0].created_at).toBeTruthy();
  });

  it("проводит цепочки заказов, отгрузок и инвентаризации", async () => {
    const created = await call("POST", "/api/items", { sku: "CHAIN", name: "Цепочка", barcode: "4603333333333" });
    expect(created.status).toBe(200);
    const itemId = created.body.id as string;
    const onHand = (body: { rows: Array<{ sku: string; onHand: number }> }) =>
      body.rows.filter((row) => row.sku === "CHAIN").reduce((sum, row) => sum + row.onHand, 0);
    const reserved = (body: { rows: Array<{ sku: string; warehouseType: string; reserved: number }> }) =>
      body.rows.filter((row) => row.sku === "CHAIN" && row.warehouseType === "own").reduce((sum, row) => sum + row.reserved, 0);
    const fbs = (body: { fbs: Array<{ sku: string; available: number }> }) =>
      body.fbs.find((row) => row.sku === "CHAIN")?.available ?? 0;

    const company = await call("POST", "/api/companies", { name: "ИП Цепочка", kind: "person", inn: "500100732259" });
    expect(company.status, JSON.stringify(company.body)).toBe(200);
    const companyId = company.body.id as string;
    const before = await call("GET", "/api/balances");
    const order = await call("POST", "/api/documents", {
      type: "purchase_order",
      companyId,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 8 }],
    });
    expect(order.status).toBe(200);
    const postedOrder = await call("POST", `/api/documents/${order.body.id}/post`);
    expect(postedOrder.status, JSON.stringify(postedOrder.body)).toBe(200);
    const afterOrder = await call("GET", "/api/balances");
    expect(onHand(afterOrder.body)).toBe(onHand(before.body));

    const receiptDraft = await call("POST", `/api/documents/${order.body.id}/derive`);
    expect(receiptDraft.body.type).toBe("receipt");
    expect(receiptDraft.body.basis_document_id).toBe(order.body.id);
    expect(receiptDraft.body.payload.lines[0].itemId).toBe(itemId);
    expect(receiptDraft.body.payload.lines[0].qty).toBe(8);
    const receipt = await call("POST", `/api/documents/${receiptDraft.body.id}/post`);
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(200);
    let balances = await call("GET", "/api/balances");
    expect(onHand(balances.body)).toBe(8);
    expect(fbs(balances.body)).toBe(8);

    const returnDraft = await call("POST", `/api/documents/${receipt.body.id}/derive`);
    expect(returnDraft.body.payload.lines[0].locationId).toBe(ID.receiving);
    await call("PATCH", `/api/documents/${returnDraft.body.id}`, {
      warehouseId: ID.own,
      lines: [{ itemId, qty: 9, locationId: ID.receiving }],
    });
    const tooMuch = await call("POST", `/api/documents/${returnDraft.body.id}/post`);
    expect(tooMuch.status).toBe(400);
    await call("PATCH", `/api/documents/${returnDraft.body.id}`, {
      warehouseId: ID.own,
      lines: [{ itemId, qty: 3, locationId: ID.receiving }],
    });
    const supplierReturn = await call("POST", `/api/documents/${returnDraft.body.id}/post`);
    expect(supplierReturn.status, JSON.stringify(supplierReturn.body)).toBe(200);
    balances = await call("GET", "/api/balances");
    expect(onHand(balances.body)).toBe(5);
    expect(fbs(balances.body)).toBe(5);

    const customer = await call("POST", "/api/documents", {
      type: "customer_order",
      companyId,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 4 }],
    });
    const reservedOrder = await call("POST", `/api/documents/${customer.body.id}/post`);
    expect(reservedOrder.status, JSON.stringify(reservedOrder.body)).toBe(200);
    balances = await call("GET", "/api/balances");
    expect(onHand(balances.body)).toBe(5);
    expect(reserved(balances.body)).toBe(4);
    expect(fbs(balances.body)).toBe(1);

    const saleDraft = await call("POST", `/api/documents/${customer.body.id}/derive`);
    expect(saleDraft.body.payload.lines.reduce((sum: number, line: { qty: number }) => sum + line.qty, 0)).toBe(4);
    const sale = await call("POST", `/api/documents/${saleDraft.body.id}/post`);
    expect(sale.status, JSON.stringify(sale.body)).toBe(200);
    balances = await call("GET", "/api/balances");
    expect(onHand(balances.body)).toBe(1);
    expect(reserved(balances.body)).toBe(0);
    expect(fbs(balances.body)).toBe(1);

    const second = await call("POST", "/api/documents", {
      type: "customer_order",
      companyId,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 2 }],
    });
    const hidden = await call("POST", `/api/documents/${second.body.id}/post`);
    expect(hidden.status).toBe(400);

    const customerReturnDraft = await call("POST", `/api/documents/${sale.body.id}/derive`);
    const customerReturn = await call("POST", `/api/documents/${customerReturnDraft.body.id}/post`);
    expect(customerReturn.status, JSON.stringify(customerReturn.body)).toBe(200);
    balances = await call("GET", "/api/balances");
    expect(onHand(balances.body)).toBe(5);
    expect(fbs(balances.body)).toBe(5);

    const count = await call("POST", "/api/documents", {
      type: "inventory",
      companyId,
      warehouseId: ID.own,
      lines: [{ itemId, locationId: ID.receiving, countedOnHand: 7 }],
    });
    const counted = await call("POST", `/api/documents/${count.body.id}/post`);
    expect(counted.status, JSON.stringify(counted.body)).toBe(200);
    balances = await call("GET", "/api/balances");
    expect(onHand(balances.body)).toBe(7);
  });

  it("разделяет роли и маскирует токены", async () => {
    async function login(loginName: string, password: string) {
      const response = await app.inject({ method: "POST", url: "/api/login", payload: { login: loginName, password } });
      const setCookie = response.headers["set-cookie"];
      const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      return { status: response.statusCode, cookie: String(raw).split(";")[0] ?? "", body: response.json() as any };
    }
    async function as(userCookie: string, method: "GET" | "POST" | "PATCH", url: string, payload?: Record<string, unknown>) {
      const response = await app.inject({ method, url, payload, headers: { cookie: userCookie } });
      return { status: response.statusCode, body: response.json() as any };
    }

    const store = await login("store", "store");
    expect(store.status).toBe(200);
    expect(store.body.role).toBe("warehouse");
    expect((await as(store.cookie, "GET", "/api/users")).status).toBe(403);
    expect((await as(store.cookie, "GET", "/api/items")).status).toBe(200);
    expect((await as(store.cookie, "POST", "/api/items", { sku: "X", name: "X", barcode: "111" })).status).toBe(403);
    expect((await as(store.cookie, "POST", `/api/fulfillment/${ID.fulfillment}/upload`, { text: "WATER,1" })).status).toBe(403);

    const created = await call("POST", "/api/warehouses", { name: "Фулфилмент Бета", type: "fulfillment" });
    const alpha = await login("alpha", "alpha");
    expect(alpha.body.role).toBe("fulfillment");
    expect(alpha.body.warehouseId).toBe(ID.fulfillment);
    const foreign = await as(alpha.cookie, "POST", `/api/fulfillment/${created.body.id}/upload`, { text: "WATER,2" });
    expect(foreign.status).toBe(403);
    const own = await as(alpha.cookie, "POST", `/api/fulfillment/${ID.fulfillment}/upload`, { text: "WATER,4" });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const stock = await as(alpha.cookie, "GET", "/api/balances");
    expect(stock.body.fbs).toEqual([]);
    expect(stock.body.rows.every((row: { warehouseId: string }) => row.warehouseId === ID.fulfillment)).toBe(true);
    expect((await as(alpha.cookie, "GET", "/api/users")).status).toBe(403);
    expect((await as(alpha.cookie, "POST", "/api/documents", { type: "purchase_order", supplierId: ID.supplier, warehouseId: ID.own, lines: [{ itemId: ID.item, qty: 1 }] })).status).toBe(403);

    const saved = await call("PATCH", `/api/marketplace/accounts/${ID.ozon}`, { credentials: { apiKey: "secret-key-1234" } });
    expect(saved.status).toBe(200);
    expect(saved.body.credentials.apiKey).toBe("••••1234");
    expect(JSON.stringify(saved.body)).not.toContain("secret-key-1234");
    const accounts = await call("GET", "/api/marketplace/accounts");
    expect(accounts.body.accounts.find((row: { id: string }) => row.id === ID.ozon).credentials.apiKey).toBe("••••1234");
  });

  it("хранит свои штрихкоды и карточки поставщика, Ozon и Wildberries", async () => {
    const created = await call("POST", "/api/items", {
      sku: "CUP",
      name: "Кружка",
      barcode: "4604444444444",
      barcodes: ["4604444444445"],
    });
    expect(created.status).toBe(200);
    const itemId = created.body.id as string;
    expect((await call("POST", `/api/items/${itemId}/barcodes`, { barcode: "4604444444446" })).status).toBe(200);
    expect((await call("POST", "/api/supplier-products", {
      supplierId: ID.supplier,
      itemId,
      sku: "SUP-CUP",
      name: "Кружка поставщика",
      barcode: "2000000000017",
    })).status).toBe(200);
    expect((await call("POST", "/api/marketplace-products", {
      platform: "ozon",
      itemId,
      article: "OZ-CUP-1",
      title: "Кружка на Ozon",
      description: "Белая",
      barcode: "OZN-CUP",
    })).status).toBe(200);
    expect((await call("POST", "/api/marketplace-products", {
      platform: "wildberries",
      itemId,
      article: "WB-CUP-1",
      title: "Кружка WB",
      description: "",
      barcode: "WB-CUP",
    })).status).toBe(200);

    const list = await call("GET", "/api/items");
    const cup = list.body.items.find((item: { sku: string }) => item.sku === "CUP");
    expect(cup.barcodes).toEqual(expect.arrayContaining(["4604444444444", "4604444444445", "4604444444446"]));
    expect(cup.supplierProducts[0].sku).toBe("SUP-CUP");
    expect(cup.marketplaceProducts.map((row: { article: string }) => row.article).sort()).toEqual(["OZ-CUP-1", "WB-CUP-1"]);

    const receipt = await call("POST", "/api/documents/receipt", {
      warehouseId: ID.own,
      lines: [{ itemId, qty: 1, targetLocationId: ID.cell }],
    });
    expect(receipt.status).toBe(200);
    await call("POST", `/api/marketplace/accounts/${ID.ozon}/inbox`, {
      externalId: "OZ-CUP-ORDER",
      lines: [{ sku: "OZ-CUP-1", qty: 1 }],
    });
    const imported = await call("POST", `/api/marketplace/accounts/${ID.ozon}/import`);
    expect(imported.body.orders.find((order: { externalId: string }) => order.externalId === "OZ-CUP-ORDER").status).toBe("reserved");
  });

  it("ищет товар и документ, ставит ответственного и считает ведомости", async () => {
    const session = await call("GET", "/api/session");
    expect(session.body.user.guideCompleted).toBe(false);
    expect((await call("POST", "/api/guide/complete")).status).toBe(200);
    expect((await call("GET", "/api/session")).body.user.guideCompleted).toBe(true);

    const companies = await call("GET", "/api/companies");
    const draft = await call("POST", "/api/documents", {
      type: "purchase_order",
      companyId: companies.body.companies[0].id,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId: ID.item, qty: 2 }],
    });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.responsible_login).toBe("admin");

    const byBarcode = await call("GET", "/api/search?q=4601111111111");
    expect(byBarcode.body.items.some((item: { sku: string }) => item.sku === "WATER")).toBe(true);
    const byCell = await call("GET", "/api/search?q=LOC-A01");
    expect(byCell.body.locations.some((location: { code: string }) => location.code === "A-01")).toBe(true);
    const byDoc = await call("GET", `/api/search?q=${draft.body.number}`);
    expect(byDoc.body.documents.some((doc: { id: string }) => doc.id === draft.body.id)).toBe(true);

    const suppliers = await call("GET", "/api/reports/suppliers");
    expect(suppliers.status).toBe(200);
    expect(suppliers.body.rows.some((row: { sku: string; incoming: number }) => row.sku === "WATER" && row.incoming > 0)).toBe(true);
    const shipments = await call("GET", "/api/reports/shipments");
    expect(shipments.status).toBe(200);
  });

  it("хранит организацию и разделяет токены Wildberries", async () => {
    const future = Math.floor(Date.now() / 1000) + 180 * 24 * 3600;
    const jwt = (payload: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
    const marketplace = jwt({ acc: 3, t: false, exp: future, s: 1 << 4 });
    const finance = jwt({ acc: 3, t: false, exp: future, s: 1 << 13 });
    const withFinance = jwt({ acc: 3, t: false, exp: future, s: (1 << 4) | (1 << 13) });

    const bad = await call("POST", "/api/companies", { name: "ООО Ошибка", kind: "legal", inn: "7707083894", kpp: "773601001" });
    expect(bad.status).toBe(400);

    const company = await call("POST", "/api/companies", {
      name: "ООО Ромашка",
      kind: "legal",
      inn: "7707083893",
      kpp: "773601001",
      wbWarehouseId: "123",
      wbToken: marketplace,
      wbFinanceToken: finance,
    });
    expect(company.status, JSON.stringify(company.body)).toBe(200);
    expect(company.body.marketplace.type).toBe("Персональный");
    expect(company.body.marketplace.categories).toContain("Маркетплейс");
    expect(company.body.finance.categories).toContain("Финансы");
    expect(company.body.marketplace.mask.startsWith("••••")).toBe(true);

    const swapped = await call("PATCH", `/api/companies/${company.body.id}`, { wbToken: withFinance });
    expect(swapped.status).toBe(400);

    const readonly = jwt({ acc: 3, t: false, exp: future, s: (1 << 4) | (1 << 30) });
    expect((await call("PATCH", `/api/companies/${company.body.id}`, { wbToken: readonly })).status).toBe(400);

    const order = await call("POST", "/api/documents", {
      type: "purchase_order",
      companyId: company.body.id,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId: ID.item, qty: 1 }],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(200);
    expect(order.body.company_name).toBe("ООО Ромашка");
    const derived = await call("POST", `/api/documents/${order.body.id}/post`);
    expect(derived.status).toBe(200);
    const receipt = await call("POST", `/api/documents/${order.body.id}/derive`);
    expect(receipt.body.company_id).toBe(company.body.id);
  });

  it("распроводит документ, показывает подчиненность и не рвёт ссылки", async () => {
    const companies = await call("GET", "/api/companies");
    const companyId = companies.body.companies[0].id as string;
    const order = await call("POST", "/api/documents", {
      type: "purchase_order",
      companyId,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      plannedReceiptDate: "2026-10-15",
      lines: [{ itemId: ID.item, qty: 2 }],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(200);
    expect(order.body.payload.plannedReceiptDate).toBe("2026-10-15");
    expect((await call("POST", `/api/documents/${order.body.id}/post`)).status).toBe(200);

    const derived = await call("POST", `/api/documents/${order.body.id}/derive`);
    expect(derived.status, JSON.stringify(derived.body)).toBe(200);
    expect((await call("POST", `/api/documents/${derived.body.id}/post`)).status).toBe(200);
    const blocked = await call("POST", `/api/documents/${order.body.id}/unpost`);
    expect(blocked.status).toBe(400);
    const links = await call("GET", `/api/documents/${order.body.id}/links`);
    expect(links.body.children.some((row: { id: string }) => row.id === derived.body.id)).toBe(true);
    expect((await call("POST", `/api/documents/${derived.body.id}/unpost`)).status).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/api/documents/${derived.body.id}`, headers: { cookie } })).statusCode).toBe(200);

    const marked = await call("POST", "/api/documents", {
      type: "receipt",
      companyId,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId: ID.markedItem, qty: 1 }],
      marks: [{ itemId: ID.markedItem, code: "SIGN-UNPOST-1" }],
    });
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    expect(marked.body.payload.marks).toEqual([{ itemId: ID.markedItem, code: "SIGN-UNPOST-1" }]);
    expect((await call("POST", `/api/documents/${marked.body.id}/post`)).status).toBe(200);
    const undone = await call("POST", `/api/documents/${marked.body.id}/unpost`);
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(undone.body.status).toBe("draft");
    expect((await app.inject({ method: "DELETE", url: `/api/documents/${marked.body.id}`, headers: { cookie } })).statusCode).toBe(200);

    const supplier = await call("POST", "/api/suppliers", { name: "Разовый поставщик", kind: "person", inn: "500100732259" });
    expect(supplier.body.inn).toBe("500100732259");
    const nameless = await call("POST", "/api/customers", { name: "Без реквизитов" });
    expect(nameless.status).toBe(400);
    const dropped = await app.inject({ method: "DELETE", url: `/api/suppliers/${supplier.body.id}`, headers: { cookie } });
    expect(dropped.statusCode).toBe(200);
    const kept = await app.inject({ method: "DELETE", url: `/api/suppliers/${ID.supplier}`, headers: { cookie } });
    expect(kept.statusCode).toBe(400);
    const item = await app.inject({ method: "DELETE", url: `/api/items/${ID.item}`, headers: { cookie } });
    expect(item.statusCode).toBe(400);
  });

  it("узнаёт чаты Telegram и ограничивает меню сотрудником склада", async () => {
    const discovered = chatsFromUpdates([
      { update_id: 7, message: { chat: { id: -100, title: "Склад", type: "supergroup" } } },
      { update_id: 8, my_chat_member: { chat: { id: 42, first_name: "Иван", type: "private" }, new_chat_member: { status: "member" } } },
      { update_id: 9, my_chat_member: { chat: { id: -100, title: "Склад", type: "supergroup" }, new_chat_member: { status: "left" } } },
    ]);
    expect(discovered.offset).toBe(10);
    expect(discovered.chats).toEqual([
      { chatId: "-100", title: "Склад", kind: "group" },
      { chatId: "42", title: "Иван", kind: "private", enabled: true },
      { chatId: "-100", title: "Склад", kind: "group", enabled: false },
    ]);

    const users = await call("GET", "/api/users");
    const store = users.body.users.find((user: { login: string }) => user.login === "store");
    const created = await call("POST", "/api/employees", {
      name: "Иван Кладов",
      position: "Кладовщик",
      badgeCode: "EMP-1",
      userId: store.id,
      menus: ["/", "/items", "/tasks", "/admin/users"],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.menus).toEqual(["/", "/items", "/tasks", "/admin/users"]);
    const storeLogin = await app.inject({ method: "POST", url: "/api/login", payload: { login: "store", password: "store" } });
    expect(storeLogin.json().menus).toEqual(["/", "/items", "/tasks", "/admin/users"]);
    const rawCookie = storeLogin.headers["set-cookie"];
    const storeCookie = (Array.isArray(rawCookie) ? rawCookie[0] : String(rawCookie)).split(";")[0] ?? "";
    const denied = await app.inject({
      method: "POST",
      url: "/api/employees",
      headers: { cookie: storeCookie },
      payload: { name: "Чужой", badgeCode: "EMP-2" },
    });
    expect(denied.statusCode).toBe(403);
    const removed = await app.inject({ method: "DELETE", url: `/api/employees/${created.body.id}`, headers: { cookie } });
    expect(removed.statusCode).toBe(200);
  });

  it("прячет токен уведомлений и закрывает их от кладовщика", async () => {
    const saved = await call("POST", "/api/admin/notifications", {
      telegram: { enabled: true, token: "123456:ABCDEFGH", chatId: "-1001" },
      max: { enabled: false, token: "", chatId: "" },
      events: ["receipt", "sale"],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.telegram.mask.endsWith("EFGH")).toBe(true);
    expect(saved.body.telegram.mask.includes("123456")).toBe(false);
    const kept = await call("POST", "/api/admin/notifications", {
      telegram: { enabled: true, token: saved.body.telegram.mask, chatId: "-1001" },
      events: ["receipt"],
    });
    expect(kept.body.telegram.mask.endsWith("EFGH")).toBe(true);
    expect(kept.body.events).toEqual(["receipt"]);
    expect(kept.body.telegram.chats.map((chat: { chatId: string }) => chat.chatId)).toEqual(["-1001"]);
    const chatId = kept.body.telegram.chats[0].id as string;
    const renamed = await call("PATCH", `/api/admin/notifications/telegram/chats/${chatId}`, { title: "Приёмка", enabled: false });
    expect(renamed.body.chats[0]).toMatchObject({ title: "Приёмка", enabled: false, chatId: "-1001" });
    const added = await call("POST", "/api/admin/notifications/telegram/chats", { chatId: "-1002", title: "Отгрузка" });
    expect(added.body.chats.map((chat: { chatId: string }) => chat.chatId).sort()).toEqual(["-1001", "-1002"]);

    const storeLogin = await app.inject({ method: "POST", url: "/api/login", payload: { login: "store", password: "store" } });
    const rawCookie = storeLogin.headers["set-cookie"];
    const storeCookie = (Array.isArray(rawCookie) ? rawCookie[0] : String(rawCookie)).split(";")[0] ?? "";
    const denied = await app.inject({ method: "GET", url: "/api/admin/notifications", headers: { cookie: storeCookie } });
    expect(denied.statusCode).toBe(403);
  });

  it("показывает версию и записывает документы только с организацией", async () => {
    const health = await call("GET", "/api/health");
    expect(health.body).toEqual({ ok: true, version: "0.4.9" });

    const companies = await call("GET", "/api/companies");
    const companyId = companies.body.companies[0].id as string;
    const created = await call("POST", "/api/items", { sku: "NOTE", name: "Блокнот", barcode: "4605555555555" });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const itemId = created.body.id as string;
    const buyer = await call("POST", "/api/customers", { name: "Покупатель проверки", kind: "legal", inn: "7707083893", kpp: "773601001" });
    expect(buyer.status, JSON.stringify(buyer.body)).toBe(200);
    expect(buyer.body.kpp).toBe("773601001");
    const second = await call("POST", "/api/warehouses", { name: "Второй склад", type: "own" });
    expect(second.status, JSON.stringify(second.body)).toBe(200);

    const naked = await call("POST", "/api/documents", {
      type: "purchase_order",
      companyId,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 1 }],
    });
    expect(naked.status).toBe(200);
    await db.query("UPDATE documents SET company_id = NULL WHERE id = $1", [naked.body.id]);
    const refused = await call("POST", `/api/documents/${naked.body.id}/post`);
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toContain("организац");
    await db.query("UPDATE documents SET company_id = $2 WHERE id = $1", [naked.body.id, companyId]);

    const foreign = await call("PATCH", `/api/documents/${naked.body.id}`, {
      companyId,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 3 }],
      marks: [{ itemId: ID.item, code: "SIGN-OTHER" }],
    });
    expect(foreign.status).toBe(400);
    const order = await call("PATCH", `/api/documents/${naked.body.id}`, {
      plannedReceiptDate: "2026-11-01",
      companyId,
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 3 }],
      marks: [{ itemId, code: "SIGN-NOTE-1" }],
    });
    expect(order.status, JSON.stringify(order.body)).toBe(200);
    expect(order.body.payload.marks).toEqual([{ itemId, code: "SIGN-NOTE-1" }]);
    expect(order.body.status).toBe("draft");
    const postedOrder = await call("POST", `/api/documents/${naked.body.id}/post`);
    expect(postedOrder.status, JSON.stringify(postedOrder.body)).toBe(200);
    expect(postedOrder.body.company_id).toBe(companyId);
    expect(postedOrder.body.number).toBeGreaterThan(0);

    const receiptDraft = await call("POST", `/api/documents/${postedOrder.body.id}/derive`);
    const receipt = await call("POST", `/api/documents/${receiptDraft.body.id}/post`);
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(200);
    expect(receipt.body.task.text).toBe("0/2");

    const supplierReturn = await call("POST", `/api/documents/${receipt.body.id}/derive`);
    await call("PATCH", `/api/documents/${supplierReturn.body.id}`, {
      companyId,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 1, locationId: ID.receiving }],
    });
    expect((await call("POST", `/api/documents/${supplierReturn.body.id}/post`)).status).toBe(200);

    const transferOrder = await call("POST", "/api/documents", {
      type: "transfer_order",
      companyId,
      fromWarehouseId: ID.own,
      toWarehouseId: second.body.id,
      lines: [{ itemId, qty: 1, locationId: ID.receiving }],
    });
    expect((await call("POST", `/api/documents/${transferOrder.body.id}/post`)).status).toBe(200);

    const transfer = await call("POST", "/api/documents", {
      type: "transfer",
      companyId,
      fromWarehouseId: ID.own,
      toWarehouseId: second.body.id,
      lines: [{ itemId, qty: 1, locationId: ID.receiving }],
    });
    const postedTransfer = await call("POST", `/api/documents/${transfer.body.id}/post`);
    expect(postedTransfer.status, JSON.stringify(postedTransfer.body)).toBe(200);

    const customerOrder = await call("POST", "/api/documents", {
      type: "customer_order",
      companyId,
      customerId: buyer.body.id,
      warehouseId: ID.own,
      lines: [{ itemId, qty: 1 }],
    });
    expect((await call("POST", `/api/documents/${customerOrder.body.id}/post`)).status).toBe(200);
    const saleDraft = await call("POST", `/api/documents/${customerOrder.body.id}/derive`);
    const sale = await call("POST", `/api/documents/${saleDraft.body.id}/post`);
    expect(sale.status, JSON.stringify(sale.body)).toBe(200);
    const customerReturn = await call("POST", `/api/documents/${sale.body.id}/derive`);
    expect((await call("POST", `/api/documents/${customerReturn.body.id}/post`)).status).toBe(200);

    const inventory = await call("POST", "/api/documents", {
      type: "inventory",
      companyId,
      warehouseId: ID.own,
      lines: [{ itemId, locationId: ID.receiving, countedOnHand: 1 }],
    });
    const counted = await call("POST", `/api/documents/${inventory.body.id}/post`);
    expect(counted.status, JSON.stringify(counted.body)).toBe(200);

    const written = [postedOrder.body, receipt.body, postedTransfer.body, sale.body, counted.body];
    for (const doc of written) {
      expect(doc.status === "posted" || doc.status === "in_transit").toBe(true);
      expect(doc.company_name).toBeTruthy();
    }
  });

  it("подставляет основную организацию и ведёт ячейки склада", async () => {
    const second = await call("POST", "/api/companies", { name: "ИП Вторая", kind: "person", inn: "500100732322" });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const made = await call("POST", `/api/companies/${second.body.id}/primary`);
    expect(made.status).toBe(200);
    expect(made.body.companies.find((company: { id: string }) => company.id === second.body.id).isPrimary).toBe(true);

    const draft = await call("POST", "/api/documents", {
      type: "purchase_order",
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId: ID.item, qty: 1 }],
    });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.company_id).toBe(second.body.id);
    const withoutQty = await call("POST", "/api/documents", {
      type: "purchase_order",
      supplierId: ID.supplier,
      warehouseId: ID.own,
      lines: [{ itemId: ID.item, qty: 0 }],
    });
    expect((await call("POST", `/api/documents/${withoutQty.body.id}/post`)).status).toBe(400);

    const warehouse = await call("POST", "/api/warehouses", { name: "Склад справочный", type: "own" });
    expect(warehouse.status).toBe(200);
    const cells = await call("GET", `/api/locations?warehouseId=${warehouse.body.id}`);
    expect(cells.body.locations.map((location: { kind: string }) => location.kind).sort()).toEqual(["assembly", "receiving", "shipping", "storage"]);
    expect(cells.body.locations.every((location: { warehouse_id: string }) => location.warehouse_id === warehouse.body.id)).toBe(true);
    const foreign = await call("POST", "/api/documents", {
      type: "receipt",
      warehouseId: warehouse.body.id,
      supplierId: ID.supplier,
      lines: [{ itemId: ID.item, qty: 1, targetLocationId: ID.cell }],
    });
    expect((await call("POST", `/api/documents/${foreign.body.id}/post`)).status).toBe(400);

    expect((await call("PATCH", `/api/warehouses/${warehouse.body.id}`, { quantityAccounting: false })).status).toBe(200);
    const before = await call("GET", "/api/balances");
    const waterBefore = before.body.fbs.find((row: { sku: string }) => row.sku === "WATER").available;
    const receipt = await call("POST", "/api/documents", {
      type: "receipt",
      warehouseId: warehouse.body.id,
      supplierId: ID.supplier,
      lines: [{ itemId: ID.item, qty: 4 }],
    });
    const posted = await call("POST", `/api/documents/${receipt.body.id}/post`);
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    expect(posted.body.task.text).toBe("0/2");
    const after = await call("GET", "/api/balances");
    expect(after.body.fbs.find((row: { sku: string }) => row.sku === "WATER").available).toBe(waterBefore);
  });
});
