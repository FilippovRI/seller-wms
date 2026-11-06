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

// Порядок и названия — 11 глав видеокурса (по порядку прохождения).
export const catalog: { file: string; title: string }[] = [
  { file: "01-accounting.mp4", title: "Учёт с нуля: организация, поставщик, склад, товары, поступление" },
  { file: "02-purchase-order.mp4", title: "Заказ поставщику и поступление" },
  { file: "03-tasks-putaway.mp4", title: "Задания склада и размещение" },
  { file: "04-transfer.mp4", title: "Перемещение на фулфилмент" },
  { file: "05-fbo-supply.mp4", title: "Поставка FBO на Вайлдберриз" },
  { file: "06-sale-return.mp4", title: "Заказ клиента, реализация и возврат" },
  { file: "07-return-inventory.mp4", title: "Возврат поставщику и инвентаризация" },
  { file: "08-marking.mp4", title: "Честный знак" },
  { file: "09-reports.mp4", title: "Отчёты и ведомости" },
  { file: "10-money.mp4", title: "Деньги и дашборд" },
  { file: "11-admin.mp4", title: "Администрирование" },
];
