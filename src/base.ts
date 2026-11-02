// Base path of the published app, e.g. BASE_PATH=/wb2026/ -> "/wb2026/". Default "/".
export function normBase(value?: string): string {
  let b = (value ?? "").trim() || "/";
  if (!b.startsWith("/")) b = "/" + b;
  if (!b.endsWith("/")) b += "/";
  return b.replace(/\/{2,}/g, "/");
}
export const BASE = normBase(process.env.BASE_PATH);
// Strips the base from an incoming URL; null when the URL is outside the base.
export function stripBase(url: string, base = BASE): string | null {
  if (base === "/") return url;
  const b = base.slice(0, -1);
  if (url === b || url.startsWith(b + "?")) return "/" + url.slice(b.length);
  if (url.startsWith(base)) return url.slice(b.length);
  return null;
}
