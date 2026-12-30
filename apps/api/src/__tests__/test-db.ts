import { createPool } from '@housing-scout/db';

const DEFAULT_TEST_DATABASE_URL = 'postgres://housing:housing@localhost:5432/housing_scout_test';

export function resolveTestDatabaseUrl(): string {
  const candidate = process.env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DATABASE_URL;
  const parsed = new URL(candidate);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!dbName || dbName === 'housing_scout' || !/test/i.test(dbName)) {
    throw new Error(`Refusing to run integration tests against database "${dbName}".`);
  }
  const devUrl = process.env.DATABASE_URL?.trim();
  if (devUrl) {
    const devParsed = new URL(devUrl);
    const devDb = decodeURIComponent(devParsed.pathname.replace(/^\//, ''));
    const port = parsed.port || '5432';
    const devPort = devParsed.port || '5432';
    if (
      devParsed.hostname.toLowerCase() === parsed.hostname.toLowerCase() &&
      devPort === port &&
      devDb === dbName
    ) {
      throw new Error('Refusing to run integration tests: TEST_DATABASE_URL matches DATABASE_URL.');
    }
  }
  return candidate;
}

export async function ensureTestDatabase(testUrl: string): Promise<void> {
  const parsed = new URL(testUrl);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(`Unsafe test database identifier: "${dbName}"`);
  }
  const adminUrl = new URL(parsed.toString());
  adminUrl.pathname = '/postgres';
  const adminPool = createPool(adminUrl.toString());
  try {
    const existing = await adminPool.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      dbName,
    ]);
    if (existing.rowCount === 0) {
      try {
        await adminPool.query(`CREATE DATABASE "${dbName}"`);
      } catch (err) {
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        if (code !== '42P04' && code !== '23505') {
          throw err;
        }
      }
    }
  } finally {
    await adminPool.end();
  }
}
