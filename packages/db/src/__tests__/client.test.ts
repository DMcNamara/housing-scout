import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkDbHealth,
  createPool,
  type Database,
  DEFAULT_CONNECTION_TIMEOUT_MS,
} from '../client.js';

const TEST_URL = 'postgres://housing:housing@127.0.0.1:5432/housing_scout_test';

describe('database pool & health check configuration', () => {
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ['DB_CONNECTION_TIMEOUT_MS', 'DB_HEALTH_CHECK_TIMEOUT_MS', 'DB_POOL_MAX']) {
      originalEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('uses default connection timeout and pg.Pool default max when env vars are unset', async () => {
    const pool = createPool(TEST_URL);
    try {
      expect(pool.options.connectionTimeoutMillis).toBe(DEFAULT_CONNECTION_TIMEOUT_MS);
      expect(pool.options.max).toBe(10);
    } finally {
      await pool.end();
    }
  });

  it('applies valid positive integer env overrides and ignores invalid ones', async () => {
    process.env.DB_CONNECTION_TIMEOUT_MS = '10000';
    process.env.DB_POOL_MAX = '5';
    const configured = createPool(TEST_URL);
    try {
      expect(configured.options.connectionTimeoutMillis).toBe(10_000);
      expect(configured.options.max).toBe(5);
    } finally {
      await configured.end();
    }

    for (const badValue of ['', '0', '-50', '12.5', 'abc', '100ms']) {
      process.env.DB_CONNECTION_TIMEOUT_MS = badValue;
      process.env.DB_POOL_MAX = badValue;
      const fallback = createPool(TEST_URL);
      try {
        expect(fallback.options.connectionTimeoutMillis).toBe(DEFAULT_CONNECTION_TIMEOUT_MS);
        expect(fallback.options.max).toBe(10);
      } finally {
        await fallback.end();
      }
    }
  });

  it('lets explicit options override env vars', async () => {
    process.env.DB_CONNECTION_TIMEOUT_MS = '10000';
    process.env.DB_POOL_MAX = '5';
    const pool = createPool(TEST_URL, { connectionTimeoutMillis: 1_500, max: 2 });
    try {
      expect(pool.options.connectionTimeoutMillis).toBe(1_500);
      expect(pool.options.max).toBe(2);
    } finally {
      await pool.end();
    }
  });

  it('respects DB_HEALTH_CHECK_TIMEOUT_MS and prefers explicit timeoutMs', async () => {
    const hangingDb = {
      execute: () => new Promise<never>(() => {}),
    } as unknown as Database;

    process.env.DB_HEALTH_CHECK_TIMEOUT_MS = '80';
    const startEnv = Date.now();
    const envOk = await checkDbHealth(hangingDb);
    const elapsedEnv = Date.now() - startEnv;
    expect(envOk).toBe(false);
    expect(elapsedEnv).toBeLessThan(500);

    process.env.DB_HEALTH_CHECK_TIMEOUT_MS = '5000';
    const startOpt = Date.now();
    const optOk = await checkDbHealth(hangingDb, { timeoutMs: 80 });
    const elapsedOpt = Date.now() - startOpt;
    expect(optOk).toBe(false);
    expect(elapsedOpt).toBeLessThan(500);
  });
});
