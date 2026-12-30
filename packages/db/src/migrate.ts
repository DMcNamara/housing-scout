import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, createPool, type Database } from './client.js';

const DEFAULT_MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../drizzle',
);

import type pg from 'pg';

const MIGRATION_LOCK_KEY = 'housing_scout_migrate';

export async function migrateDatabase(
  db: Database,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER,
): Promise<void> {
  // Drizzle's `drizzle(pool, ...)` attaches `$client` to the returned instance
  // (though it isn't declared on `NodePgDatabase<TSchema>` itself).
  const candidate = (db as Database & { $client?: unknown }).$client;
  if (candidate && typeof candidate === 'object' && 'connect' in candidate) {
    const pool = candidate as pg.Pool;
    const lockConn = await pool.connect();
    try {
      await lockConn.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK_KEY]);
      try {
        await migrate(db, { migrationsFolder });
      } finally {
        await lockConn.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK_KEY]);
      }
    } finally {
      lockConn.release();
    }
    return;
  }
  await migrate(db, { migrationsFolder });
}

async function runCli(): Promise<void> {
  const connectionString =
    process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';
  const pool = createPool(connectionString);
  const db = createDb(pool);
  try {
    await migrateDatabase(db);
    console.log('Migrations applied successfully.');
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runCli().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
