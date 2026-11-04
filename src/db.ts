import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import mysql from "mysql2/promise";
import pg from "pg";
import { adaptMysql, mysqlSchema, mysqlSchemaError, quoteMysqlIdent } from "./mysql-sql.js";

const schemaSql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "db", "schema.sql"), "utf8");

export type Row = Record<string, any>;

export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
}

export interface Db extends Queryable {
  dialect: "postgres" | "mysql";
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** Согласованный снимок данных (только PGlite). */
  dump?: () => Promise<Blob>;
}

export async function migrate(db: Db): Promise<void> {
  const statements = schemaSql
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
  for (const statement of statements) {
    const sql = db.dialect === "mysql" ? mysqlSchema(statement) : statement;
    try {
      await db.query(sql);
    } catch (error) {
      if (db.dialect === "mysql" && mysqlSchemaError(sql, error)) continue;
      throw error;
    }
  }
  await ensureLocationKinds(db);
  await ensureUserRoles(db);
  await ensurePartyKinds(db);
}

export function mysqlColumnCheckBlocks(ddl: string, column: string, value: string): boolean {
  const quoted = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const inline = ddl.match(new RegExp(`\`${quoted}\`[^\\n]*CHECK\\s*\\(([^)]*)\\)`, "i"));
  if (inline && !inline[1].toLowerCase().includes(value.toLowerCase())) return true;
  for (const item of ddl.matchAll(/CONSTRAINT\s+`[^`]+`\s+CHECK\s*\(([^)]*)\)/gi)) {
    if (item[1].toLowerCase().includes(column.toLowerCase()) && !item[1].toLowerCase().includes(value.toLowerCase())) return true;
  }
  return false;
}

async function mysqlCreateTable(db: Db, table: string) {
  const shown = await db.query<Record<string, string>>(`SHOW CREATE TABLE ${table}`);
  const row = shown.rows[0] ?? {};
  return String(row["Create Table"] ?? row["Create Table".toLowerCase()] ?? Object.values(row)[1] ?? "");
}

async function dropMysqlChecks(db: Db, table: string) {
  const names = new Set<string>([`${table}.kind`, `${table}_kind_check`, "kind"]);
  try {
    const found = await db.query<Record<string, string>>(
      "SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = $1 AND CONSTRAINT_TYPE = 'CHECK'",
      [table],
    );
    for (const row of found.rows) {
      const name = String(row.CONSTRAINT_NAME ?? row.constraint_name ?? "");
      if (name) names.add(name);
    }
  } catch {
    /* старый сервер не отдаёт список проверок */
  }
  for (const name of names) {
    const ident = quoteMysqlIdent(name);
    if (!ident) continue;
    for (const sql of [`ALTER TABLE ${table} DROP CONSTRAINT ${ident}`, `ALTER TABLE ${table} DROP CHECK ${ident}`]) {
      try {
        await db.query(sql);
      } catch {
        /* этого ограничения уже нет */
      }
    }
  }
}

async function clearMysqlColumnCheck(db: Db, table: string, column: string, requiredValue: string) {
  await dropMysqlChecks(db, table);
  try {
    await db.query(`ALTER TABLE ${table} MODIFY COLUMN ${column} varchar(191) NOT NULL`);
  } catch {
    /* колонка уже без встроенной проверки */
  }
  let ddl = "";
  try {
    ddl = await mysqlCreateTable(db, table);
  } catch {
    ddl = "";
  }
  if (ddl.includes("kind_new") && !new RegExp(`\`${column}\``).test(ddl)) {
    await db.query(`ALTER TABLE ${table} CHANGE COLUMN kind_new ${column} varchar(191) NOT NULL`);
    return;
  }
  if (!ddl || !mysqlColumnCheckBlocks(ddl, column, requiredValue)) return;
  try {
    await db.query(`ALTER TABLE ${table} ADD COLUMN kind_new varchar(191) NULL`);
  } catch {
    /* колонка уже добавлена прошлым запуском */
  }
  await db.query(`UPDATE ${table} SET kind_new = ${column}`);
  await db.query(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  await db.query(`ALTER TABLE ${table} CHANGE COLUMN kind_new ${column} varchar(191) NOT NULL`);
}

async function ensurePartyKinds(db: Db) {
  const check = "CHECK (kind IN ('legal', 'person'))";
  if (db.dialect !== "mysql") {
    await db.query("ALTER TABLE companies DROP CONSTRAINT IF EXISTS companies_kind_check");
  } else {
    await clearMysqlColumnCheck(db, "companies", "kind", "legal");
  }
  for (const table of ["companies", "suppliers", "customers"]) {
    await db.query(`UPDATE ${table} SET kind = 'legal' WHERE kind = 'ooo'`);
    await db.query(`UPDATE ${table} SET kind = 'person' WHERE kind = 'ip'`);
  }
  if (db.dialect !== "mysql") {
    await db.query(`ALTER TABLE companies ADD CONSTRAINT companies_kind_check ${check}`);
    return;
  }
  try {
    await db.query(`ALTER TABLE companies ADD CONSTRAINT companies_kind_check ${check}`);
  } catch {
    /* ограничение уже есть */
  }
}

