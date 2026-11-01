import { describe, expect, it } from "vitest";
import { mysqlColumnCheckBlocks } from "./db.js";
import { adaptMysql, mysqlSchema, quoteMysqlIdent } from "./mysql-sql.js";

describe("mysql", () => {
  it("переводит схему", () => {
    const sql = mysqlSchema(
      "CREATE TABLE items (id uuid PRIMARY KEY, name text NOT NULL, requires_marking boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())",
    );
    expect(sql).toContain("id char(36) PRIMARY KEY");
    expect(sql).toContain("name varchar(191)");
    expect(sql).toContain("tinyint(1) NOT NULL DEFAULT 0");
    expect(sql).toContain("datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP");
  });

  it("переводит запросы и повторяет параметры", () => {
    const adapted = adaptMysql(
      "SELECT id FROM tracker_items WHERE organization_id = $1 AND ($2::text IS NULL OR kind = $2) AND payload->>'orderId' = $3 AND title ILIKE $4 AND created_at < ($5::date + interval '1 day')",
      ["org", null, "order", "%вода%", "2026-10-02"],
    );
    expect(adapted.sql).toBe(
      "SELECT id FROM tracker_items WHERE organization_id = ? AND (? IS NULL OR kind = ?) AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.orderId')) = ? AND title LIKE ? AND created_at < (DATE_ADD(CAST(? AS DATE), INTERVAL 1 DAY))",
    );
    expect(adapted.params).toEqual(["org", null, null, "order", "%вода%", "2026-10-02"]);
  });

  it("узнаёт встроенную проверку ячейки без сборки", () => {
    const ddl = "CREATE TABLE `locations` (\n  `kind` varchar(191) NOT NULL CHECK (`kind` in ('receiving','storage','shipping'))\n)";
    expect(mysqlColumnCheckBlocks(ddl, "kind", "assembly")).toBe(true);
    expect(mysqlColumnCheckBlocks(ddl.replace("'shipping')", "'shipping','assembly')"), "kind", "assembly")).toBe(false);
  });

  it("берёт в кавычки имя проверки с точкой", () => {
    expect(quoteMysqlIdent("locations.kind")).toBe("`locations.kind`");
    expect(quoteMysqlIdent("locations_kind_check")).toBe("`locations_kind_check`");
    expect(quoteMysqlIdent("a;drop")).toBeNull();
  });

  it("переводит ON CONFLICT", () => {
    const adapted = adaptMysql(
      "INSERT INTO fulfillment_inbox (warehouse_id, payload) VALUES ($1, $2::jsonb) ON CONFLICT (warehouse_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()",
      ["wh", "{}"],
    );
    expect(adapted.sql).toContain("ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = now()");
    expect(adapted.sql).toContain("VALUES (?, ?)");
  });
});
