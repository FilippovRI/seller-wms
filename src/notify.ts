import { randomUUID } from "node:crypto";
import { maskSecret } from "./auth.js";
import type { Db, Queryable } from "./db.js";
import { HttpError } from "./http.js";

const stockEvents = [
  ["receipt", "Поступление проведено"],
  ["sale", "Реализация и отгрузка"],
  ["supplier_return", "Возврат поставщику"],
  ["customer_return", "Возврат клиента"],
  ["transfer", "Перемещение"],
  ["inventory", "Инвентаризация"],
  ["marketplace_order", "Новый заказ площадки и отказ в резерве"],
] as const;

export const notifyEvents = [
  ...stockEvents,
  ["purchase_order", "Заказ поставщику проведён"],
  ["customer_order", "Заказ клиента проведён"],
  ["system_alert", "Сбои: загрузка WB, резервные копии, устаревшие данные, БД"],
] as const;

const defaultEvents = [...stockEvents.map(([key]) => key), "system_alert"].join(",");

const titles: Record<string, string> = {
  purchase_order: "Заказ поставщику",
  receipt: "Поступление",
  supplier_return: "Возврат поставщику",
  transfer_order: "Заказ на перемещение",
  transfer: "Перемещение",
  inventory: "Инвентаризация",
  customer_order: "Заказ клиента",
  sale: "Реализация",
  shipment: "Реализация",
  customer_return: "Возврат клиента",
};

interface ChannelRow {
  telegram_enabled: boolean;
  telegram_token: string;
  telegram_chat_id: string;
  telegram_update_offset: number | string;
  max_enabled: boolean;
  max_token: string;
  max_chat_id: string;
  events: string;
}

interface TelegramUpdateChat {
  id?: number | string;
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
  type?: string;
}

export interface DiscoveredChat {
  chatId: string;
  title: string;
  kind: "private" | "group";
  enabled?: boolean;
}

function emptyChannel(): ChannelRow {
  return {
    telegram_enabled: false,
    telegram_token: "",
    telegram_chat_id: "",
    telegram_update_offset: 0,
    max_enabled: false,
    max_token: "",
    max_chat_id: "",
    events: defaultEvents,
  };
}

function keepSecret(value: unknown, previous: string) {
  if (typeof value !== "string") return previous;
  const next = value.trim();
  if (!next || next.startsWith("••••")) return previous;
  return next;
}

function eventList(value: unknown, previous: string) {
  if (!Array.isArray(value)) return previous;
  const allowed = new Set<string>(notifyEvents.map(([key]) => key));
  return value.map(String).filter((key) => allowed.has(key)).join(",");
}

function enabledEvents(events: string) {
  return new Set(events.split(",").map((item) => item.trim()).filter(Boolean));
}

export function eventKey(type: string) {
  return type === "shipment" ? "sale" : type;
}

async function readRow(q: Queryable, orgId: string) {
  const rows = await q.query<ChannelRow>(
    `SELECT telegram_enabled, telegram_token, telegram_chat_id, telegram_update_offset, max_enabled, max_token, max_chat_id, events
     FROM notification_channels WHERE organization_id = $1`,
    [orgId],
  );
  return rows.rows[0] ?? emptyChannel();
}

function chatTitle(chat: TelegramUpdateChat) {
  return String(chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.username || chat.id || "");
}

export function chatsFromUpdates(updates: unknown[]) {
  const chats: DiscoveredChat[] = [];
  let offset = 0;
  for (const item of updates) {
    if (!item || typeof item !== "object") continue;
    const update = item as {
      update_id?: number;
      message?: { chat?: TelegramUpdateChat };
      edited_message?: { chat?: TelegramUpdateChat };
      my_chat_member?: { chat?: TelegramUpdateChat; new_chat_member?: { status?: string } };
    };
    if (typeof update.update_id === "number") offset = Math.max(offset, update.update_id + 1);
    const member = update.my_chat_member;
    const chat = update.message?.chat || update.edited_message?.chat || member?.chat;
    if (!chat || chat.id === undefined || chat.id === null) continue;
    const status = member?.new_chat_member?.status;
    const enabled = status === "left" || status === "kicked" ? false : status ? true : undefined;
    chats.push({
      chatId: String(chat.id),
      title: chatTitle(chat),
      kind: chat.type === "private" ? "private" : "group",
      ...(enabled === undefined ? {} : { enabled }),
    });
  }
  return { offset, chats };
}

