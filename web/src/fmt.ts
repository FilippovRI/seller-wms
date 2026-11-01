const pad = (n: number) => String(n).padStart(2, "0");
function toDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = String(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
  return isNaN(d.getTime()) ? null : d;
}
/** dd.mm.yyyy */
export function fmtDate(v: unknown): string {
  const d = toDate(v);
  return d ? pad(d.getDate()) + "." + pad(d.getMonth() + 1) + "." + d.getFullYear() : "";
}
/** dd.mm.yyyy HH:MM */
export function fmtDateTime(v: unknown): string {
  const d = toDate(v);
  return d ? fmtDate(d) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) : "";
}
/** yyyy-mm-dd (local) for <input type=date> and comparisons */
export function isoDay(v: unknown): string {
  const d = toDate(v);
  return d ? d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) : "";
}
export function daysAgo(n: number): string { const d = new Date(); d.setDate(d.getDate() - n); return isoDay(d); }
