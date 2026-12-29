import { sql } from 'drizzle-orm';
import { type AnyPgColumn, check, uuid } from 'drizzle-orm/pg-core';

/**
 * Native PostgreSQL 18 `uuidv7()` primary key generator for domain tables.
 */
export function uuidv7Pk() {
  return uuid('id').primaryKey().default(sql`uuidv7()`);
}

/**
 * Builds a table-level SQL `CHECK (col IN ('a', 'b', ...))` constraint using literal
 * SQL strings (zero parameter placeholders) backed by shared runtime `as const` tuples.
 */
export function enumCheck(name: string, column: AnyPgColumn, values: readonly string[]) {
  const literals = values.map((v) => `'${v.replaceAll("'", "''")}'`).join(', ');
  return check(name, sql`${column} IN (${sql.raw(literals)})`);
}
