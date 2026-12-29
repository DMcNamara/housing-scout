import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, createPool, type Database } from './client.js';

const DEFAULT_MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../drizzle',
);

export async function migrateDatabase(
  db: Database,
  migrationsFolder: string = DEFAULT_MIGRATIONS_FOLDER,
): Promise<void> {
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
