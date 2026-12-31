import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

  it('trusts reverse proxy headers so Cloud Run HTTPS requests resolve protocol accurately', async () => {
    const app = await buildApp({ checkHealth: async () => true });
    let observedProtocol: string | undefined;
    let observedIp: string | undefined;
    app.get('/__test/protocol', async (request) => {
      observedProtocol = request.protocol;
      observedIp = request.ip;
      return { protocol: request.protocol, ip: request.ip };
    });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/__test/protocol',
        headers: {
          'x-forwarded-proto': 'https',
          // The first entry is client-supplied; Cloud Run appends the real address last.
          'x-forwarded-for': '1.2.3.4, 203.0.113.10',
        },
      });
      expect(res.statusCode).toBe(200);
      expect(observedProtocol).toBe('https');
      expect(observedIp).toBe('203.0.113.10');
      expect(res.json()).toEqual({ protocol: 'https', ip: '203.0.113.10' });
    } finally {
      await app.close();
    }
  });
});

describe('static SPA serving and API 404 boundaries', () => {
  let staticDir = '';

  beforeAll(() => {
    staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'housing-scout-web-'));
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body><div id="root">Housing Scout SPA</div></body></html>',
    );
    fs.writeFileSync(
      path.join(staticDir, 'assets', 'app.js'),
      'console.log("housing-scout-asset");',
    );
  });

  afterAll(() => {
    if (staticDir) {
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it('serves index.html, static assets, SPA fallback routes, and keeps /api/* and /health returning JSON 404', async () => {
    const app = await buildApp({
      checkHealth: async () => true,
      staticDistDir: staticDir,
    });
    try {
      const rootRes = await app.inject({ method: 'GET', url: '/' });
      expect(rootRes.statusCode).toBe(200);
      expect(rootRes.headers['content-type']).toContain('text/html');
      expect(rootRes.body).toContain('Housing Scout SPA');

      const assetRes = await app.inject({ method: 'GET', url: '/assets/app.js' });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.body).toContain('housing-scout-asset');

      const spaRes = await app.inject({ method: 'GET', url: '/hunts/abc/settings' });
      expect(spaRes.statusCode).toBe(200);
      expect(spaRes.headers['content-type']).toContain('text/html');
      expect(spaRes.body).toContain('Housing Scout SPA');

      for (const url of ['/api/unknown', '/api', '/api?foo=bar']) {
        const api404 = await app.inject({ method: 'GET', url });
        expect(api404.statusCode).toBe(404);
        expect(api404.headers['content-type']).toContain('application/json');
        expect(api404.body).not.toContain('Housing Scout SPA');
        expect(api404.json()).toEqual({
          error: {
            code: 'NOT_FOUND',
            message: 'Route not found.',
            requestId: expect.any(String),
          },
        });
      }

      const postHealth = await app.inject({ method: 'POST', url: '/health' });
      expect(postHealth.statusCode).toBe(404);
      expect(postHealth.headers['content-type']).toContain('application/json');
      expect(postHealth.json()).toEqual({
        error: {
          code: 'NOT_FOUND',
          message: 'Route not found.',
          requestId: expect.any(String),
        },
      });

      const healthRes = await app.inject({ method: 'GET', url: '/health' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json()).toEqual({ status: 'ok', database: 'up' });
    } finally {
      await app.close();
    }
  });
});
