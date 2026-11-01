import { randomUUID } from "node:crypto";
import type { Queryable } from "./db.js";
import { maskSecret } from "./auth.js";
import { HttpError, requiredString } from "./http.js";

export type CompanyKind = "legal" | "person";

const categories: Record<number, string> = {
  1: "Контент",
  2: "Аналитика",
  3: "Цены и скидки",
  4: "Маркетплейс",
  5: "Статистика",
  6: "Продвижение",
  7: "Вопросы и отзывы",
  9: "Чат",
  10: "Поставки",
  11: "Возвраты",
  12: "Документы",
  13: "Финансы",
  16: "Пользователи",
};

export interface TokenView {
  configured: boolean;
  mask: string;
  type: string;
  expiresAt: string;
  categories: string[];
  warning: string;
}

function checksum(digits: number[], weights: number[]) {
  const sum = weights.reduce((total, weight, index) => total + weight * (digits[index] ?? 0), 0);
  return (sum % 11) % 10;
}

export function assertIdentity(kind: CompanyKind, inn: string, kpp: string) {
  if (!/^\d+$/.test(inn)) throw new HttpError(400, "ИНН состоит из цифр");
  const digits = [...inn].map(Number);
  if (kind === "legal") {
    if (digits.length !== 10) throw new HttpError(400, "У юридического лица ИНН из 10 цифр");
    if (checksum(digits, [2, 4, 10, 3, 5, 9, 4, 6, 8]) !== digits[9]) throw new HttpError(400, "ИНН юридического лица не сходится");
    if (!/^\d{9}$/.test(kpp)) throw new HttpError(400, "У юридического лица нужен КПП из 9 цифр");
    return;
  }
  if (digits.length !== 12) throw new HttpError(400, "У физического лица ИНН из 12 цифр");
  const first = checksum(digits, [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]);
  const second = checksum(digits, [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]);
  if (first !== digits[10] || second !== digits[11]) throw new HttpError(400, "ИНН не сходится");
  if (kpp) throw new HttpError(400, "КПП указывают только у юридического лица");
}

export function inspectWbToken(token: string, slot: "marketplace" | "finance"): TokenView {
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) throw new HttpError(400, "Токен Wildberries не похож на ключ кабинета");
  let payload: { acc?: number; t?: boolean; exp?: number; s?: number };
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as typeof payload;
  } catch {
    throw new HttpError(400, "Токен Wildberries не разбирается");
  }
  const scope = Number(payload.s ?? 0);
  const has = (bit: number) => (scope & (1 << bit)) !== 0;
  const exp = Number(payload.exp ?? 0);
  if (!exp || exp * 1000 < Date.now()) throw new HttpError(400, "Срок токена Wildberries истёк");
  if (payload.t === true || Number(payload.acc) === 2) throw new HttpError(400, "Тестовый токен песочницы для живого кабинета не подходит");
  if (Number(payload.acc) === 4) throw new HttpError(400, "Сервисный токен выдан одному сервису из каталога WB и здесь не используется");
  const finance = has(13);
  const marketplace = has(4);
  if (slot === "marketplace") {
    if (!marketplace) throw new HttpError(400, "Токен без финансов должен открывать категорию Маркетплейс");
    if (finance) throw new HttpError(400, "В поле без финансов вставлен токен с категорией Финансы");
    if (has(30)) throw new HttpError(400, "Токен склада только на чтение, остаток выгрузить нельзя");
  } else if (!finance) {
    throw new HttpError(400, "Токен финансов не открывает категорию Финансы");
  }
  const acc = Number(payload.acc ?? 0);
  const type = acc === 3 ? "Персональный" : acc === 1 ? "Базовый" : "Неизвестный";
  const names = Object.entries(categories).filter(([bit]) => has(Number(bit))).map(([, name]) => name);
  const soon = exp * 1000 < Date.now() + 14 * 24 * 3600 * 1000;
  const warning = [acc === 3 ? "" : "Для своей программы WB рекомендует персональный токен", soon ? "Срок меньше 14 дней, выпустите новый" : ""]
    .filter(Boolean)
    .join(". ");
  return {
    configured: true,
    mask: maskSecret(token),
    type,
    expiresAt: new Date(exp * 1000).toISOString(),
    categories: names,
    warning,
  };
}