async function listTelegramChats(q: Queryable, orgId: string) {
  const rows = await q.query<{ id: string; chat_id: string; title: string; kind: string; enabled: boolean }>(
    "SELECT id, chat_id, title, kind, enabled FROM telegram_chats WHERE organization_id = $1 ORDER BY title, chat_id",
    [orgId],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    chatId: row.chat_id,
    title: row.title,
    kind: row.kind === "private" ? "private" : "group",
    enabled: Boolean(row.enabled),
  }));
}

async function rememberChat(
  q: Queryable,
  orgId: string,
  chat: DiscoveredChat,
  options: { updateTitle: boolean; updateEnabled: boolean },
) {
  const found = await q.query<{ id: string }>(
    "SELECT id FROM telegram_chats WHERE organization_id = $1 AND chat_id = $2",
    [orgId, chat.chatId],
  );
  const current = found.rows[0];
  if (!current) {
    await q.query(
      `INSERT INTO telegram_chats (id, organization_id, chat_id, title, kind, enabled)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), orgId, chat.chatId, chat.title || chat.chatId, chat.kind, chat.enabled !== false],
    );
    return;
  }
  if (options.updateTitle) {
    await q.query("UPDATE telegram_chats SET title = $1, kind = $2 WHERE id = $3", [chat.title || chat.chatId, chat.kind, current.id]);
  }
  if (options.updateEnabled && chat.enabled !== undefined) {
    await q.query("UPDATE telegram_chats SET enabled = $1 WHERE id = $2", [chat.enabled, current.id]);
  }
}

async function importLegacyChat(q: Queryable, orgId: string, chatId: string) {
  if (!chatId) return;
  await rememberChat(q, orgId, { chatId, title: chatId, kind: "group" }, { updateTitle: false, updateEnabled: false });
}

export async function notificationSettings(q: Queryable, orgId: string) {
  const row = await readRow(q, orgId);
  await importLegacyChat(q, orgId, row.telegram_chat_id);
  const events = [...enabledEvents(row.events)];
  return {
    telegram: {
      enabled: Boolean(row.telegram_enabled),
      chatId: row.telegram_chat_id,
      mask: maskSecret(row.telegram_token),
      chats: await listTelegramChats(q, orgId),
    },
    max: { enabled: Boolean(row.max_enabled), chatId: row.max_chat_id, mask: maskSecret(row.max_token) },
    events,
    catalog: notifyEvents.map(([key, label]) => ({ key, label })),
  };
}

export async function saveNotificationSettings(q: Queryable, orgId: string, body: Record<string, unknown>) {
  const current = await readRow(q, orgId);
  const telegram = (body.telegram ?? {}) as Record<string, unknown>;
  const max = (body.max ?? {}) as Record<string, unknown>;
  const next: ChannelRow = {
    telegram_enabled: telegram.enabled === undefined ? Boolean(current.telegram_enabled) : Boolean(telegram.enabled),
    telegram_token: keepSecret(telegram.token, current.telegram_token),
    telegram_chat_id: telegram.chatId === undefined ? current.telegram_chat_id : String(telegram.chatId ?? "").trim(),
    telegram_update_offset: current.telegram_update_offset,
    max_enabled: max.enabled === undefined ? Boolean(current.max_enabled) : Boolean(max.enabled),
    max_token: keepSecret(max.token, current.max_token),
    max_chat_id: max.chatId === undefined ? current.max_chat_id : String(max.chatId ?? "").trim(),
    events: eventList(body.events, current.events || defaultEvents),
  };
  await q.query(
    `INSERT INTO notification_channels (
       organization_id, telegram_enabled, telegram_token, telegram_chat_id, max_enabled, max_token, max_chat_id, events
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (organization_id) DO UPDATE SET
       telegram_enabled = EXCLUDED.telegram_enabled,
       telegram_token = EXCLUDED.telegram_token,
       telegram_chat_id = EXCLUDED.telegram_chat_id,
       max_enabled = EXCLUDED.max_enabled,
       max_token = EXCLUDED.max_token,
       max_chat_id = EXCLUDED.max_chat_id,
       events = EXCLUDED.events`,
    [orgId, next.telegram_enabled, next.telegram_token, next.telegram_chat_id, next.max_enabled, next.max_token, next.max_chat_id, next.events],
  );
  if (next.telegram_chat_id) {
    await rememberChat(q, orgId, { chatId: next.telegram_chat_id, title: next.telegram_chat_id, kind: "group" }, { updateTitle: false, updateEnabled: false });
  }
  return notificationSettings(q, orgId);
}

export async function addTelegramChat(q: Queryable, orgId: string, body: Record<string, unknown>) {
  const chatId = String(body.chatId ?? "").trim();
  if (!chatId) throw new HttpError(400, "Укажите ID чата");
  const kind = body.kind === "private" ? "private" : "group";
  await rememberChat(
    q,
    orgId,
    { chatId, title: String(body.title ?? "").trim() || chatId, kind, enabled: true },
    { updateTitle: true, updateEnabled: false },
  );
  return { chats: await listTelegramChats(q, orgId) };
}

export async function updateTelegramChat(q: Queryable, orgId: string, id: string, body: Record<string, unknown>) {
  const found = await q.query<{ id: string }>("SELECT id FROM telegram_chats WHERE id = $1 AND organization_id = $2", [id, orgId]);
  if (!found.rows[0]) throw new HttpError(404, "Чат не найден");
  if (body.title !== undefined) {
    await q.query("UPDATE telegram_chats SET title = $1 WHERE id = $2 AND organization_id = $3", [String(body.title ?? "").trim(), id, orgId]);
  }
  if (body.enabled !== undefined) {
    await q.query("UPDATE telegram_chats SET enabled = $1 WHERE id = $2 AND organization_id = $3", [Boolean(body.enabled), id, orgId]);
  }
  return { chats: await listTelegramChats(q, orgId) };
}

export async function deleteTelegramChat(q: Queryable, orgId: string, id: string) {
  await q.query("DELETE FROM telegram_chats WHERE id = $1 AND organization_id = $2", [id, orgId]);
  return { chats: await listTelegramChats(q, orgId) };
}

export async function syncTelegramChats(q: Queryable, orgId: string) {
  const row = await readRow(q, orgId);
  if (!row.telegram_token) throw new HttpError(400, "Сначала сохраните токен бота");
  const offset = Number(row.telegram_update_offset || 0);
  const params = new URLSearchParams({
    timeout: "0",
    allowed_updates: JSON.stringify(["message", "edited_message", "my_chat_member"]),
  });
  if (offset > 0) params.set("offset", String(offset));
  const response = await fetch(`https://api.telegram.org/bot${encodeURIComponent(row.telegram_token)}/getUpdates?${params}`, {
    signal: AbortSignal.timeout(15000),
  });
  const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: unknown[] };
  if (!response.ok || body.ok === false) throw new HttpError(400, body.description || "Telegram не отдал список чатов");
  const parsed = chatsFromUpdates(body.result ?? []);
  for (const chat of parsed.chats) {
    await rememberChat(q, orgId, chat, { updateTitle: true, updateEnabled: chat.enabled !== undefined });
  }
  if (parsed.offset > offset) {
    await q.query("UPDATE notification_channels SET telegram_update_offset = $1 WHERE organization_id = $2", [parsed.offset, orgId]);
  }
  return notificationSettings(q, orgId);
}

