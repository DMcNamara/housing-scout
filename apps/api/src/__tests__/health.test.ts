import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';

describe('GET /health', () => {
  it('returns 200 when database health check succeeds', async () => {
    const app = await buildApp({ checkHealth: async () => true });
    try {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok', database: 'up' });
    } finally {
      await app.close();
    }
  });

  it('returns 503 when database health check fails', async () => {
    const app = await buildApp({ checkHealth: async () => false });
    try {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: 'error', database: 'down' });
    } finally {
      await app.close();
    }
  });
});