function presentToken(token: string, slot: "marketplace" | "finance"): TokenView | null {
  if (!token) return null;
  return inspectWbToken(token, slot);
}

interface CompanyRow {
  id: string;
  name: string;
  kind: CompanyKind;
  inn: string;
  kpp: string;
  is_primary: boolean | number;
  wb_warehouse_id: string;
  wb_token: string;
  wb_finance_token: string;
}

function present(row: CompanyRow) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    inn: row.inn,
    kpp: row.kpp,
    isPrimary: row.is_primary === true || row.is_primary === 1,
    wbWarehouseId: row.wb_warehouse_id,
    marketplace: presentToken(row.wb_token, "marketplace"),
    finance: presentToken(row.wb_finance_token, "finance"),
  };
}

export async function listCompanies(q: Queryable, orgId: string) {
  const rows = await q.query<CompanyRow>(
    `SELECT id, name, kind, inn, kpp, is_primary, wb_warehouse_id, wb_token, wb_finance_token
     FROM companies WHERE organization_id = $1 ORDER BY is_primary DESC, name`,
    [orgId],
  );
  return { companies: rows.rows.map(present) };
}

export function readParty(
  body: Record<string, unknown>,
  label: string,
  previous?: { name: string; kind: CompanyKind; inn: string; kpp: string },
) {
  const kind = body.kind === undefined && previous ? previous.kind : kindOf(body.kind);
  const name = body.name === undefined && previous ? previous.name : requiredString(body.name, label);
  const inn = body.inn === undefined && previous ? previous.inn : requiredString(body.inn, "ИНН").replace(/\s/g, "");
  const kpp = body.kpp === undefined && previous ? previous.kpp : String(body.kpp ?? "").replace(/\s/g, "");
  assertIdentity(kind, inn, kpp);
  return { name, kind, inn, kpp };
}

function kindOf(value: unknown): CompanyKind {
  const kind = requiredString(value, "Лицо");
  if (kind !== "legal" && kind !== "person") throw new HttpError(400, "Укажите юридическое или физическое лицо");
  return kind;
}

function tokenInput(value: unknown, previous: string, slot: "marketplace" | "finance") {
  if (value === undefined) return previous;
  if (typeof value !== "string") throw new HttpError(400, "Токен ожидался строкой");
  const next = value.trim();
  if (!next || next.startsWith("••••")) return previous;
  inspectWbToken(next, slot);
  return next;
}