async function postTelegram(token: string, chatId: string, text: string) {
  const response = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  const body = (await response.json().catch(() => ({}))) as { description?: string };
  if (!response.ok) throw new HttpError(400, body.description || "Telegram не принял сообщение");
}

async function postMax(token: string, chatId: string, text: string) {
  const url = new URL("https://platform-api2.max.ru/messages");
  url.searchParams.set("chat_id", chatId);
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: token, "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string; code?: string };
    throw new HttpError(400, body.message || body.code || "MAX не принял сообщение");
  }
}

async function telegramChatIds(q: Queryable, orgId: string, fallback: string) {
  const rows = await q.query<{ chat_id: string }>(
    "SELECT chat_id FROM telegram_chats WHERE organization_id = $1 AND enabled = true ORDER BY title, chat_id",
    [orgId],
  );
  const ids = rows.rows.map((row) => row.chat_id).filter(Boolean);
  if (!ids.length && fallback) return [fallback];
  return ids;
}

async function deliveries(q: Queryable, orgId: string, row: ChannelRow, text: string) {
  const jobs: Array<Promise<void>> = [];
  if (row.telegram_enabled && row.telegram_token) {
    for (const chatId of await telegramChatIds(q, orgId, row.telegram_chat_id)) {
      jobs.push(postTelegram(row.telegram_token, chatId, text));
    }
  }
  if (row.max_enabled && row.max_token && row.max_chat_id) {
    jobs.push(postMax(row.max_token, row.max_chat_id, text));
  }
  return jobs;
}

