import { createReadStream, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FastifyInstance } from "fastify";

// Видеоинструкции: файлы лежат в VIDEO_DIR (по умолчанию data/videos, не в git и не в резервных копиях),
// отдаются только администратору, с поддержкой Range (перемотка в <video>).
export const videoDir = () => resolve(process.env.VIDEO_DIR ?? join("data", "videos"));
const FILE = /^\d{2}-[a-z0-9-]+\.mp4$/;

export function videoList(dir = videoDir()) {
  return catalog.map((v, i) => {
    const p = join(dir, v.file);
    const size = existsSync(p) ? statSync(p).size : 0;
    return { n: i + 1, file: v.file, title: v.title, size, available: size > 0 };
  });
}

/** Разбор Range: "bytes=a-b" | "bytes=a-" | "bytes=-n". null — нет/некорректен (отдаём целиком), "bad" — вне файла. */
export function parseRange(h: string | undefined, size: number): { start: number; end: number } | null | "bad" {
  const m = /^bytes=(\d*)-(\d*)$/.exec((h ?? "").trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number; let end: number;
  if (!m[1]) { const n = Number(m[2]); start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  if (start >= size || start > end) return "bad";
  return { start, end };
}

export function registerVideoRoutes(app: FastifyInstance, isAdmin: (request: unknown) => boolean) {
  app.get("/api/admin/videos", async (request, reply) => {
    if (!isAdmin(request)) return reply.code(403).send({ error: "Только администратор" });
    return { videos: videoList() };
  });
  app.get<{ Params: { file: string } }>("/api/admin/videos/:file", async (request, reply) => {
    if (!isAdmin(request)) return reply.code(403).send({ error: "Только администратор" });
    const file = request.params.file;
    if (!FILE.test(file) || !catalog.some((v) => v.file === file)) return reply.code(404).send({ error: "Нет такого видео" });
    const p = join(videoDir(), file);
    if (!existsSync(p)) return reply.code(404).send({ error: "Файл видео не загружен" });
    const size = statSync(p).size;
    reply.header("content-type", "video/mp4").header("accept-ranges", "bytes").header("cache-control", "private, max-age=3600");
    const r = parseRange(request.headers.range, size);
    if (r === "bad") return reply.code(416).header("content-range", `bytes */${size}`).send();
    if (!r) return reply.header("content-length", size).send(createReadStream(p));
    return reply.code(206).header("content-range", `bytes ${r.start}-${r.end}/${size}`).header("content-length", r.end - r.start + 1)
      .send(createReadStream(p, { start: r.start, end: r.end }));
  });
}

// Порядок и названия — из сценариев видеоинструкций (без «Токенов» и «Бэклога»).
export const catalog: { file: string; title: string }[] = [
  { file: "01-login.mp4", title: "Вход и общий интерфейс" },
  { file: "02-home.mp4", title: "Главная" },
  { file: "03-companies.mp4", title: "Организации" },
  { file: "04-items.mp4", title: "Номенклатура" },
  { file: "05-warehouses.mp4", title: "Склады и ячейки" },
  { file: "06-partners.mp4", title: "Поставщики и клиенты" },
  { file: "07-employees.mp4", title: "Сотрудники склада" },
  { file: "08-documents.mp4", title: "Документы" },
  { file: "09-tasks.mp4", title: "Задания склада" },
  { file: "10-dashboard.mp4", title: "Дашборд" },
  { file: "11-money.mp4", title: "Деньги" },
  { file: "12-overview.mp4", title: "Где и сколько" },
  { file: "13-history.mp4", title: "История" },
  { file: "14-marking.mp4", title: "Честный знак" },
  { file: "15-ff-reconcile.mp4", title: "Сверка ФФ" },
  { file: "16-ff-inventory.mp4", title: "Инвентаризации ФФ" },
  { file: "17-stock.mp4", title: "Остатки" },
  { file: "18-supply-plan.mp4", title: "Планирование поставок" },
  { file: "19-acceptance.mp4", title: "Приёмка WB" },
  { file: "20-statements.mp4", title: "Ведомости по поставщикам и отгрузкам" },
  { file: "21-market.mp4", title: "Маркетплейсы" },
  { file: "22-users.mp4", title: "Пользователи и роли" },
  { file: "23-notifications.mp4", title: "Уведомления" },
  { file: "24-journal.mp4", title: "Журнал" },
  { file: "25-fulfillment.mp4", title: "Фулфилмент" },
];
