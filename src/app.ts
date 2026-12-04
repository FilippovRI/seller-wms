import { randomUUID } from "node:crypto";
import { BASE, stripBase } from "./base.js";
import { loginBlockedUntil, loginFailed, loginOk } from "./login-limit.js";
import { wbLimitsStatus } from "./connectors/wb-limiter.js";
import { overview, syncWbStocks, wbSnapshot } from "./wb-overview.js";
import { homeWbStock } from "./wb-status.js";
import { existsSync as fsExists, readFileSync as fsRead } from "node:fs";
import { join as pathJoin } from "node:path";
import { syncWbCards } from "./wb-cards.js";
import { registerVideoRoutes } from "./videos.js";
import { alertDailyFailed, collect, monitorState, runMonitor, scheduleMonitor, STALE_BACKUP_H, STALE_WB_H } from "./monitor.js";
import { runWithRetry, scheduleWbDaily, startWbDaily, waitJob, wbDailyState } from "./wb-daily.js";
import { fbsStatus, loadSettings as fbsSettings, saveSettings as saveFbsSettings, scheduleFbs, startFbsJob } from "./fbs-sync.js";
import { addExpense, deleteExpense, money, setCostPrice } from "./money.js";
import { dashboard, dashSettings, importCosts, setDashSettings } from "./dashboard.js";
import { ffReconcile, startFfIncomes } from "./ff-reconcile.js";
import { deleteInventory, importInventoryFile, inventoryDetail, inventoryDraft, inventoryList, inventorySettings, loadFromApi, setInventorySettings } from "./ff-inventory.js";
import { addClaim, createAdjustDrafts, ffAdjustState, postAdjustDrafts, prefillFromShortages, updateClaim } from "./ff-adjust.js";
import { saveMap, shipReconcile, startSupplyWarehouses } from "./ship-reconcile.js";
import { importFfHistory } from "./ff-import.js";
import { join as joinPath } from "node:path";
import { backupState, runBackup, scheduleBackup, setBackupDumper, verifyBackup } from "./backup.js";
import { errText, initJobStore, jobFinished, jobRuns, jobStarted, lastJobRuns, log, logError, logInfo, logWarn, readLog, trackJob } from "./logger.js";
import { importCodes, marking, setStatus } from "./marking.js";
import { bindFbsCodes, czCheckCodes, czPublic, czSignIn, czAuthKey, fbsCodes, importCodesFile, setCzSettings, unbindFbsCode } from "./cz.js";
import { history, jobs, startFfShipments, startWbSupplies, startWbRealization } from "./history.js";
import { ffConfig, setFfConfig, syncFfStocks } from "./ff-celicom.js";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { fbsAvailable, StockError } from "./domain/stock.js";
import type { Db } from "./db.js";
import { migrate, type Queryable } from "./db.js";
import { asJson, asObject, HttpError, requiredInt, requiredString } from "./http.js";
import {
  addItemBarcode,
  addMarketplaceProduct,
  addSupplierProduct,
  createItem,
  listItems,
  removeItemBarcode,
  scanBarcodes,
} from "./catalog.js";
import { listCompanies, pingCompanyToken, readParty, saveCompany, setPrimaryCompany, type CompanyKind } from "./companies.js";
import { addTelegramChat, deleteTelegramChat, notificationSettings, notifyDocument, notifyOrders, saveNotificationSettings, sendNotificationTest, syncTelegramChats, updateTelegramChat } from "./notify.js";
import { listEmployees, removeEmployee, saveEmployee } from "./staff.js";
import { createDraft, deleteDocument, deriveDraft, documentLinks, getDocument, listDocuments, postDraft, unpostDocument, updateDraft } from "./documents.js";
import { deleteCompany, deleteCustomer, deleteItem, deleteLocation, deleteSupplier, deleteWarehouse } from "./integrity.js";
import { APP_VERSION } from "./version.js";
import { assertMoney, isMoneyPath, isUnlocked, lockMoney, lockStatus, setMoneyPassword, unlockMoney } from "./money-lock.js";
import { partyStatement } from "./reports.js";
import { searchCatalog } from "./search.js";
import { ensureUsers, seedIfEmpty } from "./seed.js";
import { loadPlanData, monthRu, orderPlan, PLAN_HEAD, planRow, suggestPeriod, supplyPlan } from "./supply-plan.js";
import { xlsx, ruDate } from "./xlsx.js";
import { ffAct } from "./ff-act.js";
import { loadAcceptance } from "./acceptance.js";
import {
  assertOwnFulfillment,
  closeSession,
  deny,
  fulfillmentUserByToken,
  hashPassword,
  maskSecret,
  openSession,
  readCookie,
  sessionCookie,
  userByToken,
  verifyPassword,
  type SessionUser,
} from "./auth.js";
import {
  accountById,
  cancelOrder,
  confirmTask,
  createFboSupply,
  createReceiptTask,
  createTask,
  importAccountOrders,
  loadState,
  ownItem,
  ownLocation,
  pushAccountStock,
  receiveFboSupply,
  receiveTransfer,
  receivingLocation,
  saveDocument,
  warehouseTracksQuantity,
  shipOrderFromWeb,
  shipFboSupplyFromWeb,
  cancelFboSupply,
  shipToExternal,
} from "./store.js";

async function ensureOwnZoneCells(db: Db) {
  const warehouses = await db.query<{ id: string }>("SELECT id FROM warehouses WHERE type = 'own'");
  const zones = [
    ["ПРИЕМ", "receiving"],
    ["ОТГР", "shipping"],
    ["СБОР", "assembly"],
    ["ХРАН", "storage"],
  ] as const;
  for (const warehouse of warehouses.rows) {
    const existing = await db.query<{ kind: string }>("SELECT kind FROM locations WHERE warehouse_id = $1", [warehouse.id]);
    const kinds = new Set(existing.rows.map((row) => row.kind));
    const suffix = warehouse.id.slice(0, 8);
    for (const [code, kind] of zones) {
      if (kinds.has(kind)) continue;
      await db.query(
        "INSERT INTO locations (id, warehouse_id, code, barcode, kind) VALUES ($1, $2, $3, $4, $5)",
        [randomUUID(), warehouse.id, code, `LOC-${kind.slice(0, 3).toUpperCase()}-${suffix}`, kind],
      );
    }
  }
}

function marksOf(body: unknown): Record<string, string[]> {
  const raw = (body && typeof body === "object" ? (body as { marks?: unknown }).marks : null) ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) out[key] = value.map((code) => String(code).trim()).filter(Boolean);
  }
  return out;
}

