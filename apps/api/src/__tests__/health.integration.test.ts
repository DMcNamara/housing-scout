import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { checkDbHealth, createDb, createPool, type Database } from '@housing-scout/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

const DEFAULT_TEST_DATABASE_URL = 'postgres://housing:housing@localhost:5432/housing_scout_test';

function resolveTestDatabaseUrl(): string {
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

async function ensureTestDatabase(testUrl: string): Promise<void> {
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

async function getUnusedPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to bind ephemeral port'));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

describe('GET /health integration (real Postgres, pool resilience & timeouts)', () => {
  const testDbUrl = resolveTestDatabaseUrl();

  beforeAll(async () => {
    await ensureTestDatabase(testDbUrl);
  });

  it('returns 200 using real checkDbHealth against PostgreSQL 18', async () => {
    const pool = createPool(testDbUrl);
    const db = createDb(pool);
    const app = await buildApp({ checkHealth: () => checkDbHealth(db) });
    try {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok', database: 'up' });
    } finally {
      await app.close();
      await pool.end();
    }
  });

  it('returns 503 when the database is unreachable', async () => {
    const closedPort = await getUnusedPort();
    const downUrl = `postgres://housing:housing@127.0.0.1:${closedPort}/housing_scout_test`;
    const pool = createPool(downUrl);
    const db = createDb(pool);
    const app = await buildApp({ checkHealth: () => checkDbHealth(db) });
    try {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: 'error', database: 'down' });
    } finally {
      await app.close();
      await pool.end();
    }
  });

  it('survives pg_terminate_backend on an idle pooled connection and returns 200 on next /health', async () => {
    const pool = createPool(testDbUrl);
    const db = createDb(pool);
    const adminPool = createPool(testDbUrl);
    const app = await buildApp({ checkHealth: () => checkDbHealth(db) });
    try {
      // Do NOT attach a pool.on('error') listener in the test: createPool must own it.
      expect(pool.listenerCount('error')).toBeGreaterThan(0);

      const firstHealth = await app.inject({ method: 'GET', url: '/health' });
      expect(firstHealth.statusCode).toBe(200);

      const pidResult = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const terminatedPid = pidResult.rows[0]?.pid;
      expect(typeof terminatedPid).toBe('number');

      await adminPool.query('SELECT pg_terminate_backend($1)', [terminatedPid]);
      await delay(150);

      const secondHealth = await app.inject({ method: 'GET', url: '/health' });
      expect(secondHealth.statusCode).toBe(200);
      expect(secondHealth.json()).toEqual({ status: 'ok', database: 'up' });

      const newPidResult = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const newPid = newPidResult.rows[0]?.pid;
      expect(newPid).not.toBe(terminatedPid);
    } finally {
      await app.close();
      await pool.end();
      await adminPool.end();
    }
  });

  it('returns 503 quickly when the database TCP server accepts connections and never replies', async () => {
    const sockets: net.Socket[] = [];
    const blackhole = net.createServer((socket) => {
      sockets.push(socket);
      // Intentionally accept and never send any bytes.
    });
    await new Promise<void>((resolve) => blackhole.listen(0, '127.0.0.1', () => resolve()));
    const address = blackhole.address();
    if (!address || typeof address === 'string') {
      blackhole.close();
      throw new Error('Failed to obtain blackhole server port');
    }

    const blackholeUrl = `postgres://housing:housing@127.0.0.1:${address.port}/housing_scout_test`;
    const pool = createPool(blackholeUrl);
    const db = createDb(pool);
    const app = await buildApp({ checkHealth: () => checkDbHealth(db) });
    try {
      const start = Date.now();
      const res = await app.inject({ method: 'GET', url: '/health' });
      const elapsedMs = Date.now() - start;

      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: 'error', database: 'down' });
      expect(elapsedMs).toBeLessThan(5_000);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => blackhole.close(() => resolve()));
      await app.close();
      await pool.end();
    }
  }, 10_000);

  it('returns false quickly when a query hangs on an established connection', async () => {
    const hangingDb = {
      execute: () => new Promise<never>(() => {}),
    } as unknown as Database;

    const start = Date.now();
    const ok = await checkDbHealth(hangingDb, { timeoutMs: 150 });
    const elapsedMs = Date.now() - start;

    expect(ok).toBe(false);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
