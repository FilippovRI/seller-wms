import { BASE } from "./base.js";
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { parseMenus } from "./menus.js";

export type Role = "admin" | "manager" | "warehouse" | "fulfillment";

export interface SessionUser {
  id: string;
  organizationId: string;
  login: string;
  role: Role;
  warehouseId: string | null;
  guideCompleted: boolean;
  menus: string[] | null;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const next = scryptSync(password, salt, 32);
  const prev = Buffer.from(hash, "hex");
  if (next.length !== prev.length) return false;
  return timingSafeEqual(next, prev);
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export function sessionCookie(token: string, maxAge = 60 * 60 * 24 * 14): string {
  return `wms_session=${token}; HttpOnly; Path=${BASE}; SameSite=Lax; Max-Age=${maxAge}`;
}

export async function openSession(q: Queryable, userId: string): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await q.query("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '14 days')", [
    randomUUID(),
    userId,
    tokenHash(token),
  ]);
  return token;
}

export async function userByToken(q: Queryable, token: string): Promise<SessionUser | null> {
  const rows = await q.query<{
    id: string;
    organization_id: string;
    login: string;
    role: Role;
    warehouse_id: string | null;
    guide_completed: boolean;
  }>(
    `SELECT u.id, u.organization_id, u.login, u.role, u.warehouse_id, u.guide_completed
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash(token)],
  );
  const row = rows.rows[0];
  if (!row) return null;
  const linked = await q.query<{ menus: string }>("SELECT menus FROM warehouse_employees WHERE user_id = $1", [row.id]);
  return {
    id: row.id,
    organizationId: row.organization_id,
    login: row.login,
    role: row.role,
    warehouseId: row.warehouse_id,
    guideCompleted: Boolean(row.guide_completed),
    menus: linked.rows[0] ? parseMenus(linked.rows[0].menus) : null,
  };
}

export async function closeSession(q: Queryable, token: string): Promise<void> {
  await q.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash(token)]);
}

const readDirectories = ["/api/items", "/api/suppliers", "/api/warehouses", "/api/locations", "/api/customers", "/api/companies", "/api/employees", "/api/supplier-products", "/api/marketplace-products"];

export function managerMoney(path: string): boolean {
  return path === "/api/money" || path.startsWith("/api/money/") || path.startsWith("/api/money-lock")
    || path === "/api/history/wb-realization" || path.startsWith("/api/backup") || path.startsWith("/api/marketplace/accounts")
    || path.startsWith("/api/wb/limits");
}

export function deny(user: SessionUser, method: string, path: string): string | null {
  if (path === "/api/session" || path === "/api/logout") return null;
  if (path === "/api/guide/complete" && method === "POST") return null;
  if (path === "/api/search" && method === "GET") return null;
  if (user.role === "admin") return null;
  if (path.startsWith("/api/ff-inventory") && user.role !== "manager") return "Недостаточно прав";
  // Финансовый дашборд — только администратор.
  if (path === "/api/dashboard" || path.startsWith("/api/dashboard/")) return "Недостаточно прав";
  const settingsWrite = method !== "GET" && (path.startsWith("/api/companies") || /\/settings$/.test(path));
  // Менеджер: всё, кроме настроек, пользователей и токенов.
  if (user.role === "manager") {
    // Деньги, взаиморасчёты, токены и бэкапы менеджеру закрыты.
    if (managerMoney(path)) return "\u041d\u0435\u0434\u043e\u0441\u0442\u0430\u0442\u043e\u0447\u043d\u043e \u043f\u0440\u0430\u0432";
    if (path.startsWith("/api/users") || path.startsWith("/api/admin") || settingsWrite) return "\u041d\u0435\u0434\u043e\u0441\u0442\u0430\u0442\u043e\u0447\u043d\u043e \u043f\u0440\u0430\u0432";
    return null;
  }
  if (path.startsWith("/api/users") || path.startsWith("/api/tracker") || path.startsWith("/api/marketplace") || path.startsWith("/api/admin") || path.startsWith("/api/fbo-supplies")) {
    return "Недостаточно прав";
  }
  if (user.role === "warehouse") {
    if (path.startsWith("/api/money") || settingsWrite) return "\u041d\u0435\u0434\u043e\u0441\u0442\u0430\u0442\u043e\u0447\u043d\u043e \u043f\u0440\u0430\u0432";
    if (method !== "GET" && readDirectories.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
      return "Справочники доступны кладовщику только для чтения";
    }
    if (path.startsWith("/api/fulfillment")) return "Кладовщик не загружает остаток фулфилмента";
    return null;
  }
  if (method === "GET" && (path === "/api/items" || path === "/api/warehouses" || path === "/api/balances" || path === "/api/documents")) return null;
  if (path.startsWith("/api/fulfillment")) return null;
  if (method === "POST" && /^\/api\/documents\/[^/]+\/(receive|pull-receipt)$/.test(path)) return null;
  if (method === "GET" && path.startsWith("/api/documents/")) return null;
  return "Недостаточно прав";
}

export function maskSecret(value: string | null | undefined): string {
  if (!value) return "";
  return `••••${value.slice(-4)}`;
}

export function sameSecret(left: string, right: string): boolean {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

export async function fulfillmentUserByToken(q: Queryable, orgId: string, token: string): Promise<SessionUser | null> {
  const rows = await q.query<{ id: string; api_token: string | null }>(
    "SELECT id, api_token FROM warehouses WHERE organization_id = $1 AND type = 'fulfillment'",
    [orgId],
  );
  const envToken = process.env.FULFILLMENT_API_TOKEN ?? "";
  for (const row of rows.rows) {
    const expected = row.api_token || envToken;
    if (expected && sameSecret(expected, token)) {
      return { id: row.id, organizationId: orgId, login: "api", role: "fulfillment", warehouseId: row.id, guideCompleted: true, menus: null };
    }
  }
  return null;
}

export function assertOwnFulfillment(user: SessionUser, warehouseId: string): void {
  if (user.role === "warehouse") throw new HttpError(403, "Кладовщик не загружает остаток фулфилмента");
  if (user.role === "fulfillment" && user.warehouseId !== warehouseId) {
    throw new HttpError(403, "Можно менять только свой фулфилмент");
  }
}
