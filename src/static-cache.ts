// Кэш статики: хешированные /assets/* — навсегда, всё остальное (index.html, SPA) — всегда перепроверять,
// чтобы телефоны после обновления сразу получали новый бандл.
export function cacheControlFor(file: string) {
  const f = file.replace(/\\/g, "/");
  if (/\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.(js|css|woff2?|png|svg|jpg|webp)$/.test(f)) return "public, max-age=31536000, immutable";
  return "no-cache, no-store, must-revalidate";
}

// Несуществующий хешированный файл (старый бандл) — 404, а не index.html под видом JS.
export function isMissingAsset(url: string) {
  return /(^|\/)assets\/[^/]+\.[a-z0-9]+$/i.test(url);
}