async function ensureLocationKinds(db: Db) {
  const check = "CHECK (kind IN ('receiving', 'storage', 'shipping', 'assembly'))";
  if (db.dialect !== "mysql") {
    await db.query("ALTER TABLE locations DROP CONSTRAINT IF EXISTS locations_kind_check");
    await db.query(`ALTER TABLE locations ADD CONSTRAINT locations_kind_check ${check}`);
    return;
  }
  await clearMysqlColumnCheck(db, "locations", "kind", "assembly");
  try {
    await db.query(`ALTER TABLE locations ADD CONSTRAINT locations_kind_check ${check}`);
  } catch {
    /* ограничение уже есть */
  }
}

export async function openDatabase(): Promise<Db> {
  const mysqlConfig = readMysqlConfig();
  if (mysqlConfig) return openMysql(mysqlConfig);
  if (process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  const dataDir = process.env.DATA_DIR ?? "./data";
  return openPglite(dataDir);
}

export async function openPglite(dataDir?: string): Promise<Db> {
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  await client.waitReady;
  return {
    dialect: "postgres",
    async query<T extends Row = Row>(sql: string, params?: unknown[]) {
      const result = await client.query(sql, params);
      const rows = result.rows as T[];
      return { rows, rowCount: result.rowCount ?? result.affectedRows ?? rows.length };
    },
    async tx<T>(fn: (q: Queryable) => Promise<T>) {
      return client.transaction(async (tx) =>
        fn({
          async query<R extends Row = Row>(sql: string, params?: unknown[]) {
            const result = await tx.query(sql, params);
            const rows = result.rows as R[];
            return { rows, rowCount: result.rowCount ?? result.affectedRows ?? rows.length };
          },
        }),
      );
    },
    async close() {
      await client.close();
    },
    dump: async () => (await client.dumpDataDir("gzip")) as Blob,
  };
}

export function openPostgres(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString });
  return {
    dialect: "postgres",
    async query<T extends Row = Row>(sql: string, params?: unknown[]) {
      const result = await pool.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? result.rows.length };
    },
    async tx<T>(fn: (q: Queryable) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          async query<R extends Row = Row>(sql: string, params?: unknown[]) {
            const response = await client.query(sql, params);
            return { rows: response.rows as R[], rowCount: response.rowCount ?? response.rows.length };
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

interface MysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

function readMysqlConfig(): MysqlConfig | null {
  const file = join(process.cwd(), "mysql.json");
  const fromFile = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<MysqlConfig>) : {};
  const host = process.env.MYSQL_HOST || fromFile.host || "";
  const user = process.env.MYSQL_USER || fromFile.user || "";
  const database = process.env.MYSQL_DATABASE || fromFile.database || "";
  if (!host && !user && !database && !process.env.MYSQL_URL) return null;
  if (process.env.MYSQL_URL) {
    const url = new URL(process.env.MYSQL_URL);
    return {
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.replace(/^\//, ""),
    };
  }
  if (!host || !user || !database) {
    throw new Error("В mysql.json нужны host, user, password и database");
  }
  return {
    host,
    port: Number(process.env.MYSQL_PORT || fromFile.port || 3306),
    user,
    password: process.env.MYSQL_PASSWORD || fromFile.password || "",
    database,
  };
}

function mysqlRows<T extends Row>(result: unknown): { rows: T[]; rowCount: number } {
  if (Array.isArray(result)) return { rows: result as T[], rowCount: result.length };
  const header = result as { affectedRows?: number };
  return { rows: [], rowCount: header.affectedRows ?? 0 };
}

export async function openMysql(config: MysqlConfig): Promise<Db> {
  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    charset: "utf8mb4",
    connectionLimit: 5,
    dateStrings: false,
    typeCast(field, next) {
      if (field.type === "TINY" && field.length === 1) {
        const value = field.string();
        return value === null ? null : value === "1";
      }
      return next();
    },
  });
  const run = async <T extends Row>(sql: string, params?: unknown[]) => {
    const adapted = adaptMysql(sql, params);
    const [result] = await pool.query(adapted.sql, adapted.params);
    return mysqlRows<T>(result);
  };
  return {
    dialect: "mysql",
    query: run,
    async tx<T>(fn: (q: Queryable) => Promise<T>) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const result = await fn({
          async query<R extends Row>(sql: string, params?: unknown[]) {
            const adapted = adaptMysql(sql, params);
            const [response] = await connection.query(adapted.sql, adapted.params);
            return mysqlRows<R>(response);
          },
        });
        await connection.commit();
        return result;
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export { schemaSql };

async function ensureUserRoles(db: Db) {
  if (db.dialect === "mysql") return;
  await db.query("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check");
  await db.query("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'warehouse', 'fulfillment'))");
}