export async function buildApp(db: Db): Promise<FastifyInstance> {
  await migrate(db);
  await seedIfEmpty(db);
  await ensureOwnZoneCells(db);
  await ensureUsers(db);
  const orgRow = await db.query<{ id: string }>("SELECT id FROM organizations ORDER BY name LIMIT 1");
  const orgId = orgRow.rows[0]?.id;
  if (!orgId) throw new Error("Организация не создана");

  async function announce(value: unknown) {
    try {
      if (value && typeof value === "object" && "type" in value) await notifyDocument(db, orgId, value as Parameters<typeof notifyDocument>[2]);
    } catch (error) {
      console.error(error);
    }
    return value;
  }

  const app = Fastify({
    logger: false,
    // Apache on this PC proxies from 127.0.0.1; trust X-Forwarded-For only from it.
    trustProxy: "127.0.0.1",
    rewriteUrl: (req) => stripBase(req.url ?? "/") ?? "/__outside_base" + (req.url ?? "/"),
  });
  await app.register(cors, { origin: true, credentials: true });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message });
    if (error instanceof StockError) return reply.code(400).send({ error: error.message });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: error instanceof Error ? error.message : "Ошибка запроса" });
    logError("api_error", { method: request.method, path: request.url.split("?")[0], user: (request as { user?: SessionUser }).user?.login, error: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack?.split("\n").slice(0, 4).join(" | ") : undefined });
    const message = error instanceof Error ? error.message : "";
    return reply.code(500).send({ error: message ? `Внутренняя ошибка: ${message}` : "Внутренняя ошибка" });
  });

  app.addHook("onRequest", async (request) => {
    const path = request.url.split("?")[0] ?? "";
    if (!path.startsWith("/api") || path === "/api/health" || path === "/api/login") return;
    const cookie = readCookie(request.headers.cookie, "wms_session");
    let user = cookie ? await userByToken(db, cookie) : null;
    if (!user) {
      const header = request.headers.authorization;
      if (header?.startsWith("Bearer ")) user = await fulfillmentUserByToken(db, orgId, header.slice("Bearer ".length).trim());
    }
    if (!user || user.organizationId !== orgId) throw new HttpError(401, "Нужно войти");
    (request as { user?: SessionUser }).user = user;
    const reason = deny(user, request.method, path);
    if (reason) throw new HttpError(403, reason);
    if (isMoneyPath(path)) assertMoney(cookie);
  });
  const sessTok = (request: { headers: { cookie?: string } }) => readCookie(request.headers.cookie, "wms_session");
  app.get("/api/money-lock", async (request) => lockStatus(actor(request), sessTok(request)));
  app.post("/api/money-lock/password", async (request) => setMoneyPassword(actor(request), sessTok(request), asObject(request.body)));
  app.post("/api/money-lock/unlock", async (request) => unlockMoney(actor(request), sessTok(request), asObject(request.body)));
  app.post("/api/money-lock/lock", async (request) => lockMoney(sessTok(request)));

  initJobStore(db.tx.bind(db));
  // Ответы API не кэшируются (браузер/прокси не должны отдавать старый список после изменения).
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.url.startsWith("/api/") && !reply.hasHeader("Cache-Control")) reply.header("Cache-Control", "no-store");
    return payload;
  });
  app.addHook("onResponse", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (!path.startsWith("/api") || path === "/api/login") return;
    const user = (request as { user?: SessionUser }).user;
    const st = reply.statusCode;
    const write = request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS";
    if (!write && st < 400) return;
    const level = st >= 500 ? "error" : st === 401 || st === 403 || st === 429 ? "warn" : "info";
    log(level, write ? "user_action" : "api_denied", { method: request.method, path, status: st, ms: Math.round(reply.elapsedTime), user: user?.login, role: user?.role, ip: request.ip, ...(write && request.params && Object.keys(request.params as object).length ? { params: request.params } : {}) });
  });
  const startedAt = Date.now();
  const health = async () => {
    let dbOk = true;
    try { await db.query("SELECT 1"); } catch { dbOk = false; }
    const last: Awaited<ReturnType<typeof lastJobRuns>> = dbOk ? await db.tx((q) => lastJobRuns(q)).catch(() => ({})) : {};
    const jobsShort = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, { status: v.status, at: v.finishedAt ?? v.startedAt }]));
    const now = Date.now();
    const lo = dbOk ? (await collect(db, now, now, startedAt).catch(() => null))?.lastOk ?? {} : {};
    const age = (t?: number) => (t ? Math.round((now - t) / 360_000) / 10 : null);
    const checks = {
      wbLastOkAt: lo.daily ? new Date(lo.daily).toISOString() : null, wbAgeH: age(lo.daily), wbStale: now - (lo.daily ?? startedAt) > STALE_WB_H * 3600_000,
      backupLastOkAt: lo.backup ? new Date(lo.backup).toISOString() : null, backupAgeH: age(lo.backup), backupStale: now - (lo.backup ?? startedAt) > STALE_BACKUP_H * 3600_000,
    };
    return { ok: dbOk, version: APP_VERSION, uptimeSec: Math.round((now - startedAt) / 1000), db: dbOk ? "ok" : "error", jobs: jobsShort, checks, alerts: monitorState().alerts.slice(0, 5).map((a) => ({ key: a.key, at: a.at })) };
  };
  app.get("/api/health", async (_r, reply) => { const h = await health(); if (!h.ok) reply.code(503); return h; });
  app.get("/health", async (_r, reply) => { const h = await health(); if (!h.ok) reply.code(503); return h; });
  app.get("/api/admin/journal", async (request) => {
    if (actor(request).role !== "admin") throw new HttpError(403, "Только администратор");
    const qs = (request.query ?? {}) as Record<string, string | undefined>;
    const runs = await db.tx((q) => jobRuns(q, { job: qs.job || undefined, status: qs.status || undefined, limit: Number(qs.limit) || 100 }));
    const entries = readLog({ days: Number(qs.days) || 3, level: qs.level || "warn", event: qs.event || undefined, q: qs.q || undefined, limit: 300 });
    const last = await db.tx((q) => lastJobRuns(q));
    return { runs, last, entries };
  });
  app.get("/__outside_base/*", async (_request, reply) => reply.redirect(BASE));
  app.get("/__outside_base", async (_request, reply) => reply.redirect(BASE));

  app.post("/api/login", async (request, reply) => {
    const body = asObject(request.body);
    const login = requiredString(body.login, "Логин");
    const password = requiredString(body.password, "Пароль");
    const found = await db.query<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE organization_id = $1 AND login = $2",
      [orgId, login],
    );
    const until = loginBlockedUntil(request.ip, login);
    if (until) { logWarn("login_blocked", { login, ip: request.ip }); throw new HttpError(429, `Слишком много неверных попыток. Повторите через ${Math.ceil((until - Date.now()) / 60000)} мин`); }
    const row = found.rows[0];
    if (!row || !verifyPassword(password, row.password_hash)) { loginFailed(request.ip, login); logWarn("login_failed", { login, ip: request.ip }); throw new HttpError(401, "Неверный логин или пароль"); }
    loginOk(request.ip, login);
    logInfo("login_ok", { login, ip: request.ip });
    const token = await openSession(db, row.id);
    reply.header("set-cookie", sessionCookie(token));
    return userByToken(db, token);
  });

  app.post("/api/logout", async (request, reply) => {
    const token = readCookie(request.headers.cookie, "wms_session");
    if (token) await closeSession(db, token);
    reply.header("set-cookie", sessionCookie("", 0));
    return { ok: true };
  });

  app.get("/api/session", async (request) => ({ user: (request as { user?: SessionUser }).user }));

  app.post("/api/guide/complete", async (request) => {
    const user = actor(request);
    await db.query("UPDATE users SET guide_completed = true WHERE id = $1", [user.id]);
    return { ok: true };
  });

  app.get("/api/search", async (request) => {
    const text = String((request.query as { q?: string }).q ?? "");
    return searchCatalog(db, orgId, text);
  });

  app.get("/api/reports/suppliers", async (request) => {
    const query = request.query as { from?: string; to?: string };
    return partyStatement(db, orgId, {
      incoming: ["receipt"],
      outgoing: ["supplier_return"],
      party: "supplier",
      from: query.from ?? "",
      to: query.to ?? "",
    });
  });

  app.get("/api/reports/shipments", async (request) => {
    const query = request.query as { from?: string; to?: string };
    return partyStatement(db, orgId, {
      incoming: ["customer_return"],
      outgoing: ["sale", "shipment"],
      party: "customer",
      from: query.from ?? "",
      to: query.to ?? "",
    });
  });

  app.get("/api/context", async () => {
    const org = await db.query("SELECT id, name FROM organizations WHERE id = $1", [orgId]);
    return { organization: org.rows[0] };
  });

  app.get("/api/items", async () => listItems(db, orgId));

  app.post("/api/items", async (request) => {
    const body = asObject(request.body);
    const barcode = requiredString(body.barcode, "Штрихкод");
    return db.tx((q) => createItem(q, orgId, {
      sku: requiredString(body.sku, "SKU"),
      name: requiredString(body.name, "Название"),
      barcode,
      barcodes: stringList(body.barcodes).filter((code) => code !== barcode),
      requiresMarking: Boolean(body.requiresMarking),
    }));
  });

  app.post("/api/items/:id/barcodes", async (request) => {
    const itemId = (request.params as { id: string }).id;
    const barcode = requiredString(asObject(request.body).barcode, "Штрихкод");
    return db.tx((q) => addItemBarcode(q, orgId, itemId, barcode));
  });

  app.delete("/api/items/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteItem(q, orgId, id));
  });

  app.post("/api/items/:id/barcodes/remove", async (request) => {
    const itemId = (request.params as { id: string }).id;
    const barcode = requiredString(asObject(request.body).barcode, "Штрихкод");
    return db.tx((q) => removeItemBarcode(q, orgId, itemId, barcode));
  });

  app.post("/api/supplier-products", async (request) => {
    const body = asObject(request.body);
    return db.tx((q) => addSupplierProduct(q, orgId, {
      supplierId: requiredString(body.supplierId, "Поставщик"),
      itemId: requiredString(body.itemId, "Номенклатура"),
      sku: requiredString(body.sku, "Артикул поставщика"),
      name: requiredString(body.name, "Название поставщика"),
      barcode: typeof body.barcode === "string" ? body.barcode.trim() : "",
    }));
  });

  app.post("/api/marketplace-products", async (request) => {
    const body = asObject(request.body);
    return db.tx((q) => addMarketplaceProduct(q, orgId, {
      platform: requiredString(body.platform, "Площадка"),
      itemId: requiredString(body.itemId, "Номенклатура"),
      article: requiredString(body.article, "Артикул"),
      title: typeof body.title === "string" ? body.title.trim() : "",
      description: typeof body.description === "string" ? body.description.trim() : "",
      barcode: typeof body.barcode === "string" ? body.barcode.trim() : "",
    }));
  });

  app.get("/api/customers", async () => {
    const rows = await db.query("SELECT id, name, kind, inn, kpp FROM customers WHERE organization_id = $1 ORDER BY name", [orgId]);
    return { customers: rows.rows };
  });

  app.post("/api/customers", async (request) => {
    const party = readParty(asObject(request.body), "Клиент");
    const id = randomUUID();
    await db.query(
      "INSERT INTO customers (id, organization_id, name, kind, inn, kpp) VALUES ($1, $2, $3, $4, $5, $6)",
      [id, orgId, party.name, party.kind, party.inn, party.kpp],
    );
    return { id, ...party };
  });

  app.patch("/api/customers/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    const current = await db.query<{ name: string; kind: CompanyKind; inn: string; kpp: string }>(
      "SELECT name, kind, inn, kpp FROM customers WHERE organization_id = $1 AND id = $2",
      [orgId, id],
    );
    if (!current.rows[0]) throw new HttpError(404, "Клиент не найден");
    const party = readParty(asObject(request.body), "Клиент", current.rows[0]);
    await db.query(
      "UPDATE customers SET name = $1, kind = $2, inn = $3, kpp = $4 WHERE organization_id = $5 AND id = $6",
      [party.name, party.kind, party.inn, party.kpp, orgId, id],
    );
    return { id, ...party };
  });

  app.get("/api/companies", async (request) => {
    const list = await listCompanies(db, orgId);
    if (actor(request).role === "admin") return list;
    // Без токенов и финансовых настроек для не-админов.
    return { ...list, companies: list.companies.map(({ finance: _f, marketplace: _m, ...rest }) => rest) };
  });

  app.post("/api/companies", async (request) => {
    const body = asObject(request.body);
    return saveCompany(db, orgId, body);
  });

  app.patch("/api/companies/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return saveCompany(db, orgId, asObject(request.body), id as Parameters<typeof saveCompany>[3]);
  });

  app.delete("/api/companies/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteCompany(q, orgId, id));
  });

  app.post("/api/companies/:id/primary", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => setPrimaryCompany(q, orgId, id));
  });

  app.post("/api/companies/:id/ping", async (request) => {
    const id = (request.params as { id: string }).id;
    const slot = requiredString(asObject(request.body).slot, "Какой токен проверить");
    if (slot !== "marketplace" && slot !== "finance") throw new HttpError(400, "Проверяется токен маркетплейса или финансов");
    return pingCompanyToken(db, orgId, id, slot);
  });

  app.get("/api/suppliers", async () => {
    const rows = await db.query("SELECT id, name, kind, inn, kpp FROM suppliers WHERE organization_id = $1 ORDER BY name", [orgId]);
    return { suppliers: rows.rows };
  });

  app.post("/api/suppliers", async (request) => {
    const party = readParty(asObject(request.body), "Поставщик");
    const id = randomUUID();
    await db.query(
      "INSERT INTO suppliers (id, organization_id, name, kind, inn, kpp) VALUES ($1, $2, $3, $4, $5, $6)",
      [id, orgId, party.name, party.kind, party.inn, party.kpp],
    );
    return { id, ...party };
  });

  app.patch("/api/suppliers/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    const current = await db.query<{ name: string; kind: CompanyKind; inn: string; kpp: string }>(
      "SELECT name, kind, inn, kpp FROM suppliers WHERE organization_id = $1 AND id = $2",
      [orgId, id],
    );
    if (!current.rows[0]) throw new HttpError(404, "Поставщик не найден");
    const party = readParty(asObject(request.body), "Поставщик", current.rows[0]);
    await db.query(
      "UPDATE suppliers SET name = $1, kind = $2, inn = $3, kpp = $4 WHERE organization_id = $5 AND id = $6",
      [party.name, party.kind, party.inn, party.kpp, orgId, id],
    );
    return { id, ...party };
  });

  app.delete("/api/suppliers/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteSupplier(q, orgId, id));
  });

  app.delete("/api/customers/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteCustomer(q, orgId, id));
  });

  app.delete("/api/warehouses/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteWarehouse(q, orgId, id));
  });

  app.delete("/api/locations/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteLocation(q, orgId, id));
  });

  app.get("/api/warehouses", async (request) => {
    const rows = await db.query(
      "SELECT id, name, type, quantity_accounting FROM warehouses WHERE organization_id = $1 ORDER BY name",
      [orgId],
    );
    const user = actor(request);
    if (user.role === "fulfillment") return { warehouses: rows.rows.filter((row) => row.id === user.warehouseId) };
    return { warehouses: rows.rows };
  });

  app.post("/api/warehouses", async (request) => {
    const body = asObject(request.body);
    const type = requiredString(body.type, "Тип склада");
    if (type !== "own" && type !== "fulfillment") throw new HttpError(400, "Можно создать свой склад или фулфилмент");
    const id = randomUUID();
    await db.tx(async (q) => {
      await q.query("INSERT INTO warehouses (id, organization_id, name, type) VALUES ($1, $2, $3, $4)", [
        id,
        orgId,
        requiredString(body.name, "Название"),
        type,
      ]);
      if (type === "own") {
        const zones = [
          ["ПРИЕМ", "receiving"],
          ["ОТГР", "shipping"],
          ["СБОР", "assembly"],
          ["ХРАН", "storage"],
        ] as const;
        const suffix = id.slice(0, 8);
        for (const [code, kind] of zones) {
          await q.query(
            "INSERT INTO locations (id, warehouse_id, code, barcode, kind) VALUES ($1, $2, $3, $4, $5)",
            [randomUUID(), id, code, `LOC-${kind.slice(0, 3).toUpperCase()}-${suffix}`, kind],
          );
        }
      }
    });
    return { id };
  });

  app.patch("/api/warehouses/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    const body = asObject(request.body);
    if (typeof body.quantityAccounting !== "boolean") throw new HttpError(400, "Укажите количественный учёт");
    const found = await db.query<{ type: string }>("SELECT type FROM warehouses WHERE organization_id = $1 AND id = $2", [orgId, id]);
    if (!found.rows[0]) throw new HttpError(404, "Склад не найден");
    if (found.rows[0].type !== "own") throw new HttpError(400, "Количественный учёт настраивается на своём складе");
    await db.query("UPDATE warehouses SET quantity_accounting = $1 WHERE organization_id = $2 AND id = $3", [
      body.quantityAccounting,
      orgId,
      id,
    ]);
    return { id, quantityAccounting: body.quantityAccounting };
  });

  app.get("/api/locations", async (request) => {
    const warehouseId = (request.query as { warehouseId?: string }).warehouseId;
    const rows = warehouseId
      ? await db.query("SELECT id, warehouse_id, code, barcode, kind FROM locations WHERE warehouse_id = $1 ORDER BY code", [warehouseId])
      : await db.query(
          `SELECT l.id, l.warehouse_id, l.code, l.barcode, l.kind
           FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
           WHERE w.organization_id = $1 ORDER BY l.code`,
          [orgId],
        );
    return { locations: rows.rows };
  });

  app.post("/api/locations", async (request) => {
    const body = asObject(request.body);
    const warehouseId = requiredString(body.warehouseId, "Склад");
    const warehouse = await db.query("SELECT id, type FROM warehouses WHERE organization_id = $1 AND id = $2", [orgId, warehouseId]);
    if (!warehouse.rows[0]) throw new HttpError(404, "Склад не найден");
    if (warehouse.rows[0].type !== "own") throw new HttpError(400, "Ячейки есть только на своём складе");
    const id = randomUUID();
    const kind = requiredString(body.kind, "Тип ячейки");
    if (!["receiving", "storage", "shipping", "assembly"].includes(kind)) throw new HttpError(400, "Неизвестный тип ячейки");
    await db.query("INSERT INTO locations (id, warehouse_id, code, barcode, kind) VALUES ($1, $2, $3, $4, $5)", [
      id,
      warehouseId,
      requiredString(body.code, "Код"),
      requiredString(body.barcode, "Штрихкод"),
      kind,
    ]);
    return { id };
  });

  app.get("/api/balances", async (request) => {
    const state = await loadState(db, orgId, false);
    const items = await db.query<{ id: string; sku: string; name: string }>("SELECT id, sku, name FROM items WHERE organization_id = $1", [orgId]);
    const warehouses = await db.query<{ id: string; name: string; type: string }>("SELECT id, name, type FROM warehouses WHERE organization_id = $1", [orgId]);
    const locations = await db.query<{ id: string; code: string }>(
      `SELECT l.id, l.code FROM locations l JOIN warehouses w ON w.id = l.warehouse_id WHERE w.organization_id = $1`,
      [orgId],
    );
    const itemName = new Map(items.rows.map((item) => [item.id, item]));
    const warehouseName = new Map(warehouses.rows.map((warehouse) => [warehouse.id, warehouse]));
    const locationName = new Map(locations.rows.map((location) => [location.id, location.code]));
    const rows = state.balances
      .filter((balance) => balance.onHand !== 0 || balance.reserved !== 0 || balance.defect !== 0)
      .map((balance) => {
        const item = itemName.get(balance.itemId);
        const warehouse = warehouseName.get(balance.warehouseId);
        return {
          ...balance,
          sku: item?.sku ?? "",
          itemName: item?.name ?? "",
          warehouseName: warehouse?.name ?? "",
          warehouseType: warehouse?.type ?? "",
          locationCode: balance.locationId ? locationName.get(balance.locationId) ?? "" : "",
          available: balance.onHand - balance.reserved - balance.defect,
        };
      });
    const fbs = items.rows.map((item) => ({ itemId: item.id, sku: item.sku, itemName: item.name, available: fbsAvailable(state, item.id) }));
    const user = actor(request);
    if (user.role === "fulfillment") {
      return { rows: rows.filter((row) => row.warehouseId === user.warehouseId), fbs: [] };
    }
    return { rows, fbs };
  });

  app.get("/api/documents", async (request) => {
    const type = (request.query as { type?: string }).type;
    const listed = await listDocuments(db, orgId, type || undefined);
    const user = actor(request);
    if (user.role !== "fulfillment") return listed;
    return {
      documents: listed.documents.filter((doc) => doc.payload.toWarehouseId === user.warehouseId),
    };
  });

  app.post("/api/documents", async (request) => {
    const body = asObject(request.body);
    const basisId = typeof body.basisDocumentId === "string" && body.basisDocumentId ? body.basisDocumentId : null;
    if (basisId) await getDocument(db, orgId, basisId);
    return db.tx((q) => createDraft(q, orgId, requiredString(body.type, "Журнал"), body, actor(request).id, basisId));
  });

  app.get("/api/documents/:id", async (request) => {
    const doc = await getDocument(db, orgId, (request.params as { id: string }).id);
    const user = actor(request);
    if (user.role === "fulfillment" && doc.payload.toWarehouseId !== user.warehouseId) {
      throw new HttpError(403, "Чужой документ");
    }
    return doc;
  });

  app.patch("/api/documents/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => updateDraft(q, orgId, id, asObject(request.body)));
  });

  app.post("/api/documents/:id/post", async (request) => {
    const id = (request.params as { id: string }).id;
    return announce(await db.tx((q) => postDraft(q, orgId, id)));
  });

  app.post("/api/documents/:id/unpost", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => unpostDocument(q, orgId, id));
  });

  app.get("/api/documents/:id/links", async (request) => {
    const id = (request.params as { id: string }).id;
    return documentLinks(db, orgId, id);
  });

  app.delete("/api/documents/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deleteDocument(q, orgId, id));
  });

  app.post("/api/documents/:id/derive", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx((q) => deriveDraft(q, orgId, id, actor(request).id));
  });

  app.post("/api/documents/receipt", async (request) => {
    const body = asObject(request.body);
    const warehouseId = requiredString(body.warehouseId, "Склад");
    const lines = arrayOf(body.lines);
    const saved = await db.tx(async (q) => {
      const receiving = await receivingLocation(q, warehouseId);
      const tracked = await warehouseTracksQuantity(q, warehouseId);
      const commandLines = [];
      const taskSpecs = [];
      for (const raw of lines) {
        const line = asObject(raw);
        const item = await ownItem(q, orgId, requiredString(line.itemId, "Товар"));
        const qty = requiredInt(line.qty, "Количество", true);
        const defectQty = line.defectQty === undefined ? 0 : requiredInt(line.defectQty, "Брак", true);
        const markingCodes = stringList(line.markingCodes);
        if (item.requires_marking && markingCodes.length !== qty + defectQty) {
          throw new HttpError(400, "Для маркированного товара нужен код на каждую штуку");
        }
        commandLines.push({ itemId: item.id, qty, defectQty, markingCodes: item.requires_marking ? markingCodes : undefined });
        const target = typeof line.targetLocationId === "string" && line.targetLocationId
          ? await ownLocation(q, line.targetLocationId, warehouseId)
          : null;
        taskSpecs.push({
          item,
          qty: qty + defectQty,
          barcodes: await scanBarcodes(q, item.id, item.barcode),
          target: target ? { id: target.id, barcode: target.barcode } : null,
        });
      }
      const saved = await saveDocument(q, orgId, {
        type: "receipt",
        status: "posted",
        responsibleUserId: actor(request).id,
        payload: { supplierId: body.supplierId ?? null, warehouseId, lines: commandLines },
        command: tracked ? { type: "receipt", warehouseId, locationId: receiving.id, lines: commandLines } : null,
      });
      const taskId = taskSpecs.length ? await createReceiptTask(q, orgId, saved.id, receiving, tracked, taskSpecs) : null;
      return { ...saved, taskId };
    });
    return announce(saved);
  });

  app.post("/api/documents/placement", async (request) => {
    const body = asObject(request.body);
    const warehouseId = requiredString(body.warehouseId, "Склад");
    const lines = arrayOf(body.lines).map((raw) => {
      const line = asObject(raw);
      return {
        itemId: requiredString(line.itemId, "Товар"),
        fromLocationId: requiredString(line.fromLocationId, "Откуда"),
        toLocationId: requiredString(line.toLocationId, "Куда"),
        qty: requiredInt(line.qty, "Количество"),
      };
    });
    return db.tx(async (q) => {
      for (const line of lines) {
        await ownLocation(q, line.fromLocationId, warehouseId);
        await ownLocation(q, line.toLocationId, warehouseId);
      }
      return saveDocument(q, orgId, {
        type: "placement",
        status: "posted",
        responsibleUserId: actor(request).id,
        payload: { warehouseId, lines },
        command: { type: "placement", warehouseId, lines },
      });
    });
  });

  app.post("/api/documents/transfer", async (request) => {
    const body = asObject(request.body);
    const fromWarehouseId = requiredString(body.fromWarehouseId, "Склад отправления");
    const toWarehouseId = requiredString(body.toWarehouseId, "Склад назначения");
    const lines = arrayOf(body.lines).map((raw) => {
      const line = asObject(raw);
      return {
        itemId: requiredString(line.itemId, "Товар"),
        locationId: requiredString(line.locationId, "Ячейка"),
        qty: requiredInt(line.qty, "Количество"),
      };
    });
    return announce(await db.tx(async (q) => {
      for (const line of lines) await ownLocation(q, line.locationId, fromWarehouseId);
      return shipToExternal(q, orgId, {
        fromWarehouseId,
        toWarehouseId,
        lines,
        externalRef: typeof body.externalRef === "string" ? body.externalRef : undefined,
        consumeReservation: false,
        responsibleUserId: actor(request).id,
      });
    }));
  });

  app.post("/api/documents/:id/receive", async (request) => {
    const id = (request.params as { id: string }).id;
    const doc = await getDocument(db, orgId, id);
    await assertInbound(actor(request), doc.payload.toWarehouseId);
    return announce(await db.tx(async (q) => receiveTransfer(q, orgId, id, undefined, undefined, actor(request).id)));
  });

  app.post("/api/documents/shipment", async (request) => {
    const body = asObject(request.body);
    const warehouseId = requiredString(body.warehouseId, "Склад");
    const lines: { itemId: string; locationId: string; qty: number; markingCodes?: string[] }[] = [];
    for (const raw of arrayOf(body.lines)) {
      const line = asObject(raw);
      const item = await ownItem(db, orgId, requiredString(line.itemId, "Товар"));
      const qty = requiredInt(line.qty, "Количество");
      const markingCodes = stringList(line.markingCodes);
      if (item.requires_marking && markingCodes.length !== qty) throw new HttpError(400, "Нужен код маркировки на каждую штуку");
      lines.push({
        itemId: item.id,
        locationId: requiredString(line.locationId, "Ячейка"),
        qty,
        markingCodes: item.requires_marking ? markingCodes : undefined,
      });
    }
    return announce(await db.tx(async (q) => {
      for (const line of lines) await ownLocation(q, line.locationId, warehouseId);
      return saveDocument(q, orgId, {
        type: "sale",
        status: "posted",
        responsibleUserId: actor(request).id,
        payload: { warehouseId, lines },
        command: { type: "shipment", warehouseId, consumeReservation: false, lines },
      });
    }));
  });

  app.post("/api/documents/inventory", async (request) => {
    const body = asObject(request.body);
    const warehouseId = requiredString(body.warehouseId, "Склад");
    const lines = arrayOf(body.lines).map((raw) => {
      const line = asObject(raw);
      return {
        itemId: requiredString(line.itemId, "Товар"),
        locationId: requiredString(line.locationId, "Ячейка"),
        countedOnHand: requiredInt(line.countedOnHand, "Факт", true),
      };
    });
    return announce(await db.tx(async (q) => {
      for (const line of lines) await ownLocation(q, line.locationId, warehouseId);
      return saveDocument(q, orgId, {
        type: "inventory",
        status: "posted",
        responsibleUserId: actor(request).id,
        payload: { warehouseId, lines },
        command: { type: "inventory", warehouseId, lines },
      });
    }));
  });

  app.get("/api/tasks", async () => {
    const rows = await db.query(
      "SELECT id, type, status, action, payload, created_at FROM warehouse_tasks WHERE organization_id = $1 ORDER BY created_at DESC",
      [orgId],
    );
    return { tasks: rows.rows.map((row) => ({ ...row, payload: asJson(row.payload) })) };
  });

  app.post("/api/tasks/count", async (request) => {
    const body = asObject(request.body);
    const location = await ownLocation(db, requiredString(body.locationId, "Ячейка"));
    const item = await ownItem(db, orgId, requiredString(body.itemId, "Товар"));
    const state = await loadState(db, orgId, false);
    const current = state.balances.find((balance) => balance.locationId === location.id && balance.itemId === item.id);
    const taskId = await createTask(db, orgId, {
      type: "count",
      action: "inventory",
      payload: {
        lines: [{
          id: randomUUID(),
          itemId: item.id,
          sku: item.sku,
          itemName: item.name,
          barcode: item.barcode,
          barcodes: await scanBarcodes(db, item.id, item.barcode),
          locationId: location.id,
          locationBarcode: location.barcode,
          qty: current?.onHand ?? 0,
          confirmedQty: 0,
          requiresMarking: false,
        }],
      },
    });
    return { taskId };
  });

  app.post("/api/tasks/:id/confirm", async (request) => {
    const taskId = (request.params as { id: string }).id;
    const body = asObject(request.body);
    const clientOperationId = requiredString(body.clientOperationId, "Ключ операции");
    const scan = {
      lineId: requiredString(body.lineId, "Строка"),
      locationBarcode: requiredString(body.locationBarcode, "Ячейка"),
      itemBarcode: requiredString(body.itemBarcode, "Товар"),
      qty: requiredInt(body.qty, "Количество", true),
      markingCodes: stringList(body.markingCodes),
    };
    return db.tx(async (q) => {
      const existing = await q.query("SELECT response FROM operation_keys WHERE client_operation_id = $1", [clientOperationId]);
      if (existing.rows[0]) return asJson(existing.rows[0].response);
      const response = await confirmTask(q, orgId, taskId, scan, actor(request).id);
      await q.query(
        "INSERT INTO operation_keys (client_operation_id, organization_id, response) VALUES ($1, $2, $3::jsonb)",
        [clientOperationId, orgId, JSON.stringify(response)],
      );
      return response;
    });
  });

  app.post("/api/fulfillment/:warehouseId/snapshot", async (request) => {
    const warehouseId = (request.params as { warehouseId: string }).warehouseId;
    assertOwnFulfillment(actor(request), warehouseId);
    await assertWarehouse(db, orgId, warehouseId, "fulfillment");
    const body = asObject(request.body);
    await db.query(
      `INSERT INTO fulfillment_inbox (warehouse_id, payload) VALUES ($1, $2::jsonb)
       ON CONFLICT (warehouse_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`,
      [warehouseId, JSON.stringify({ lines: arrayOf(body.lines) })],
    );
    return { ok: true };
  });

  app.post("/api/fulfillment/:warehouseId/upload", async (request) => {
    const warehouseId = (request.params as { warehouseId: string }).warehouseId;
    assertOwnFulfillment(actor(request), warehouseId);
    await assertWarehouse(db, orgId, warehouseId, "fulfillment");
    const body = asObject(request.body);
    const lines = parseStockText(requiredString(body.text, "Файл"));
    return db.tx((q) => writeFulfillmentSync(q, orgId, warehouseId, `upload-${randomUUID()}`, lines, actor(request).id));
  });

  app.post("/api/fulfillment/:warehouseId/sync", async (request) => {
    const warehouseId = (request.params as { warehouseId: string }).warehouseId;
    assertOwnFulfillment(actor(request), warehouseId);
    await assertWarehouse(db, orgId, warehouseId, "fulfillment");
    const body = asObject(request.body);
    const externalId = requiredString(body.externalId, "Внешний номер");
    return db.tx(async (q) => {
      const duplicate = await q.query("SELECT id FROM documents WHERE organization_id = $1 AND external_id = $2", [orgId, externalId]);
      if (duplicate.rows[0]) return { id: duplicate.rows[0].id, replayed: true };
      const stored = await q.query("SELECT payload FROM fulfillment_inbox WHERE warehouse_id = $1", [warehouseId]);
      const source = body.lines ? { lines: arrayOf(body.lines) } : asJson<{ lines?: unknown[] }>(stored.rows[0]?.payload ?? { lines: [] });
      const lines: { itemId: string; onHand: number }[] = [];
      for (const raw of source.lines ?? []) {
        const line = asObject(raw);
        const sku = requiredString(line.sku, "SKU");
        const item = await q.query("SELECT id FROM items WHERE organization_id = $1 AND sku = $2", [orgId, sku]);
        if (!item.rows[0]) throw new HttpError(400, `Неизвестный SKU ${sku}`);
        lines.push({ itemId: item.rows[0].id, onHand: requiredInt(line.onHand, "Остаток", true) });
      }
      return saveDocument(q, orgId, {
        type: "fulfillment_sync",
        status: "posted",
        responsibleUserId: actor(request).id,
        externalId,
        payload: { warehouseId, lines },
        command: { type: "fulfillment_sync", warehouseId, lines },
      });
    });
  });

  app.post("/api/fulfillment/receipts", async (request) => {
    const body = asObject(request.body);
    const externalRef = requiredString(body.externalRef, "Внешний номер");
    const warehouseId = requiredString(body.warehouseId, "Фулфилмент");
    const status = requiredString(body.status, "Статус");
    if (status !== "pending" && status !== "accepted") throw new HttpError(400, "Статус приёмки: pending или accepted");
    assertOwnFulfillment(actor(request), warehouseId);
    await db.query(
      `INSERT INTO fulfillment_receipts (external_ref, warehouse_id, status) VALUES ($1, $2, $3)
       ON CONFLICT (external_ref) DO UPDATE SET status = EXCLUDED.status, warehouse_id = EXCLUDED.warehouse_id`,
      [externalRef, warehouseId, status],
    );
    return { ok: true };
  });

  app.post("/api/documents/:id/pull-receipt", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx(async (q) => {
      const doc = await q.query("SELECT payload, status FROM documents WHERE organization_id = $1 AND id = $2", [orgId, id]);
      const row = doc.rows[0] as { payload: unknown; status: string } | undefined;
      if (!row) throw new HttpError(404, "Документ не найден");
      if (row.status === "received") return { documentId: id, status: "received" };
      const payload = asJson<{ externalRef?: string }>(row.payload);
      if (!payload.externalRef) throw new HttpError(400, "У перемещения нет внешнего номера");
      const full = await getDocument(q, orgId, id);
      await assertInbound(actor(request), full.payload.toWarehouseId);
      const receipt = await q.query("SELECT status FROM fulfillment_receipts WHERE external_ref = $1", [payload.externalRef]);
      if (receipt.rows[0]?.status !== "accepted") return { documentId: id, status: "pending" };
      return receiveTransfer(q, orgId, id, undefined, undefined, actor(request).id);
    });
  });

  app.get("/api/marketplace/accounts", async () => {
    const rows = await db.query(
      `SELECT id, platform, name, enabled, mode, own_warehouse_id, fbo_warehouse_id, credentials
       FROM marketplace_accounts WHERE organization_id = $1
       ORDER BY CASE platform WHEN 'ozon' THEN 1 WHEN 'wildberries' THEN 2 ELSE 3 END`,
      [orgId],
    );
    return {
      accounts: rows.rows.map((row) => ({
        id: row.id,
        platform: row.platform,
        name: row.name,
        enabled: row.enabled,
        mode: row.mode,
        own_warehouse_id: row.own_warehouse_id,
        fbo_warehouse_id: row.fbo_warehouse_id,
        credentials: maskedCredentials(row.credentials),
      })),
    };
  });

  app.get("/api/admin/fulfillment-tokens", async () => {
    const rows = await db.query<{ id: string; name: string; api_token: string | null }>(
      "SELECT id, name, api_token FROM warehouses WHERE organization_id = $1 AND type = 'fulfillment' ORDER BY name",
      [orgId],
    );
    return {
      warehouses: rows.rows.map((row) => ({
        id: row.id,
        name: row.name,
        configured: Boolean(row.api_token),
        tokenMask: maskSecret(row.api_token),
      })),
    };
  });

  app.patch("/api/admin/fulfillment-tokens/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    const body = asObject(request.body);
    const apiToken = requiredString(body.apiToken, "Токен");
    if (apiToken.startsWith("••••")) throw new HttpError(400, "Введите новый токен");
    await assertWarehouse(db, orgId, id, "fulfillment");
    await db.query("UPDATE warehouses SET api_token = $1 WHERE id = $2 AND organization_id = $3", [apiToken, id, orgId]);
    return { id, configured: true, tokenMask: maskSecret(apiToken) };
  });

  app.get("/api/admin/notifications", async () => notificationSettings(db, orgId));

  app.post("/api/admin/notifications", async (request) =>
    saveNotificationSettings(db, orgId, asObject(request.body)),
  );

  app.post("/api/admin/notifications/test", async (request) => {
    const body = asObject(request.body);
    return sendNotificationTest(db, orgId, requiredString(body.channel, "Канал"));
  });

  app.post("/api/admin/notifications/telegram/sync", async () => syncTelegramChats(db, orgId));

  app.post("/api/admin/notifications/telegram/chats", async (request) =>
    addTelegramChat(db, orgId, asObject(request.body)),
  );

  app.patch("/api/admin/notifications/telegram/chats/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return updateTelegramChat(db, orgId, id, asObject(request.body));
  });

  app.delete("/api/admin/notifications/telegram/chats/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return deleteTelegramChat(db, orgId, id);
  });

  app.get("/api/employees", async () => listEmployees(db, orgId));

  app.post("/api/employees", async (request) => saveEmployee(db, orgId, null, asObject(request.body)));

  app.patch("/api/employees/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return saveEmployee(db, orgId, id, asObject(request.body));
  });

  app.delete("/api/employees/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    return removeEmployee(db, orgId, id);
  });

  // One-off: documents without an organization get the primary company (this tenant only).
  app.post("/api/admin/documents/assign-primary-company", async (request) => {
    if (actor(request).role !== "admin") throw new HttpError(403, "Только администратор");
    const p = await db.query<{ id: string }>("SELECT id FROM companies WHERE organization_id = $1 AND is_primary = true LIMIT 1", [orgId]);
    if (!p.rows[0]) throw new HttpError(400, "Нет основной организации");
    const before = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM documents WHERE organization_id = $1 AND company_id IS NULL", [orgId]);
    await db.query("UPDATE documents SET company_id = $1 WHERE organization_id = $2 AND company_id IS NULL", [p.rows[0].id, orgId]);
    return { updated: Number(before.rows[0]?.n ?? 0), companyId: p.rows[0].id };
  });

  app.get("/api/users", async () => {
    const rows = await db.query(
      "SELECT id, login, role, warehouse_id FROM users WHERE organization_id = $1 ORDER BY login",
      [orgId],
    );
    return { users: rows.rows };
  });

  app.post("/api/users", async (request) => {
    const body = asObject(request.body);
    const role = requiredString(body.role, "Роль");
    if (role !== "admin" && role !== "manager" && role !== "warehouse" && role !== "fulfillment") throw new HttpError(400, "Неизвестная роль");
    const warehouseId = typeof body.warehouseId === "string" && body.warehouseId ? body.warehouseId : null;
    if (role === "fulfillment") {
      if (!warehouseId) throw new HttpError(400, "Пользователь фулфилмента привязан к складу");
      await assertWarehouse(db, orgId, warehouseId, "fulfillment");
    }
    const id = randomUUID();
    await db.query(
      `INSERT INTO users (id, organization_id, login, password_hash, role, warehouse_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, orgId, requiredString(body.login, "Логин"), hashPassword(requiredString(body.password, "Пароль")), role, role === "fulfillment" ? warehouseId : null],
    );
    return { id, login: body.login, role };
  });

  // Admin sets a new password for a user; all that user's sessions are closed.
  app.put("/api/users/:id/password", async (request) => {
    if (actor(request).role !== "admin") throw new HttpError(403, "Только администратор");
    const id = (request.params as { id: string }).id;
    const password = requiredString(asObject(request.body).password, "Пароль");
    if (password.length < 8) throw new HttpError(400, "Пароль от 8 символов");
    const found = await db.query("SELECT id FROM users WHERE id = $1 AND organization_id = $2", [id, orgId]);
    if (!found.rows.length) throw new HttpError(404, "Пользователь не найден");
    await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hashPassword(password), id]);
    await db.query("DELETE FROM sessions WHERE user_id = $1", [id]);
    return { ok: true };
  });

  app.patch("/api/marketplace/accounts/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    const body = asObject(request.body);
    const account = await accountById(db, orgId, id);
    const enabled = body.enabled === undefined ? account.enabled : Boolean(body.enabled);
    const mode = body.mode === undefined ? account.mode : requiredString(body.mode, "Режим");
    if (mode !== "mock" && mode !== "live") throw new HttpError(400, "Режим: mock или live");
    const next = { ...account.credentials };
    if (body.credentials && typeof body.credentials === "object") {
      for (const [key, value] of Object.entries(body.credentials as Record<string, unknown>)) {
        if (typeof value !== "string" || !value.trim() || value.trim().startsWith("••••")) continue;
        next[key] = value.trim();
      }
    }
    await db.query("UPDATE marketplace_accounts SET enabled = $1, mode = $2, credentials = $3::jsonb WHERE id = $4", [
      enabled,
      mode,
      JSON.stringify(next),
      id,
    ]);
    return { id, enabled, mode, credentials: maskedCredentials(next) };
  });

  app.post("/api/marketplace/accounts/:id/inbox", async (request) => {
    const accountId = (request.params as { id: string }).id;
    const body = asObject(request.body);
    const externalId = requiredString(body.externalId, "Номер заказа");
    await accountById(db, orgId, accountId);
    const lines = arrayOf(body.lines).map((raw) => {
      const line = asObject(raw);
      return { sku: requiredString(line.sku, "SKU"), qty: requiredInt(line.qty, "Количество") };
    });
    await db.query(
      `INSERT INTO marketplace_inbox (id, account_id, external_id, payload) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (account_id, external_id) DO UPDATE SET payload = EXCLUDED.payload, consumed = false`,
      [randomUUID(), accountId, externalId, JSON.stringify({ lines })],
    );
    return { ok: true };
  });

  app.post("/api/marketplace/accounts/:id/import", async (request) => {
    const accountId = (request.params as { id: string }).id;
    const imported = await db.tx(async (q) => ({ orders: await importAccountOrders(q, orgId, accountId, actor(request).id) }));
    try {
      await notifyOrders(db, orgId, imported.orders);
    } catch (error) {
      console.error(error);
    }
    return imported;
  });

  app.post("/api/marketplace/accounts/:id/push", async (request) => {
    const accountId = (request.params as { id: string }).id;
    return db.tx(async (q) => pushAccountStock(q, orgId, accountId));
  });

  app.get("/api/wb/limits", async () => ({ categories: wbLimitsStatus() }));
  app.post("/api/wb/stocks/sync", async () => db.tx(async (q) => syncWbStocks(q, orgId)));
  const runFbs = (trigger = "manual") => { try { startFbsJob(db.tx.bind(db), orgId, null, trigger); } catch { /* already running */ } };
  const runWbDaily = (trigger = "manual") => { runFbs(trigger); return db.tx(async (q) => startWbDaily(q, orgId, () => db.tx(async (q2) => syncWbStocks(q2, orgId)), trigger))
    .catch(async (e) => { const run = await jobStarted("daily", trigger); await jobFinished(run, "daily", false, errText(e)); throw e; }); };
  app.get("/api/marketplace/fbs", async () => fbsStatus());
  app.post("/api/marketplace/fbs/settings", async (request) => {
    const b = (request.body ?? {}) as { startDate?: string; map?: Record<string, string> };
    const s = fbsSettings();
    if (b.startDate && /^\d{4}-\d{2}-\d{2}$/.test(b.startDate)) s.startDate = b.startDate;
    if (b.map) for (const [k, v] of Object.entries(b.map)) { if (v) s.map[k] = String(v); else delete s.map[k]; }
    saveFbsSettings(s);
    return fbsStatus();
  });
  app.post("/api/marketplace/fbs/sync", async () => { runFbs(); return fbsStatus(); });
  app.get("/api/history", async (request) => {
    const h = history();
    if (isUnlocked(readCookie(request.headers.cookie, "wms_session"))) return { ...h, daily: wbDailyState() };
    // \u0411\u0435\u0437 \u0440\u0430\u0437\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u043a\u0438 \u00ab\u0414\u0435\u043d\u0435\u0433\u00bb \u0441\u0443\u043c\u043c\u044b \u0438\u0437 \u043e\u0442\u0447\u0451\u0442\u043e\u0432 \u043e \u0440\u0435\u0430\u043b\u0438\u0437\u0430\u0446\u0438\u0438 \u0441\u043a\u0440\u044b\u0432\u0430\u044e\u0442\u0441\u044f, \u043e\u0441\u0442\u0430\u044e\u0442\u0441\u044f \u0442\u043e\u043b\u044c\u043a\u043e \u0448\u0442\u0443\u043a\u0438 \u0438 \u0434\u0430\u0442\u044b.
    const keep = new Set(["report", "from", "to", "sales", "returns"]);
    const weeks = { ...h.weeks, rows: (h.weeks.rows as Record<string, unknown>[]).map((w) => Object.fromEntries(Object.entries(w).filter(([k]) => keep.has(k)))) };
    return { ...h, weeks, moneyLocked: true, daily: wbDailyState() };
  });
  app.get("/api/ff-reconcile", async () => db.tx(async (q) => ffReconcile(q, orgId)));
  app.get("/api/ship-reconcile", async () => shipReconcile());
  // Инвентаризации ФФ: только admin/manager (см. auth.deny), без денег.
  app.get("/api/ff-inventory", async (request) => { const qs = (request.query ?? {}) as Record<string, string>; return { settings: inventorySettings(), list: inventoryList(qs) }; });
  app.get("/api/ff-inventory/settings", async () => inventorySettings());
  app.post("/api/ff-inventory/settings", async (request) => { if (actor(request).role !== "admin") throw new HttpError(403, "Только администратор"); return setInventorySettings(asObject(request.body ?? {})); });
  app.post("/api/ff-inventory/load", async () => trackJob("ff_inventory", () => loadFromApi(), "manual"));
  app.post("/api/ff-inventory/import", async (request) => importInventoryFile(asObject(request.body ?? {})));
  app.get("/api/ff-inventory/item", async (request) => db.tx((q) => inventoryDetail(q, orgId, String(((request.query ?? {}) as Record<string, string>).key ?? ""))));
  app.post("/api/ff-inventory/delete", async (request) => deleteInventory(String(asObject(request.body ?? {}).key ?? "")));
  app.post("/api/ff-inventory/draft", async (request) => db.tx((q) => inventoryDraft(q, orgId, String(asObject(request.body ?? {}).key ?? ""), actor(request).id)));
  app.get("/api/ff-inventory/xlsx", async (request, reply) => {
    const qs = (request.query ?? {}) as Record<string, string>;
    if (qs.key) {
      const d = await db.tx((q) => inventoryDetail(q, orgId, qs.key!));
      return sendXlsx(reply, `Инвентаризация ФФ ${d.inventory.number}.xlsx`, xlsx([{ name: "Инвентаризация", widths: [16, 16, 40, 12, 12, 12, 14, 14], rows: [
        ["Артикул", "Штрихкод", "Товар", "Учёт ФФ", "Факт", "Разница ФФ", "Наш учёт на дату", "Факт − наш"],
        ...d.rows.map((r) => [r.sku, r.barcode, r.name, r.expected ?? "", r.counted, r.diffFf ?? "", r.ours ?? "нет в базе", r.diffOurs ?? ""]),
      ] }]));
    }
    const l = inventoryList(qs);
    return sendXlsx(reply, "Инвентаризации ФФ.xlsx", xlsx([{ name: "Инвентаризации", widths: [14, 20, 10, 16, 10, 12, 12, 30], rows: [
      ["Номер", "Дата", "Источник", "Статус", "Строк", "Факт, шт", "Разница ФФ", "Комментарий"],
      ...l.map((i) => [i.number, i.date, i.source === "api" ? "API" : "Excel", i.status, i.lines, i.counted, i.diffFf, i.comment]),
    ] }]));
  });
  app.get("/api/ff-adjust", async () => db.tx(async (q) => ffAdjustState(q, orgId)));
  app.post("/api/ff-adjust/drafts", async (request) => db.tx(async (q) => createAdjustDrafts(q, orgId, actor(request).id)));
  app.post("/api/ff-adjust/post", async (request) => db.tx(async (q) => postAdjustDrafts(q, orgId, (asObject(request.body ?? {}).ids as string[] | undefined))));
  app.post("/api/ff-claims/prefill", async () => db.tx(async (q) => prefillFromShortages(q, orgId)));
  app.post("/api/ff-claims", async (request) => addClaim(asObject(request.body)));
  app.put("/api/ff-claims/:id", async (request) => updateClaim((request.params as { id: string }).id, asObject(request.body)));
  app.put("/api/ship-reconcile/map", async (req) => ({ map: saveMap(req.body as Record<string, string>) }));
  app.post("/api/ship-reconcile/warehouses", async () => { await db.tx(async (q) => startSupplyWarehouses(q, orgId)); return { ok: true }; });
  app.post("/api/history/ff-incomes", async () => startFfIncomes());
  app.post("/api/ff-import", async (request) => db.tx(async (q) => importFfHistory(q, orgId, actor(request).id)));
  app.get("/api/backup", async () => backupState());
  app.post("/api/backup", async () => { try { await trackJob("backup", async () => { const r = await runBackup(); if (r.last.error) throw new Error(r.last.error); return `${r.last.name}: ${r.last.verify}`; }, "manual"); } catch (e) { throw new HttpError(500, errText(e)); } return backupState(); });
  registerVideoRoutes(app, (request) => actor(request).role === "admin");
  app.get("/api/admin/monitor", async () => monitorState());
  app.post("/api/admin/monitor/run", async (request) => { if (actor(request).role !== "admin") throw new HttpError(403, "Только администратор"); const r = await runMonitor(db, orgId, startedAt); return { alerts: r.alerts }; });
  app.post("/api/backup/verify", async (request) => {
    const st = backupState(); const name = String(asObject(request.body ?? {}).name ?? st.list[0] ?? "");
    if (!st.list.includes(name)) throw new HttpError(404, "Копия не найдена");
    return trackJob("backup_verify", async () => { const v = await verifyBackup(joinPath(st.dir, name)); if (!v.ok) throw new Error(v.problems.join("; ")); return { name, ...v }; }, "manual", (v) => `${v.name}: ${v.summary}`);
  });
  app.get("/api/marking", async (request) => db.tx(async (q) => marking(q, orgId, String(((request.query ?? {}) as { itemId?: string }).itemId ?? ""))));
  app.post("/api/marking/import", async (request) => db.tx(async (q) => importCodes(q, orgId, asObject(request.body))));
  app.post("/api/marking/status", async (request) => db.tx(async (q) => setStatus(q, orgId, asObject(request.body))));
  // Честный знак: настройки и вход — только администратор (/api/admin закрыт для менеджера в deny())
  app.get("/api/admin/cz", async () => czPublic());
  app.post("/api/admin/cz", async (request) => setCzSettings(asObject(request.body)));
  app.post("/api/admin/cz/auth-key", async () => czAuthKey());
  app.post("/api/admin/cz/signin", async (request) => czSignIn(asObject(request.body)));
  app.post("/api/marking/cz/check", async (request) => czCheckCodes(Array.isArray(asObject(request.body).codes) ? (asObject(request.body).codes as unknown[]).map(String) : []));
  app.post("/api/marking/import-file", { bodyLimit: 15_000_000 }, async (request) => db.tx(async (q) => importCodesFile(q, orgId, asObject(request.body))));
  app.get("/api/marking/fbs", async (request) => db.tx(async (q) => fbsCodes(q, orgId, ((request.query ?? {}) as { orderId?: string }).orderId)));
  app.post("/api/marking/fbs/:orderId", async (request) => db.tx(async (q) => bindFbsCodes(q, orgId, (request.params as { orderId: string }).orderId, asObject(request.body))));
  app.delete("/api/marking/fbs-code", async (request) => db.tx(async (q) => unbindFbsCode(q, orgId, String(((request.query ?? {}) as { code?: string }).code ?? ""))));
  app.get("/api/money", async (request) => { const qs = (request.query ?? {}) as { from?: string; to?: string }; return db.tx(async (q) => money(q, orgId, String(qs.from ?? ""), String(qs.to ?? ""))); });
  app.post("/api/money/expenses", async (request) => addExpense(asObject(request.body)));
  app.post("/api/money/expenses/:id/delete", async (request) => deleteExpense((request.params as { id: string }).id));
  app.post("/api/money/cost", async (request) => setCostPrice(asObject(request.body)));
  app.get("/api/dashboard", async (request) => { const qs = (request.query ?? {}) as { from?: string; to?: string }; return db.tx(async (q) => dashboard(q, orgId, String(qs.from ?? ""), String(qs.to ?? ""))); });
  app.get("/api/dashboard/settings", async () => dashSettings());
  app.post("/api/dashboard/settings", async (request) => setDashSettings(asObject(request.body)));
  app.post("/api/dashboard/cost", async (request) => setCostPrice(asObject(request.body)));
  app.post("/api/dashboard/cost-import", { bodyLimit: 15_000_000 }, async (request) => db.tx(async (q) => importCosts(q, orgId, asObject(request.body))));
  app.get("/api/dashboard/xlsx", async (request, reply) => {
    const qs = (request.query ?? {}) as { from?: string; to?: string };
    const d = await db.tx(async (q) => dashboard(q, orgId, String(qs.from ?? ""), String(qs.to ?? "")));
    const nz = (v: number | null) => (v === null ? "нет себестоимости" : v);
    return sendXlsx(reply, `Дашборд ${ruDate(d.from)}-${ruDate(d.to)}.xlsx`, xlsx([
      { name: "Показатели", widths: [44, 16, 16, 14, 12, 40], rows: [["Показатель", `${ruDate(d.from)} — ${ruDate(d.to)}`, `${ruDate(d.prevFrom)} — ${ruDate(d.prevTo)}`, "Изменение", "Изм., %", "Примечание"],
        ...d.tiles.map((t) => [t.label, t.value === null ? (t.missing ?? "нет данных") : t.value, t.prev, t.delta, t.deltaPct, [t.sub, t.hint].filter(Boolean).join("; ")])] },
      { name: "По артикулам", widths: [14, 18, 40, 9, 9, 9, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 14, 10, 10], rows: [["nmId", "Артикул", "Товар", "Продано", "Возвраты", "Заказы", "Заказы, ₽", "Продажи, ₽", "Реализация", "К перечислению", "Логистика", "Хранение", "Комиссия", "Налог", "Себест. ед.", "Себестоимость", "Прибыль", "Маржа, %", "ROI, %"],
        ...d.items.map((x) => [x.nmId, x.sku, x.name, x.sold, x.returned, x.orders, x.ordersRub, x.sales, x.realization, x.payout, x.logistics, x.storage, x.commission, x.tax, x.costPrice, nz(x.cost), nz(x.profit), x.margin, x.roi])] },
      { name: "По дням", widths: [12, 14, 14, 14, 14], rows: [["Дата", "Продажи, ₽", "Реализация", "Прибыль", "Заказы, ₽"], ...d.byDay.map((x) => [ruDate(x.date), x.sales, x.realization, nz(x.profit), x.orders])] },
    ]));
  });
  app.post("/api/history/wb-daily", async () => { await runWbDaily(); return { ok: true }; });
  app.post("/api/history/ff-shipments", async () => { startFfShipments(); return { ok: true }; });
  app.post("/api/history/wb-supplies", async () => { await db.tx(async (q) => startWbSupplies(q, orgId)); return { ok: true }; });
  app.post("/api/history/wb-realization", async (request) => { const recent = Boolean((asObject(request.body ?? {}) as { recent?: unknown }).recent); await db.tx(async (q) => startWbRealization(q, orgId, recent)); return { ok: true }; });
  app.get("/api/ff/config", async () => ffConfig());
  app.post("/api/ff/config", async (request) => setFfConfig((request.body ?? {}) as { url?: string; token?: string }));
  app.post("/api/ff/stocks/sync", async () => trackJob("celicom_stocks", () => syncFfStocks(), "manual"));
  app.post("/api/wb/cards/sync", async () => db.tx(async (q) => syncWbCards(q, orgId)));
  app.get("/api/overview", async () => db.tx(async (q) => overview(q, orgId)));
  // Плитки «ФБО» и «В пути» на главной: те же данные WB, что в «Остатках по местам» и «Поставках WB».
  app.get("/api/home/wb-stock", async () => {
    const f = pathJoin(process.cwd(), "data", "wb-supplies.json");
    let sup = null;
    try { sup = fsExists(f) ? JSON.parse(fsRead(f, "utf8")) : null; } catch { sup = null; }
    const daily = jobs.daily;
    return {
      ...homeWbStock(wbSnapshot(), sup),
      refreshing: Boolean(daily?.running),
      progress: daily?.running ? daily.progress : "",
      refreshError: !daily?.running && daily?.error ? daily.error : "",
    };
  });

  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const sendXlsx = (reply: FastifyReply, name: string, data: Buffer) => reply.header("content-type", XLSX)
    .header("content-disposition", `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`).send(data);
  const planOf = async (request: FastifyRequest) => {
    const qs = (request.query ?? {}) as Record<string, string>;
    const ov = await db.tx(async (q) => overview(q, orgId));
    const items = (ov.rows as Record<string, unknown>[]).filter((r) => r.nmId).map((r) => ({ nmId: String(r.nmId), sku: String(r.sku ?? ""), name: String(r.name ?? ""),
      own: Number(r.own) || 0, ff: Number(r.ffApi) || Number(r.fulfillment) || 0, itemId: r.itemId ? String(r.itemId) : null }));
    const iso = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    return supplyPlan({ ...loadPlanData(), items, today: new Date().toISOString().slice(0, 10), days: Number(qs.days) || 30, target: Number(qs.target) || 30,
      from: iso(qs.from), to: iso(qs.to), excludeOos: qs.oos !== "0" });
  };
  app.get("/api/supply-plan", async (request) => planOf(request));
  app.get("/api/supply-plan/suggest", async () => suggestPeriod(loadPlanData().sales, new Date().toISOString().slice(0, 10)));
  const orderOf = async (request: FastifyRequest) => {
    const qs = (request.query ?? {}) as Record<string, string>;
    const ov = await db.tx(async (q) => overview(q, orgId));
    const items = (ov.rows as Record<string, unknown>[]).filter((r) => r.nmId).map((r) => ({ nmId: String(r.nmId), sku: String(r.sku ?? ""), name: String(r.name ?? ""),
      own: Number(r.own) || 0, ff: Number(r.ffApi) || Number(r.fulfillment) || 0, itemId: r.itemId ? String(r.itemId) : null }));
    return orderPlan({ ...loadPlanData(), items, today: new Date().toISOString().slice(0, 10), months: Number(qs.months) || 3, cover: Number(String(qs.cover ?? "").replace(",", ".")) || 1.5 });
  };
  app.get("/api/order-plan", async (request) => orderOf(request));
  app.get("/api/order-plan/xlsx", async (request, reply) => {
    const p = await orderOf(request);
    const today = new Date().toISOString().slice(0, 10);
    return sendXlsx(reply, `Заказ поставщику ${ruDate(today)}.xlsx`, xlsx([{ name: "Заказ поставщику", widths: [16, 40, 12, ...p.periods.map(() => 10), 12, 10, 10, 10, 10, 10, 12, 12, 14], rows: [
      ["Артикул", "Наименование", "nmId", ...p.periods.map((m) => monthRu(m.month) + (m.used ? "" : " (не учт.)")), "Средн./мес, шт", "Тренд, %", "WB, шт", "В пути, шт", "ФФ, шт", "НВРСК, шт", "Всего, шт", "Запас, мес", "Заказать, шт"],
      ...p.rows.map((r) => [r.sku, r.name, r.nmId, ...r.months.map((m) => m.sold), r.avg, r.trend ?? "", r.wb, r.transit, r.ff, r.own, r.stock, r.coverMonths ?? "", r.need]),
      [], [`Средние продажи за ${p.months} мес., целевой запас ${String(p.cover).replace(".", ",")} мес. Сформировано ${ruDate(today)}`]] }]));
  });
  const accOf = async (request: FastifyRequest) => {
    const qs = (request.query ?? {}) as Record<string, string>;
    const skus = new Map((await db.tx(async (q) => (await q.query<{ barcode: string; sku: string }>("SELECT barcode, sku FROM items WHERE organization_id = $1", [orgId])).rows)).map((r) => [String(r.barcode), r.sku]));
    return loadAcceptance({ from: qs.from || undefined, to: qs.to || undefined, channel: qs.channel === "ff" || qs.channel === "own" ? qs.channel : undefined }, skus);
  };
  app.get("/api/acceptance", async (request) => accOf(request));
  app.get("/api/acceptance/xlsx", async (request, reply) => {
    const a = await accOf(request);
    const ch = (c: string) => (c === "ff" ? "ФФ" : "Свои");
    const basis: Record<string, string> = { ff: "документы ФФ", sheet: "таблица «Отгрузки»", plan: "план поставки WB" };
    return sendXlsx(reply, `Приёмка WB ${ruDate(new Date().toISOString().slice(0, 10))}.xlsx`, xlsx([
      { name: "Поставки", widths: [16, 12, 22, 8, 18, 12, 12, 14, 10], rows: [["Поставка", "Дата", "Склад WB", "Канал", "Отгружено по", "Отгружено, шт", "Принято, шт", "Расхождение, шт", "Статус"],
        ...a.rows.map((r) => [r.supplyId, ruDate(r.date), r.warehouse, ch(r.channel), basis[r.basis], r.shipped, r.accepted, r.diff, r.noData ? "нет данных приёмки WB" : r.done ? "принята" : "в процессе"])] },
      { name: "Строки", widths: [16, 12, 18, 22, 14, 12, 12, 14], rows: [["Поставка", "Дата", "Склад WB", "Артикул", "Штрихкод", "Отгружено, шт", "Принято, шт", "Расхождение, шт"],
        ...a.rows.filter((r) => r.done).flatMap((r) => r.lines.filter((l) => l.diff !== 0).map((l) => [r.supplyId, ruDate(r.date), r.warehouse, l.sku, l.barcode, l.shipped, l.accepted, l.diff]))] },
      { name: "Недостачи по товарам", widths: [22, 16, 14, 12, 14, 12], rows: [["Артикул", "Штрихкод", "Отгружено, шт", "Принято, шт", "Недостача, шт", "Поставок"], ...a.items.map((i) => [i.sku, i.barcode, i.shipped, i.accepted, i.diff, i.supplies])] },
    ]));
  });
  app.get("/api/ff-act", async () => db.tx(async (q) => ffAct(q, orgId)));
  app.get("/api/ff-act/xlsx", async (_request, reply) => {
    const a = await db.tx(async (q) => ffAct(q, orgId));
    const rows: (string | number)[][] = [
      [`Акт расхождений № ${a.number} от ${ruDate(a.date)}`], [],
      ["Организация:", `${a.company.name}, ИНН ${a.company.inn}${a.company.kpp ? ", КПП " + a.company.kpp : ""}`],
      ["Контрагент:", a.counterparty], ["Склад:", a.warehouse], [],
      ["№", "Артикул", "Наименование", "Ожидалось, шт", "Фактически, шт", "Расхождение, шт", "Основание"],
      ...a.rows.map((r, i) => [i + 1, r.sku, r.name, r.expected, r.actual, r.diff, r.reason]),
      ["", "Итого", "", a.totals.expected, a.totals.actual, a.totals.diff, ""], [],
      [`От ${a.company.name}:`, "", "_______________ / _______________ /"], [`От ${a.counterparty}:`, "", "_______________ / _______________ /"], ["Дата:", "", "«____» ____________ 20___ г."],
    ];
    return sendXlsx(reply, `Акт расхождений ФФ ${ruDate(a.date)}.xlsx`, xlsx([{ name: "Акт", rows, widths: [6, 18, 42, 14, 14, 16, 30] }]));
  });
  app.get("/api/supply-plan/xlsx", async (request, reply) => {
    const p = await planOf(request);
    const head = [`Планирование поставок WB: продажи ${ruDate(p.from)}–${ruDate(p.to)} (${p.days} дн.), целевой запас ${p.target} дн.${p.stockEstimated || p.salesEstimated ? "; продажи/остаток по складам — оценка по долям поставок за 180 дней" : ""}`];
    return sendXlsx(reply, `План поставок ${ruDate(p.to)}.xlsx`, xlsx([
      { name: "План поставок", rows: [PLAN_HEAD, ...p.rows.map(planRow), [], head], widths: [16, 40, 12, 24, 12, 10, 12, 10, 10, 14, 10, 12, 12] },
      { name: "По товарам", rows: [["Артикул", "Наименование", "nmId", "Рекомендуется всего, шт", "Остаток ФФ, шт", "Остаток НВРСК, шт"], ...p.items.map((x) => [x.sku, x.name, x.nmId, x.need, x.ff, x.own])], widths: [16, 40, 12, 14, 12, 12] },
    ]));
  });

  app.get("/api/marketplace/orders", async () => {
    const rows = await db.query(
      `SELECT o.id, o.account_id, o.external_id, o.status, o.created_at, a.platform
       FROM marketplace_orders o JOIN marketplace_accounts a ON a.id = o.account_id
       WHERE o.organization_id = $1 ORDER BY o.created_at DESC`,
      [orgId],
    );
    return { orders: rows.rows };
  });

  app.post("/api/marketplace/orders/:id/cancel", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx(async (q) => cancelOrder(q, orgId, id, actor(request).id));
  });

  app.post("/api/marketplace/orders/:id/ship", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx(async (q) => shipOrderFromWeb(q, orgId, id, actor(request).id, marksOf(request.body)));
  });

  app.get("/api/fbo-supplies", async () => {
    const rows = await db.query(
      `SELECT s.id, s.account_id, s.status, s.created_at, a.platform
       FROM fbo_supplies s JOIN marketplace_accounts a ON a.id = s.account_id
       WHERE s.organization_id = $1 ORDER BY s.created_at DESC`,
      [orgId],
    );
    return { supplies: rows.rows };
  });

  app.post("/api/marketplace/accounts/:id/fbo-supplies", async (request) => {
    const accountId = (request.params as { id: string }).id;
    const body = asObject(request.body);
    const lines = arrayOf(body.lines).map((raw) => {
      const line = asObject(raw);
      return { itemId: requiredString(line.itemId, "Товар"), qty: requiredInt(line.qty, "Количество") };
    });
    return db.tx(async (q) => createFboSupply(q, orgId, accountId, lines, actor(request).id));
  });

  app.post("/api/fbo-supplies/:id/ship", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx(async (q) => shipFboSupplyFromWeb(q, orgId, id, actor(request).id, marksOf(request.body)));
  });

  app.post("/api/fbo-supplies/:id/cancel", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx(async (q) => cancelFboSupply(q, orgId, id, actor(request).id));
  });

  app.post("/api/fbo-supplies/:id/receive", async (request) => {
    const id = (request.params as { id: string }).id;
    return db.tx(async (q) => receiveFboSupply(q, orgId, id));
  });

  app.get("/api/tracker", async (request) => {
    const query = request.query as { kind?: string; status?: string };
    const rows = await db.query(
      `SELECT id, title, description, kind, status, created_at
       FROM tracker_items
       WHERE organization_id = $1
         AND ($2::text IS NULL OR kind = $2)
         AND ($3::text IS NULL OR status = $3)
       ORDER BY created_at DESC`,
      [orgId, query.kind || null, query.status || null],
    );
    return { items: rows.rows };
  });

  app.post("/api/tracker", async (request) => {
    const body = asObject(request.body);
    const kind = requiredString(body.kind, "Тип");
    if (kind !== "backlog" && kind !== "bug") throw new HttpError(400, "Тип: backlog или bug");
    const id = randomUUID();
    await db.query(
      `INSERT INTO tracker_items (id, organization_id, title, description, kind, status)
       VALUES ($1, $2, $3, $4, $5, 'open')`,
      [id, orgId, requiredString(body.title, "Заголовок"), typeof body.description === "string" ? body.description.trim() : "", kind],
    );
    const created = await db.query("SELECT created_at FROM tracker_items WHERE id = $1", [id]);
    return { id, status: "open", createdAt: created.rows[0]?.created_at };
  });

  app.patch("/api/tracker/:id", async (request) => {
    const id = (request.params as { id: string }).id;
    const status = requiredString(asObject(request.body).status, "Статус");
    if (!["open", "in_progress", "done"].includes(status)) throw new HttpError(400, "Неизвестный статус");
    const updated = await db.query(
      "UPDATE tracker_items SET status = $1 WHERE organization_id = $2 AND id = $3",
      [status, orgId, id],
    );
    if (!updated.rowCount) throw new HttpError(404, "Запись не найдена");
    return { id, status };
  });

  if (db.dump) setBackupDumper(db.dump);
  if (!process.env.VITEST) { const stop = scheduleBackup(); app.addHook("onClose", async () => stop()); }
  if (!process.env.VITEST) { const t = scheduleFbs(() => runFbs("schedule")); app.addHook("onClose", async () => clearInterval(t)); }
  // Плановая загрузка WB с повторами при сбое (15, 30, 60 мин); каждая попытка — отдельная строка job_runs (trigger retry-N).
  const dailyAttempt = async (trigger: string) => { await runWbDaily(trigger); const err = await waitJob("daily"); if (err) throw new Error(err); };
  const dailyWithRetry = () => runWithRetry(dailyAttempt, {
    onRetry: (attempt, error, delayMin) => logWarn("wb_daily_retry", { attempt, error, delayMin }),
    onFinalFail: async (error, attempts) => { logError("wb_daily_failed", { attempts, error }); await alertDailyFailed(db, orgId, error, attempts).catch(() => {}); },
  });
  if (!process.env.VITEST) { const stop = scheduleMonitor(db, orgId, startedAt); app.addHook("onClose", async () => stop()); }
  if (!process.env.VITEST) { const timer = scheduleWbDaily(dailyWithRetry); app.addHook("onClose", async () => clearInterval(timer)); }
  return app;
}

async function assertWarehouse(db: Db, orgId: string, warehouseId: string, type: string) {
  const row = await db.query("SELECT type FROM warehouses WHERE organization_id = $1 AND id = $2", [orgId, warehouseId]);
  if (!row.rows[0]) throw new HttpError(404, "Склад не найден");
  if (row.rows[0].type !== type) throw new HttpError(400, "Неподходящий тип склада");
}

function arrayOf(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, "Нужна хотя бы одна строка");
  return value;
}

function stringList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, "Коды маркировки должны быть списком");
  return value.map((item, index) => requiredString(item, `Код ${index + 1}`));
}

function actor(request: unknown): SessionUser {
  const user = (request as { user?: SessionUser }).user;
  if (!user) throw new HttpError(401, "Нужно войти");
  return user;
}

function assertInbound(user: SessionUser, toWarehouseId: string | null): void {
  if (user.role === "admin") return;
  if (user.role === "warehouse") throw new HttpError(403, "Приёмку фулфилмента подтверждает оператор");
  if (!toWarehouseId || user.warehouseId !== toWarehouseId) throw new HttpError(403, "Можно подтверждать только свой фулфилмент");
}

function maskedCredentials(raw: unknown): Record<string, string> {
  const source = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as Record<string, string>;
  const masked: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && value) masked[key] = maskSecret(value);
  }
  return masked;
}

function parseStockText(text: string): { sku: string; onHand: number }[] {
  const rows = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^sku\b/i.test(line)) continue;
    const [sku, qty] = line.split(/[,;\t]/).map((part) => part.trim());
    if (!sku || qty === undefined) throw new HttpError(400, "В строке файла нужны SKU и количество");
    rows.push({ sku, onHand: requiredInt(Number(qty), "Количество", true) });
  }
  if (rows.length === 0) throw new HttpError(400, "В файле нет строк");
  return rows;
}

async function writeFulfillmentSync(
  q: Queryable,
  orgId: string,
  warehouseId: string,
  externalId: string,
  rawLines: { sku: string; onHand: number }[],
  userId?: string | null,
) {
  const duplicate = await q.query("SELECT id FROM documents WHERE organization_id = $1 AND external_id = $2", [orgId, externalId]);
  if (duplicate.rows[0]) return { id: duplicate.rows[0].id, replayed: true };
  const lines = [];
  for (const line of rawLines) {
    const item = await q.query("SELECT id FROM items WHERE organization_id = $1 AND sku = $2", [orgId, line.sku]);
    if (!item.rows[0]) throw new HttpError(400, `Неизвестный SKU ${line.sku}`);
    lines.push({ itemId: item.rows[0].id, onHand: line.onHand });
  }
  return saveDocument(q, orgId, {
    type: "fulfillment_sync",
    status: "posted",
    responsibleUserId: userId,
    externalId,
    payload: { warehouseId, lines },
    command: { type: "fulfillment_sync", warehouseId, lines },
  });
}
