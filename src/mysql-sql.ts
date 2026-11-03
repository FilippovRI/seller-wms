export function mysqlSchema(statement: string): string {
  let sql = statement.trim();
  sql = sql.replace(/::jsonb/gi, "");
  sql = sql.replace(/\buuid\b/g, "char(36)");
  sql = sql.replace(/\bjsonb\b/g, "json");
  sql = sql.replace(/\btimestamptz\b/g, "datetime(3)");
  sql = sql.replace(/\bboolean\b/g, "tinyint(1)");
  sql = sql.replace(/\btext\b/g, "varchar(191)");
  sql = sql.replace(/\b(description|wb_token|wb_finance_token|title|telegram_token|max_token|menus|result)\s+varchar\(191\)/g, "$1 varchar(4000)");
  sql = sql.replace(/DEFAULT now\(\)/gi, "DEFAULT CURRENT_TIMESTAMP");
  sql = sql.replace(/DEFAULT false/gi, "DEFAULT 0");
  sql = sql.replace(/DEFAULT true/gi, "DEFAULT 1");
  sql = sql.replace(/DEFAULT '\{\}'/g, "DEFAULT ('{}')");
  if (/^ALTER TABLE/i.test(sql)) sql = sql.replace(/ADD COLUMN IF NOT EXISTS/gi, "ADD COLUMN");
  if (/^CREATE\s+(UNIQUE\s+)?INDEX/i.test(sql)) {
    sql = sql.replace(/IF NOT EXISTS\s+/i, "");
    sql = sql.replace(/\s+WHERE[\s\S]+$/i, "");
  }
  if (/ON CONFLICT/i.test(sql)) sql = withoutConflict(sql);
  return sql;
}

export function quoteMysqlIdent(name: string): string | null {
  if (!/^[A-Za-z0-9_.]+$/.test(name)) return null;
  return `\`${name}\``;
}

export function mysqlSchemaError(sql: string, error: unknown): boolean {
  const errno = (error as { errno?: number }).errno;
  if (/^ALTER TABLE/i.test(sql) && errno === 1060) return true;
  if (/^CREATE\s+(UNIQUE\s+)?INDEX/i.test(sql) && errno === 1061) return true;
  return false;
}

export function adaptMysql(sql: string, params: unknown[] = []): { sql: string; params: unknown[] } {
  let text = sql;
  text = text.replace(/now\(\)\s*\+\s*interval\s+'(\d+)\s+days?'/gi, "DATE_ADD(NOW(), INTERVAL $1 DAY)");
  text = text.replace(/\$(\d+)::date\s*\+\s*interval\s+'1 day'/gi, "DATE_ADD(CAST(__P_$1 AS DATE), INTERVAL 1 DAY)");
  text = text.replace(/([\w.]+)\s*->>\s*'([^']+)'/g, "JSON_UNQUOTE(JSON_EXTRACT($1, '$.$2'))");
  text = text.replace(/\bILIKE\b/gi, "LIKE");
  text = text.replace(/(?<!\$)\b([\w.]+)::text\b/gi, "CAST($1 AS CHAR)");
  text = text.replace(/\bCOUNT\(\*\)::int\b/gi, "CAST(COUNT(*) AS SIGNED)");
  text = text.replace(/\$(\d+)::jsonb/gi, "__P_$1");
  text = text.replace(/\$(\d+)::(?:text|int|date)/gi, "__P_$1");
  text = text.replace(/\$(\d+)/g, "__P_$1");
  if (/ON CONFLICT/i.test(text)) text = withoutConflict(text);
  const next: unknown[] = [];
  text = text.replace(/__P_(\d+)/g, (_match, index: string) => {
    next.push(params[Number(index) - 1]);
    return "?";
  });
  return { sql: text, params: next };
}

function withoutConflict(sql: string): string {
  const update = sql.match(/^([\s\S]*?)\s+ON CONFLICT\s*\([^)]*\)\s*DO UPDATE\s+SET\s+([\s\S]+)$/i);
  if (update) {
    const set = update[2].replace(/EXCLUDED\.(\w+)/gi, "VALUES($1)");
    return `${update[1]} ON DUPLICATE KEY UPDATE ${set}`;
  }
  return sql.replace(/^\s*INSERT\s+INTO/i, "INSERT IGNORE INTO").replace(/\s+ON CONFLICT\s*\([^)]*\)\s*DO NOTHING\s*$/i, "");
}
