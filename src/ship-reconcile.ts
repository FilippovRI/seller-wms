import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { start, wb, wbToken } from "./history.js";

// Сверка ручной таблицы отгрузок на WB с поставками WB (supplies-api).
const dir = () => process.env.SHIP_DIR || join(process.cwd(), "data");
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;
function readJson<T>(f: string, d: T): T { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } }
function save(f: string, v: unknown) { mkdirSync(dir(), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 1)); }

export type Manual = { sku: string; name: string; barcode: string; nmId: number | string; shipments: { column: string; year: string; qty: number }[] }[];
export type Supply = { supplyId: string | number | null; preorderId: string | number | null; createDate: string; supplyDate: string; factDate: string; status: string | number; warehouse: string;
  goods: { barcode: string; nmId: number | string; quantity: number; accepted: number | null }[] };

/** Город и дата из названия колонки: «КРД 30.03.» + год. */
export function parseColumn(column: string, year: string) {
  const m = column.match(/(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?/);
  let date = "";
  if (m) {
    let y = m[3] ? Number(m[3]) : Number(year);
    if (y && y < 100) y += 2000;
    if (y) date = `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  const city = column.replace(/(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?\.?/, "").replace(/[.\s]+$/, "").replace(/\s+/g, " ").trim();
  return { city, date };
}

const RULES: [RegExp, string][] = [
  [/ФБС|озон|перемещ|вывоз/i, ""],
  [/^(КРД|Краснодар)/i, "Краснодар"],
  [/^(Сталь|Электросталь)/i, "Электросталь"],
  [/^ЕКБ|Екатеринбург/i, "Екатеринбург"],
  [/^Невин/i, "Невинномысск"],
  [/^Новосе/i, "Новосемейкино"],
  [/Чехов/i, "Чехов"],
  [/Воронеж/i, "Воронеж"],
  [/Подольск/i, "Подольск"],
];
export function defaultWarehouse(city: string) {
  for (const [re, wh] of RULES) if (re.test(city)) return wh;
  return city.replace(/^ФБО\s+/i, "");
}
const mapFile = () => join(dir(), "ship-map.json");
export function loadMap(): Record<string, string> { return readJson(mapFile(), {}); }
export function saveMap(m: Record<string, string>) { const clean: Record<string, string> = {}; for (const [k, v] of Object.entries(m ?? {})) clean[str(k)] = str(v).trim(); save(mapFile(), clean); return clean; }

const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);
const whMatch = (wbWh: string, want: string) => wbWh.toLowerCase().replace(/ё/g, "е").includes(want.toLowerCase().replace(/ё/g, "е"));

export function reconcileShipments(manual: Manual, supplies: Supply[], map: Record<string, string>, tolerance = 7) {
  const cities = new Map<string, { city: string; warehouse: string; custom: boolean; count: number }>();
  type S = { sku: string; name: string; barcode: string; nmId: string; column: string; city: string; date: string; qty: number; warehouse: string };
  const sheet: S[] = [];
  for (const it of manual) for (const s of it.shipments) {
    if (!num(s.qty)) continue;
    const { city, date } = parseColumn(s.column, s.year);
    const custom = city in map;
    const warehouse = custom ? map[city] : defaultWarehouse(city);
    const c = cities.get(city) ?? { city, warehouse, custom, count: 0 }; c.count++; cities.set(city, c);
    sheet.push({ sku: it.sku, name: it.name, barcode: str(it.barcode), nmId: str(it.nmId), column: s.column, city, date, qty: num(s.qty), warehouse });
  }
  type W = { supplyId: string; date: string; warehouse: string; barcode: string; nmId: string; qty: number; planned: number; used: boolean };
  const wbl: W[] = [];
  for (const s of supplies) {
    const date = str(s.factDate || s.supplyDate || s.createDate).slice(0, 10);
    for (const g of s.goods ?? []) {
      // accepted = 0 у принятых старых поставок — WB не заполнил приёмку; берём плановое количество.
      const qty = num(g.accepted) || num(g.quantity);
      if (!qty || !date) continue;
      wbl.push({ supplyId: str(s.supplyId || s.preorderId), date, warehouse: str(s.warehouse), barcode: str(g.barcode), nmId: str(g.nmId), qty, planned: num(g.quantity), used: false });
    }
  }
  const matched: (S & { supplyId: string; wbDate: string; wbWarehouse: string; wbQty: number; diff: number; warehouseUnknown: boolean })[] = [];
  const onlySheet: (S & { reason: string })[] = [];
  const notWb: S[] = [];
  const same = (s: S, w: W) => (s.barcode && w.barcode === s.barcode) || (s.nmId && w.nmId === s.nmId);
  // Сопоставление: артикул + дата (±tolerance) + количество; склад/город — только при равенстве (tie-breaker).
  // Проход 1 — точное количество (принятое или плановое), проход 2 — близкое (±20%).
  const wh = (w: W, s: S) => (!w.warehouse || whMatch(w.warehouse, s.warehouse) ? 0 : 1);
  const todo: S[] = [];
  for (const s of [...sheet].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!s.warehouse) { notWb.push(s); continue; }
    if (!s.date) { onlySheet.push({ ...s, reason: "нет даты в колонке" }); continue; }
    todo.push(s);
  }
  const pick = (s: S, exact: boolean) => {
    let best: W | null = null; let score = Infinity;
    for (const w of wbl) {
      if (w.used || !same(s, w)) continue;
      const dd = Math.abs(days(w.date, s.date));
      if (dd > tolerance) continue;
      const rel = Math.abs(w.qty - s.qty) / Math.max(1, s.qty);
      if (exact ? w.qty !== s.qty && w.planned !== s.qty : rel > 0.2 && Math.abs(w.qty - s.qty) > 2) continue;
      const sc = dd + wh(w, s) * 3 + (exact ? 0 : rel * 10);
      if (sc < score) { score = sc; best = w; }
    }
    return best;
  };
  const take = (s: S, best: W) => { best.used = true; matched.push({ ...s, supplyId: best.supplyId, wbDate: best.date, wbWarehouse: best.warehouse, wbQty: best.qty, diff: best.qty - s.qty, warehouseUnknown: !best.warehouse }); };
  const rest: S[] = [];
  for (const s of todo) { const b = pick(s, true); if (b) take(s, b); else rest.push(s); }
  for (const s of rest) { const b = pick(s, false); if (b) take(s, b); else onlySheet.push({ ...s, reason: "" }); }
  // Сортировочные центры ↔ города, выведенные из пар с совпавшими датой и количеством.
  const pairs = new Map<string, Map<string, number>>();
  for (const m of matched) if (m.wbWarehouse && !whMatch(m.wbWarehouse, m.warehouse)) { const p = pairs.get(m.wbWarehouse) ?? new Map<string, number>(); p.set(m.city, (p.get(m.city) ?? 0) + 1); pairs.set(m.wbWarehouse, p); }
  const scMap = [...pairs].map(([warehouse, p]) => { const all = [...p].sort((a, b) => b[1] - a[1]); const n = all.reduce((a, b) => a + b[1], 0); return { warehouse, city: all[0][0], pairs: all[0][1], total: n, cities: all.map(([c, k]) => `${c} ${k}`).join(", ") }; })
    .sort((a, b) => b.total - a.total);
  const first = sheet.map((s) => s.date).filter(Boolean).sort()[0] ?? "";
  const from = first ? new Date(Date.parse(first) - tolerance * 86_400_000).toISOString().slice(0, 10) : "";
  const known = new Set(sheet.flatMap((s) => [s.barcode, s.nmId].filter(Boolean)));
  const sku = (w: W) => sheet.find((s) => same(s, w))?.sku ?? w.barcode;
  const onlyWb = wbl.filter((w) => !w.used && (known.has(w.barcode) || known.has(w.nmId)) && w.date >= from).map((w) => ({ ...w, sku: sku(w) }));
  const sum = <T,>(a: T[], f: (x: T) => number) => a.reduce((x, y) => x + f(y), 0);
  const exact = matched.filter((m) => m.diff === 0);
  const qtyDiff = matched.filter((m) => m.diff !== 0);
  return {
    summary: {
      sheetRows: sheet.length, sheetQty: sum(sheet, (s) => s.qty), notWbRows: notWb.length, notWbQty: sum(notWb, (s) => s.qty),
      matched: exact.length, matchedQty: sum(exact, (m) => m.qty), qtyDiff: qtyDiff.length, qtyDiffSum: sum(qtyDiff, (m) => m.diff),
      onlySheet: onlySheet.length, onlySheetQty: sum(onlySheet, (s) => s.qty), onlyWb: onlyWb.length, onlyWbQty: sum(onlyWb, (w) => w.qty),
      warehouseUnknown: matched.filter((m) => m.warehouseUnknown).length, warehouseMismatch: matched.filter((m) => m.wbWarehouse && !whMatch(m.wbWarehouse, m.warehouse)).length,
      suppliesWithWarehouse: supplies.filter((s) => s.warehouse).length, supplies: supplies.length, from,
    },
    cities: [...cities.values()].sort((a, b) => a.city.localeCompare(b.city)),
    matched: exact, qtyDiff, onlySheet, onlyWb, notWb, scMap,
  };
}

export function shipReconcile() {
  const manual = readJson<Manual>(join(dir(), "manual-shipments.json"), []);
  const sup = readJson<{ rows: Supply[] }>(join(dir(), "wb-supplies.json"), { rows: [] });
  return reconcileShipments(manual, sup.rows, loadMap());
}

/** Догружает склад для поставок WB (в списке склада нет). */
export function startSupplyWarehouses(q: Queryable, orgId: string) {
  return wbToken(q, orgId).then((t) => start("wb-sup-wh", async (p) => {
    const f = join(dir(), "wb-supplies.json");
    const data = readJson<{ at: string; rows: Supply[] }>(f, { at: "", rows: [] });
    const todo = data.rows.filter((r) => !r.warehouse && !(r as Supply & { whFetched?: boolean }).whFetched && (r.goods ?? []).length);
    let done = 0; p(`склады: 0 из ${todo.length}`);
    for (const r of todo) {
      const id = r.supplyId || r.preorderId;
      try {
        const d = (await wb(`https://supplies-api.wildberries.ru/api/v1/supplies/${id}?isPreorderID=${r.supplyId ? "false" : "true"}`, t)) as Row | null;
        r.warehouse = str(d?.actualWarehouseName || d?.warehouseName); (r as Supply & { whFetched?: boolean }).whFetched = true;
      } catch (e) { p(`${id}: ${(e as Error).message}`); }
      ++done; save(f, data); const left = todo.length - done; p(`склады: ${done} из ${todo.length}, осталось ~${Math.ceil(left * 20 / 60)} мин`);
    }
    save(f, data);
    return `Склады загружены: ${done} поставок`;
  }));
}