export async function saveCompany(q: Queryable, orgId: string, body: Record<string, unknown>, id = randomUUID()) {
  const current = await q.query<CompanyRow>(
    "SELECT id, name, kind, inn, kpp, is_primary, wb_warehouse_id, wb_token, wb_finance_token FROM companies WHERE organization_id = $1 AND id = $2",
    [orgId, id],
  );
  const previous = current.rows[0];
  const kind = body.kind === undefined && previous ? previous.kind : kindOf(body.kind);
  const name = body.name === undefined && previous ? previous.name : requiredString(body.name, "Название");
  const inn = body.inn === undefined && previous ? previous.inn : requiredString(body.inn, "ИНН").replace(/\s/g, "");
  const kpp = body.kpp === undefined && previous ? previous.kpp : String(body.kpp ?? "").replace(/\s/g, "");
  assertIdentity(kind, inn, kpp);
  const wbWarehouseId = body.wbWarehouseId === undefined && previous ? previous.wb_warehouse_id : String(body.wbWarehouseId ?? "").trim();
  const wbToken = tokenInput(body.wbToken, previous?.wb_token ?? "", "marketplace");
  const wbFinanceToken = tokenInput(body.wbFinanceToken, previous?.wb_finance_token ?? "", "finance");
  if (previous) {
    await q.query(
      `UPDATE companies
       SET name = $1, kind = $2, inn = $3, kpp = $4, wb_warehouse_id = $5, wb_token = $6, wb_finance_token = $7
       WHERE organization_id = $8 AND id = $9`,
      [name, kind, inn, kpp, wbWarehouseId, wbToken, wbFinanceToken, orgId, id],
    );
  } else {
    const primary = await q.query("SELECT id FROM companies WHERE organization_id = $1 AND is_primary = true LIMIT 1", [orgId]);
    await q.query(
      `INSERT INTO companies (id, organization_id, name, kind, inn, kpp, is_primary, wb_warehouse_id, wb_token, wb_finance_token)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, orgId, name, kind, inn, kpp, primary.rows.length === 0, wbWarehouseId, wbToken, wbFinanceToken],
    );
  }
  const saved = await q.query<CompanyRow>(
    "SELECT id, name, kind, inn, kpp, is_primary, wb_warehouse_id, wb_token, wb_finance_token FROM companies WHERE id = $1",
    [id],
  );
  return present(saved.rows[0]!);
}

export async function pingCompanyToken(q: Queryable, orgId: string, id: string, slot: "marketplace" | "finance") {
  const rows = await q.query<{ wb_token: string; wb_finance_token: string }>(
    "SELECT wb_token, wb_finance_token FROM companies WHERE organization_id = $1 AND id = $2",
    [orgId, id],
  );
  const row = rows.rows[0];
  if (!row) throw new HttpError(404, "Организация не найдена");
  const token = slot === "finance" ? row.wb_finance_token : row.wb_token;
  if (!token) throw new HttpError(400, "Сначала сохраните токен");
  inspectWbToken(token, slot);
  const url = slot === "finance" ? "https://finance-api.wildberries.ru/ping" : "https://marketplace-api.wildberries.ru/ping";
  const response = await fetch(url, {
    method: "GET",
    headers: { Authorization: token },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401) throw new HttpError(400, "Wildberries не принял токен: категория, срок или значение");
  if (response.status === 429) throw new HttpError(429, "Wildberries просит подождать перед повторной проверкой");
  if (!response.ok) throw new HttpError(502, `Wildberries ответил ${response.status}`);
  return { ok: true };
}

export async function setPrimaryCompany(q: Queryable, orgId: string, id: string) {
  const found = await q.query("SELECT id FROM companies WHERE organization_id = $1 AND id = $2", [orgId, id]);
  if (!found.rows[0]) throw new HttpError(404, "Организация не найдена");
  await q.query("UPDATE companies SET is_primary = false WHERE organization_id = $1", [orgId]);
  await q.query("UPDATE companies SET is_primary = true WHERE organization_id = $1 AND id = $2", [orgId, id]);
  return listCompanies(q, orgId);
}

export async function resolveCompany(q: Queryable, orgId: string, raw: unknown): Promise<string | null> {
  const count = await q.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM companies WHERE organization_id = $1", [orgId]);
  const total = Number(count.rows[0]?.n ?? 0);
  const id = raw === undefined || raw === null || raw === "" ? "" : requiredString(raw, "Организация");
  if (!id) {
    const primary = await q.query<{ id: string }>("SELECT id FROM companies WHERE organization_id = $1 AND is_primary = true LIMIT 1", [orgId]);
    if (primary.rows[0]) return primary.rows[0].id;
    if (total > 0) throw new HttpError(400, "Укажите организацию");
    return null;
  }
  const found = await q.query("SELECT id FROM companies WHERE organization_id = $1 AND id = $2", [orgId, id]);
  if (!found.rows[0]) throw new HttpError(400, "Организация не найдена");
  return id;
}
