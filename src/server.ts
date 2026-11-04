import { createReadStream, existsSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { BASE } from "./base.js";
import { openDatabase } from "./db.js";
import { cacheControlFor, isMissingAsset } from "./static-cache.js";

const here = dirname(fileURLToPath(import.meta.url));
const webDir = join(here, "../dist/web");
const tsdDir = join(here, "../dist/tsd");
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

function fileInside(base: string, requestPath: string) {
  const target = resolve(base, requestPath);
  const back = relative(base, target);
  if (back.startsWith("..") || back.split(sep).includes("..")) return null;
  return target;
}


function send(reply: { type: (value: string) => void; header: (k: string, v: string) => unknown; send: (body: unknown) => unknown }, file: string) {
  reply.type(types[extname(file)] ?? "application/octet-stream");
  reply.header("Cache-Control", cacheControlFor(file));
  return reply.send(createReadStream(file));
}

const db = await openDatabase();
const app = await buildApp(db);
app.setNotFoundHandler((request, reply) => {
  const url = (request.url.split("?")[0] ?? "/").replace(/\/+$/, "") || "/";
  if (url.startsWith("/api")) return reply.code(404).send({ error: "Не найдено" });
  if (url === "/tsd" || url.startsWith("/tsd/")) {
    const rest = url.slice(5);
    const tf = rest ? fileInside(tsdDir, rest) : null;
    if (tf && existsSync(tf) && statSync(tf).isFile()) return send(reply, tf);
    const ti = join(tsdDir, "index.html");
    if (existsSync(ti)) return send(reply, ti);
  }
  const page = url === "/" ? "index.html" : url.slice(1);
  const file = fileInside(webDir, page);
  if (file && existsSync(file) && statSync(file).isFile()) return send(reply, file);
  if (isMissingAsset(url)) return reply.code(404).header("Cache-Control", "no-store").send({ error: "Файл не найден" });
  const index = join(webDir, "index.html");
  if (existsSync(index)) return send(reply, index);
  return reply.code(404).send({ error: "Сборка кабинета не найдена" });
});
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
console.log(`Склад http://localhost:${port}${BASE}`);