export async function sendNotificationTest(q: Queryable, orgId: string, channel: string) {
  const row = await readRow(q, orgId);
  const text = "Проверка связи. Склад на связи.";
  if (channel === "telegram") {
    if (!row.telegram_token) throw new HttpError(400, "Укажите токен бота Telegram");
    const chats = await telegramChatIds(q, orgId, row.telegram_chat_id);
    if (!chats.length) throw new HttpError(400, "В списке нет включённых чатов Telegram");
    await Promise.all(chats.map((chatId) => postTelegram(row.telegram_token, chatId, text)));
    return { ok: true };
  }
  if (channel === "max") {
    if (!row.max_token || !row.max_chat_id) throw new HttpError(400, "Укажите токен бота MAX и чат");
    await postMax(row.max_token, row.max_chat_id, text);
    return { ok: true };
  }
  throw new HttpError(400, "Канал: telegram или max");
}

interface NoticeLine {
  itemId?: string;
  qty?: number;
  countedOnHand?: number | null;
}

interface NoticeDocument {
  type?: string;
  number?: number;
  status?: string;
  company_name?: string | null;
  responsible_login?: string | null;
  payload?: { lines?: NoticeLine[] };
  taskId?: string | null;
}

export async function notifyDocument(db: Db, orgId: string, doc: NoticeDocument) {
  const type = doc.type ?? "";
  const key = eventKey(type);
  if (!titles[type] || !["posted", "in_transit", "received"].includes(doc.status ?? "")) return;
  const row = await readRow(db, orgId);
  if (!enabledEvents(row.events).has(key)) return;
  const ids = [...new Set((doc.payload?.lines ?? []).map((line) => line.itemId).filter(Boolean))] as string[];
  const names = new Map<string, { sku: string; name: string }>();
  if (ids.length) {
    const items = await db.query<{ id: string; sku: string; name: string }>(
      `SELECT id, sku, name FROM items WHERE organization_id = $1 AND id IN (${ids.map((_, index) => `$${index + 2}`).join(", ")})`,
      [orgId, ...ids],
    );
    for (const item of items.rows) names.set(item.id, item);
  }
  const lines = (doc.payload?.lines ?? []).map((line) => {
    const item = line.itemId ? names.get(line.itemId) : undefined;
    const qty = type === "inventory" ? line.countedOnHand ?? line.qty ?? 0 : line.qty ?? 0;
    return `${item ? `${item.sku} ${item.name}` : "Товар"} — ${qty}`;
  });
  const text = [
    `${titles[type]} №${doc.number ?? ""} ${doc.status === "in_transit" ? "в пути" : "проведено"}`,
    doc.company_name ? `Организация: ${doc.company_name}` : "",
    doc.responsible_login ? `Ответственный: ${doc.responsible_login}` : "",
    ...lines,
    doc.taskId ? "Создано задание на размещение." : "",
  ].filter(Boolean).join("\n");
  const jobs = await deliveries(db, orgId, row, text);
  if (jobs.length) await Promise.all(jobs);
}

export async function notifyOrders(
  db: Db,
  orgId: string,
  orders: Array<{ externalId: string; status: string; reason?: string; fresh?: boolean }>,
) {
  const fresh = orders.filter((order) => order.fresh);
  if (!fresh.length) return;
  const row = await readRow(db, orgId);
  if (!enabledEvents(row.events).has("marketplace_order")) return;
  const lines = fresh.map((order) =>
    order.status === "rejected"
      ? `Заказ ${order.externalId} не встал в резерв: ${order.reason || "нет остатка"}`
      : `Заказ ${order.externalId} зарезервирован`,
  );
  const jobs = await deliveries(db, orgId, row, ["Площадка", ...lines].join("\n"));
  if (jobs.length) await Promise.all(jobs);
}

/** Один раз включает system_alert у уже настроенных организаций (раньше такого события не было). */
export async function enableSystemAlertsOnce(q: Queryable) {
  await q.query("UPDATE notification_channels SET events = CASE WHEN events = '' THEN 'system_alert' ELSE CONCAT(events, ',system_alert') END WHERE events NOT LIKE '%system_alert%'");
}

/** Сообщение о сбое во все включённые каналы (если событие «Сбои» включено). Ошибки доставки не пробрасываются. */
export async function notifySystem(q: Queryable, orgId: string, text: string) {
  const row = await readRow(q, orgId);
  if (!enabledEvents(row.events || defaultEvents).has("system_alert")) return { sent: 0, failed: 0, configured: false, disabled: true };
  const jobs = await deliveries(q, orgId, row, "⚠️ Склад: " + text);
  const res = await Promise.allSettled(jobs);
  return { sent: res.filter((r) => r.status === "fulfilled").length, failed: res.filter((r) => r.status === "rejected").length, configured: jobs.length > 0, disabled: false };
}
