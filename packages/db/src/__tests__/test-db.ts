import pg from 'pg';

export const DEFAULT_TEST_DATABASE_URL =
  'postgres://housing:housing@localhost:5432/housing_scout_test';

const SAFE_DB_NAME_RE = /^[a-zA-Z0-9_]+$/;

function parseTarget(
  urlString: string,
  label: string,
): {
  url: URL;
  dbName: string;
  key: string;
} {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    throw new Error(`Invalid ${label}: ${urlString}`);
  }
  const dbName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!dbName) {
    throw new Error(`${label} must specify a database name.`);
  }
  const port = url.port || '5432';
  const host = url.hostname.toLowerCase();
  return { url, dbName, key: `${host}:${port}/${dbName}` };
}

/**
 * Resolves the dedicated test database URL and refuses to run against the
 * development database (`housing_scout`), non-test databases, or the same
 * target configured in `DATABASE_URL`.
 */
export function resolveTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DATABASE_URL;
  const target = parseTarget(candidate, 'TEST_DATABASE_URL');

  if (target.dbName === 'housing_scout') {
    throw new Error(
      `Refusing to run tests against development database "${target.dbName}". Set TEST_DATABASE_URL to a dedicated test database.`,
    );
  }
  if (!/test/i.test(target.dbName)) {
    throw new Error(
      `Refusing to run tests against "${target.dbName}": test database name must contain "test".`,
    );
  }

  const devUrlRaw = env.DATABASE_URL?.trim();
  if (devUrlRaw) {
    const devTarget = parseTarget(devUrlRaw, 'DATABASE_URL');
    if (devTarget.key === target.key) {
      throw new Error(
        `Refusing to run tests: TEST_DATABASE_URL matches DATABASE_URL (${target.key}).`,
      );
    }
  }

  return candidate;
}

/**
 * Ensures the target test database exists by connecting to the maintenance
 * `postgres` database on the same server and creating it when missing.
 */
export async function ensureTestDatabase(testDatabaseUrl: string): Promise<void> {
  const target = parseTarget(testDatabaseUrl, 'TEST_DATABASE_URL');
  if (!SAFE_DB_NAME_RE.test(target.dbName)) {
    throw new Error(`Unsafe test database identifier: "${target.dbName}"`);
  }

  const adminUrl = new URL(target.url.toString());
  adminUrl.pathname = '/postgres';

  const adminPool = new pg.Pool({ connectionString: adminUrl.toString() });
  adminPool.on('error', () => {
    // Ignore transient idle connection errors on short-lived admin pool
  });
  try {
    const existing = await adminPool.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      target.dbName,
    ]);
    if (existing.rowCount === 0) {
      try {
        await adminPool.query(`CREATE DATABASE "${target.dbName}"`);
      } catch (err) {
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        // Tolerate concurrent test worker creating the database simultaneously
        if (code !== '42P04' && code !== '23505') {
          throw err;
        }
      }
    }
  } finally {
    await adminPool.end();
  }
}
