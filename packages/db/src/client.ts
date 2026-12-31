import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export const DEFAULT_CONNECTION_TIMEOUT_MS = 2_500;
export const DEFAULT_QUERY_TIMEOUT_MS = 10_000;
export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 2_500;

export interface CreatePoolOptions {
  connectionTimeoutMillis?: number;
  queryTimeoutMillis?: number;
  max?: number;
  onError?: (err: Error) => void;
}

export interface CheckDbHealthOptions {
  timeoutMs?: number;
}

function parsePositiveIntEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

export function createPool(connectionString: string, options: CreatePoolOptions = {}): pg.Pool {
  const resolvedMax = options.max ?? parsePositiveIntEnv('DB_POOL_MAX');
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis:
      options.connectionTimeoutMillis ??
      parsePositiveIntEnv('DB_CONNECTION_TIMEOUT_MS') ??
      DEFAULT_CONNECTION_TIMEOUT_MS,
    query_timeout: options.queryTimeoutMillis ?? DEFAULT_QUERY_TIMEOUT_MS,
    ...(resolvedMax !== undefined ? { max: resolvedMax } : {}),
  });
  const onError =
    options.onError ??
    ((err: Error) => {
      const code = (err as { code?: unknown }).code;
      console.error('Unexpected idle PostgreSQL client error:', {
        code: typeof code === 'string' ? code : undefined,
        message: err.message,
      });
    });
  pool.on('error', onError);
  return pool;
}

export function createDb(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}

export async function checkDbHealth(
  db: Database,
  options: CheckDbHealthOptions = {},
): Promise<boolean> {
  const timeoutMs =
    options.timeoutMs ??
    parsePositiveIntEnv('DB_HEALTH_CHECK_TIMEOUT_MS') ??
    DEFAULT_HEALTH_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const queryPromise = Promise.resolve()
    .then(() => db.execute(sql`SELECT 1`))
    .then(() => true);
  // Prevent unhandled rejection if the query fails after the timeout wins the race.
  queryPromise.catch(() => {});

  const timeoutPromise = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });

  try {
    return await Promise.race([queryPromise, timeoutPromise]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
