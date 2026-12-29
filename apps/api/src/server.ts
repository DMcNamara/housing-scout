import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDbHealth, createDb, createPool } from '@housing-scout/db';
import { buildApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';
const STATIC_DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../web/dist',
);

const pool = createPool(DATABASE_URL);
const db = createDb(pool);

const app = await buildApp({
  checkHealth: () => checkDbHealth(db),
  staticDistDir: STATIC_DIST_DIR,
  logger: true,
});

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'Shutting down gracefully...');
  await app.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

await app.listen({ port: PORT, host: HOST });
