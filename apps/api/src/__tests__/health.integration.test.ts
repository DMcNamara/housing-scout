import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { checkDbHealth, createDb, createPool, type Database } from '@housing-scout/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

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
