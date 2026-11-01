import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Queryable } from "./db.js";
import { HttpError } from "./http.js";
import { wbRequest } from "./connectors/wb-limiter.js";

export interface WbCard {
  nmId: string; vendorCode: string; title: string; brand: string; subject: string; description: string;
  photo: string; photoBig: string; photos: string[]; barcodes: string[];
  sizes: { techSize: string; wbSize: string; skus: string[] }[];
  dimensions: { length?: number; width?: number; height?: number; weight?: number } | null;
  characteristics: { name: string; value: string }[];
  updatedAt: string; itemId?: string;
}
const FILE = join(process.cwd(), "data", "wb-cards.json");
type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function wbCards(): Record<string, WbCard> {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}; } catch { return {}; }
}

async function token(q: Queryable, orgId: string) {
  const r = await q.query<{ wb_token: string; wb_finance_token: string }>("SELECT wb_token, wb_finance_token FROM companies WHERE organization_id = $1 AND (wb_token <> '' OR wb_finance_token <> '')", [orgId]);
  const t = r.rows[0]?.wb_finance_token || r.rows[0]?.wb_token;
  if (!t) throw new HttpError(400, "Не задан токен WB в организации");
  return t;
}

/** Карточки из Content API (курсорная пагинация по 100, очередь категории "Контент"), затем создание/связка номенклатуры. */
export async function syncWbCards(q: Queryable, orgId: string) {
  const t = await token(q, orgId);
  const raw: Row[] = [];
  let cursor: Row = { limit: 100 };
  for (let page = 0; page < 200; page++) {
    const r = (await wbRequest("https://content-api.wildberries.ru/content/v2/get/cards/list", { token: t, body: { settings: { cursor, filter: { withPhoto: -1 } } } })) as Row;
    const cards = (r.cards as Row[]) ?? [];
    raw.push(...cards);
    const c = (r.cursor as Row) ?? {};
    if (cards.length < 100 || !c.nmID) break;
    cursor = { limit: 100, updatedAt: c.updatedAt, nmID: c.nmID };
  }
  const map: Record<string, WbCard> = {};
  for (const c of raw) {
    const photos = ((c.photos as Row[]) ?? []);
    const sizes = ((c.sizes as Row[]) ?? []).map((s) => ({ techSize: str(s.techSize), wbSize: str(s.wbSize), skus: ((s.skus as unknown[]) ?? []).map(str) }));
    const d = c.dimensions as Row | undefined;
    map[str(c.nmID)] = {
      nmId: str(c.nmID), vendorCode: str(c.vendorCode), title: str(c.title), brand: str(c.brand), subject: str(c.subjectName), description: str(c.description),
      photo: str(photos[0]?.c246x328 ?? photos[0]?.tm ?? photos[0]?.big), photoBig: str(photos[0]?.big), photos: photos.map((p) => str(p.big)).filter(Boolean),
      barcodes: sizes.flatMap((s) => s.skus), sizes,
      dimensions: d ? { length: Number(d.length) || undefined, width: Number(d.width) || undefined, height: Number(d.height) || undefined, weight: Number(d.weightBrutto) || undefined } : null,
      characteristics: ((c.characteristics as Row[]) ?? []).map((x) => ({ name: str(x.name), value: Array.isArray(x.value) ? (x.value as unknown[]).join(", ") : str(x.value) })),
      updatedAt: str(c.updatedAt),
    };
  }
  // номенклатура: ищем по штрихкоду/артикулу, иначе создаём; связка nmId -> товар в marketplace_products
  let created = 0, linked = 0;
  for (const card of Object.values(map)) {
    let itemId: string | undefined;
    const link = await q.query<{ item_id: string }>("SELECT item_id FROM marketplace_products WHERE organization_id = $1 AND platform = 'wildberries' AND article = $2", [orgId, card.nmId]);
    itemId = link.rows[0]?.item_id ?? undefined;
    if (!itemId && card.barcodes.length) {
      const b = await q.query<{ item_id: string }>(`SELECT item_id FROM item_barcodes WHERE organization_id = $1 AND barcode IN (${card.barcodes.map((_, i) => "$" + (i + 2)).join(",")})`, [orgId, ...card.barcodes]);
      itemId = b.rows[0]?.item_id;
    }
    if (!itemId && card.vendorCode) {
      const s = await q.query<{ id: string }>("SELECT id FROM items WHERE organization_id = $1 AND sku = $2", [orgId, card.vendorCode]);
      itemId = s.rows[0]?.id;
    }
    if (!itemId) {
      itemId = randomUUID();
      const sku = card.vendorCode || "WB-" + card.nmId;
      const main = card.barcodes[0] || "WB" + card.nmId;
      await q.query("INSERT INTO items (id, organization_id, sku, name, barcode, requires_marking) VALUES ($1, $2, $3, $4, $5, $6)", [itemId, orgId, sku, card.title || sku, main, false]);
      for (const code of new Set([main, ...card.barcodes])) {
        await q.query("INSERT INTO item_barcodes (organization_id, item_id, barcode) VALUES ($1, $2, $3) ON CONFLICT (organization_id, barcode) DO NOTHING", [orgId, itemId, code]);
      }
      created++;
    }
    if (!link.rows[0]) {
      await q.query(
        "INSERT INTO marketplace_products (id, organization_id, item_id, platform, article, title, description, barcode) VALUES ($1, $2, $3, 'wildberries', $4, $5, $6, $7)",
        [randomUUID(), orgId, itemId, card.nmId, card.title, card.description.slice(0, 5000), card.barcodes[0] ?? ""],
      );
      linked++;
    }
    card.itemId = itemId;
  }
  mkdirSync(join(process.cwd(), "data"), { recursive: true });
  writeFileSync(FILE, JSON.stringify(map));
  return { cards: Object.keys(map).length, created, linked };
}
