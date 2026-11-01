import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// \u0420\u0430\u0437\u0434\u0435\u043b\u0435\u043d\u0438\u0435 \u043f\u0440\u043e\u0434\u0430\u0436 WB \u043f\u043e \u043a\u0430\u043d\u0430\u043b\u0430\u043c: \u00ab\u0441\u0432\u043e\u0438 \u043f\u043e\u0441\u0442\u0430\u0432\u043a\u0438\u00bb \u0438 \u00ab\u0447\u0435\u0440\u0435\u0437 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u00bb.
// WB \u043d\u0435 \u0441\u043e\u043e\u0431\u0449\u0430\u0435\u0442, \u0438\u0437 \u043a\u0430\u043a\u043e\u0439 \u043f\u043e\u0441\u0442\u0430\u0432\u043a\u0438 \u043f\u0440\u043e\u0434\u0430\u043d\u0430 \u043a\u043e\u043d\u043a\u0440\u0435\u0442\u043d\u0430\u044f \u0435\u0434\u0438\u043d\u0438\u0446\u0430, \u043f\u043e\u044d\u0442\u043e\u043c\u0443 \u0434\u043e\u043b\u044f \u043e\u0446\u0435\u043d\u0438\u0432\u0430\u0435\u0442\u0441\u044f \u043f\u0440\u043e\u043f\u043e\u0440\u0446\u0438\u043e\u043d\u0430\u043b\u044c\u043d\u043e:
// \u0434\u043e\u043b\u044f \u0424\u0424 \u043f\u043e \u0442\u043e\u0432\u0430\u0440\u0443 = \u043f\u0440\u0438\u043d\u044f\u0442\u043e WB \u0438\u0437 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a \u0424\u0424 / \u043f\u0440\u0438\u043d\u044f\u0442\u043e WB \u0438\u0437 \u0432\u0441\u0435\u0445 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a \u044d\u0442\u043e\u0433\u043e \u0442\u043e\u0432\u0430\u0440\u0430.
// \u041f\u043e\u0441\u0442\u0430\u0432\u043a\u0430 \u0441\u0447\u0438\u0442\u0430\u0435\u0442\u0441\u044f \u043f\u043e\u0441\u0442\u0430\u0432\u043a\u043e\u0439 \u0424\u0424, \u0435\u0441\u043b\u0438 \u0435\u0451 \u043d\u043e\u043c\u0435\u0440 \u0435\u0441\u0442\u044c \u0432 \u043e\u0442\u0433\u0440\u0443\u0437\u043a\u0430\u0445 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430 (wbSupplyId \u0432 ff-shipments.json).
// \u0421\u0447\u0438\u0442\u0430\u0435\u0442\u0441\u044f \u043d\u0430 \u043b\u0435\u0442\u0443 \u0438\u0437 data/*.json, \u043f\u043e\u044d\u0442\u043e\u043c\u0443 \u043f\u0435\u0440\u0435\u0441\u0447\u0438\u0442\u044b\u0432\u0430\u0435\u0442\u0441\u044f \u0441\u0430\u043c\u0430 \u043f\u043e\u0441\u043b\u0435 \u0434\u043e\u0433\u0440\u0443\u0437\u043a\u0438 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a.
const DIR = join(process.cwd(), "data");
const num = (v: unknown) => Number(v) || 0;
function rj<T>(f: string, d: T): T { try { const p = join(DIR, f); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : d; } catch { return d; } }
export interface Share { own: number; ff: number; ffShare: number | null }

export function channelShares(): Map<string, Share> {
  const ffIds = new Set(rj<{ rows: { wbSupplyId?: string }[] }>("ff-shipments.json", { rows: [] }).rows.map((r) => String(r.wbSupplyId ?? "")).filter(Boolean));
  const sup = rj<{ rows: { supplyId: string; preorderId: string; goods?: { barcode: string; vendorCode: string; nmId: string; quantity: number; accepted: number }[] }[] }>("wb-supplies.json", { rows: [] });
  const out = new Map<string, Share>();
  for (const s of sup.rows) {
    const ff = ffIds.has(String(s.supplyId)) || ffIds.has(String(s.preorderId));
    for (const g of s.goods ?? []) {
      const qty = num(g.accepted);
      if (!qty) continue;
      const seen = new Set<Share>();
      for (const k of [g.nmId, g.vendorCode, g.barcode].map((x) => String(x ?? "")).filter(Boolean)) {
        let sh = out.get(k);
        if (!sh) { sh = { own: 0, ff: 0, ffShare: null }; out.set(k, sh); }
        if (seen.has(sh)) continue; seen.add(sh);
        if (ff) sh.ff += qty; else sh.own += qty;
      }
    }
  }
  for (const sh of out.values()) sh.ffShare = sh.own + sh.ff ? sh.ff / (sh.own + sh.ff) : null;
  return out;
}

export function shareFor(m: Map<string, Share>, ...keys: unknown[]): Share | null {
  for (const k of keys) { const s = m.get(String(k ?? "")); if (k && s) return s; }
  return null;
}

/** \u0418\u0442\u043e\u0433\u0438 \u043f\u043e \u043a\u0430\u043d\u0430\u043b\u0430\u043c \u0434\u043b\u044f \u0441\u0442\u0440\u043e\u043a \u0441 \u043f\u043e\u043b\u044f\u043c\u0438 sold/returned/revenue/ffShare. \u0411\u0435\u0437 \u0434\u043e\u043b\u0438 \u2014 \u00ab\u043d\u0435 \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u0435\u043d\u043e\u00bb. */
export function channelTotals(rows: { sold: number; returned: number; revenue: number; ffShare: number | null }[]) {
  const t = { ownQty: 0, ffQty: 0, unknownQty: 0, ownRevenue: 0, ffRevenue: 0, unknownRevenue: 0 };
  for (const r of rows) {
    const q = r.sold - r.returned;
    if (r.ffShare === null) { t.unknownQty += q; t.unknownRevenue += r.revenue; continue; }
    t.ffQty += q * r.ffShare; t.ownQty += q * (1 - r.ffShare);
    t.ffRevenue += r.revenue * r.ffShare; t.ownRevenue += r.revenue * (1 - r.ffShare);
  }
  for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] = Math.round(t[k] * 100) / 100;
  return t;
}
