import { randomUUID } from "node:crypto";
import { hashPassword } from "./auth.js";
import { ID } from "./ids.js";
import type { Db } from "./db.js";

export async function seedIfEmpty(db: Db): Promise<void> {
  const existing = await db.query("SELECT id FROM organizations LIMIT 1");
  if (existing.rows.length > 0) return;
  await db.tx(async (q) => {
    await q.query("INSERT INTO organizations (id, name) VALUES ($1, $2)", [ID.org, "Моя компания"]);
    await q.query("INSERT INTO suppliers (id, organization_id, name, kind, inn, kpp) VALUES ($1, $2, $3, 'person', $4, '')", [
      ID.supplier,
      ID.org,
      "Поставщик",
      "500100732259",
    ]);
    await q.query("INSERT INTO warehouses (id, organization_id, name, type) VALUES ($1, $2, $3, $4)", [
      ID.own,
      ID.org,
      "Основной склад",
      "own",
    ]);
    await q.query("INSERT INTO warehouses (id, organization_id, name, type) VALUES ($1, $2, $3, $4)", [
      ID.transit,
      ID.org,
      "В пути",
      "transit",
    ]);
    await q.query("INSERT INTO warehouses (id, organization_id, name, type) VALUES ($1, $2, $3, $4)", [
      ID.fulfillment,
      ID.org,
      "Фулфилмент Альфа",
      "fulfillment",
    ]);
    for (const warehouse of [
      [ID.ozonFbo, "FBO Ozon"],
      [ID.wbFbo, "FBO Wildberries"],
      [ID.ymFbo, "FBO Яндекс Маркет"],
    ] as const) {
      await q.query("INSERT INTO warehouses (id, organization_id, name, type) VALUES ($1, $2, $3, 'marketplace_fbo')", [
        warehouse[0],
        ID.org,
        warehouse[1],
      ]);
    }
    const cells: Array<[string, string, string, string]> = [
      [ID.receiving, "ПРИЕМ", "LOC-PRIEM", "receiving"],
      [ID.cell, "A-01", "LOC-A01", "storage"],
      [ID.shipping, "ОТГР", "LOC-SHIP", "shipping"],
      [ID.assembly, "СБОР", "LOC-PACK", "assembly"],
    ];
    for (const [id, code, barcode, kind] of cells) {
      await q.query(
        "INSERT INTO locations (id, warehouse_id, code, barcode, kind) VALUES ($1, $2, $3, $4, $5)",
        [id, ID.own, code, barcode, kind],
      );
    }
    await q.query(
      "INSERT INTO items (id, organization_id, sku, name, barcode, requires_marking) VALUES ($1, $2, $3, $4, $5, false)",
      [ID.item, ID.org, "WATER", "Вода 0.5", "4601111111111"],
    );
    await q.query(
      "INSERT INTO items (id, organization_id, sku, name, barcode, requires_marking) VALUES ($1, $2, $3, $4, $5, true)",
      [ID.markedItem, ID.org, "CREAM", "Крем", "4602222222222"],
    );
    const accounts: Array<[string, string, string, string, boolean]> = [
      [ID.ozon, "ozon", "Ozon", ID.ozonFbo, true],
      [ID.wb, "wildberries", "Wildberries", ID.wbFbo, false],
      [ID.ym, "yandex_market", "Яндекс Маркет", ID.ymFbo, false],
    ];
    for (const [id, platform, name, fbo, enabled] of accounts) {
      await q.query(
        `INSERT INTO marketplace_accounts
          (id, organization_id, platform, name, enabled, mode, own_warehouse_id, fbo_warehouse_id)
         VALUES ($1, $2, $3, $4, $5, 'mock', $6, $7)`,
        [id, ID.org, platform, name, enabled, ID.own, fbo],
      );
    }
    await q.query(
      `INSERT INTO tracker_items (id, organization_id, title, description, kind, status)
       VALUES ($1, $2, $3, $4, 'backlog', 'open')`,
      [randomUUID(), ID.org, "Разметить ячейки основного склада", "Проверить, что у каждой ячейки есть штрихкод"],
    );
  });
}

export async function ensureUsers(db: Db): Promise<void> {
  const existing = await db.query("SELECT id FROM users LIMIT 1");
  if (existing.rows.length > 0) return;
  const org = await db.query<{ id: string }>("SELECT id FROM organizations ORDER BY name LIMIT 1");
  const orgId = org.rows[0]?.id;
  if (!orgId) return;
  const fulfillment = await db.query<{ id: string }>(
    "SELECT id FROM warehouses WHERE organization_id = $1 AND type = 'fulfillment' ORDER BY name LIMIT 1",
    [orgId],
  );
  const people: Array<[string, string, string, "admin" | "warehouse" | "fulfillment", string | null]> = [
    [ID.adminUser, "admin", "admin", "admin", null],
    [ID.warehouseUser, "store", "store", "warehouse", null],
    [ID.fulfillmentUser, "alpha", "alpha", "fulfillment", fulfillment.rows[0]?.id ?? null],
  ];
  for (const [id, login, password, role, warehouseId] of people) {
    if (role === "fulfillment" && !warehouseId) continue;
    await db.query(
      `INSERT INTO users (id, organization_id, login, password_hash, role, warehouse_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, orgId, login, hashPassword(password), role, warehouseId],
    );
  }
}
