import { randomBytes, randomUUID } from "node:crypto";
import type { Queryable } from "./db.js";
import { HttpError, requiredString } from "./http.js";
import { cleanMenus, parseMenus } from "./menus.js";

interface EmployeeRow {
  id: string;
  name: string;
  position: string;
  badge_code: string;
  user_id: string | null;
  menus: string;
  login: string | null;
}

function present(row: EmployeeRow) {
  return {
    id: row.id,
    name: row.name,
    position: row.position,
    badgeCode: row.badge_code,
    userId: row.user_id,
    login: row.login,
    menus: parseMenus(row.menus),
  };
}

async function readEmployee(q: Queryable, orgId: string, id: string) {
  const rows = await q.query<EmployeeRow>(
    `SELECT e.id, e.name, e.position, e.badge_code, e.user_id, e.menus, u.login
     FROM warehouse_employees e
     LEFT JOIN users u ON u.id = e.user_id
     WHERE e.organization_id = $1 AND e.id = $2`,
    [orgId, id],
  );
  const row = rows.rows[0];
  if (!row) throw new HttpError(404, "Сотрудник не найден");
  return present(row);
}

export async function listEmployees(q: Queryable, orgId: string) {
  const rows = await q.query<EmployeeRow>(
    `SELECT e.id, e.name, e.position, e.badge_code, e.user_id, e.menus, u.login
     FROM warehouse_employees e
     LEFT JOIN users u ON u.id = e.user_id
     WHERE e.organization_id = $1
     ORDER BY e.name`,
    [orgId],
  );
  return { employees: rows.rows.map(present) };
}

export async function saveEmployee(q: Queryable, orgId: string, id: string | null, body: Record<string, unknown>) {
  const name = requiredString(body.name, "Имя");
  const position = String(body.position ?? "").trim();
  let badgeCode = String(body.badgeCode ?? "").trim();
  if (!badgeCode) badgeCode = `EMP-${randomBytes(3).toString("hex").toUpperCase()}`;
  const userId = typeof body.userId === "string" && body.userId ? body.userId : null;
  const menus = cleanMenus(body.menus).join(",");
  const currentId = id ?? "00000000-0000-0000-0000-000000000000";
  if (userId) {
    const user = await q.query("SELECT id FROM users WHERE id = $1 AND organization_id = $2", [userId, orgId]);
    if (!user.rows[0]) throw new HttpError(400, "Пользователь не найден");
    const taken = await q.query(
      "SELECT id FROM warehouse_employees WHERE organization_id = $1 AND user_id = $2 AND id <> $3",
      [orgId, userId, currentId],
    );
    if (taken.rows[0]) throw new HttpError(400, "Этот пользователь уже связан с сотрудником");
  }
  const badge = await q.query(
    "SELECT id FROM warehouse_employees WHERE organization_id = $1 AND badge_code = $2 AND id <> $3",
    [orgId, badgeCode, currentId],
  );
  if (badge.rows[0]) throw new HttpError(400, "Такой код бейджа уже есть");
  const nextId = id ?? randomUUID();
  if (!id) {
    await q.query(
      `INSERT INTO warehouse_employees (id, organization_id, name, position, badge_code, user_id, menus)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [nextId, orgId, name, position, badgeCode, userId, menus],
    );
  } else {
    const existing = await q.query("SELECT id FROM warehouse_employees WHERE id = $1 AND organization_id = $2", [id, orgId]);
    if (!existing.rows[0]) throw new HttpError(404, "Сотрудник не найден");
    await q.query(
      `UPDATE warehouse_employees
       SET name = $1, position = $2, badge_code = $3, user_id = $4, menus = $5
       WHERE id = $6 AND organization_id = $7`,
      [name, position, badgeCode, userId, menus, id, orgId],
    );
  }
  return readEmployee(q, orgId, nextId);
}

export async function removeEmployee(q: Queryable, orgId: string, id: string) {
  const existing = await q.query("SELECT id FROM warehouse_employees WHERE id = $1 AND organization_id = $2", [id, orgId]);
  if (!existing.rows[0]) throw new HttpError(404, "Сотрудник не найден");
  await q.query("DELETE FROM warehouse_employees WHERE id = $1 AND organization_id = $2", [id, orgId]);
  return { ok: true };
}
