import type { Agent } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import {
  createPinnedLookup,
  type FetchLike,
  fetchSafeListingUrl,
  fetchSafeText,
  isPrivateOrReservedIp,
  ManualFetchError,
  SsrfBlockedError,
  validateManualFetchUrl,
} from '../net/ssrf-fetch.js';

function makeStreamResponse(
  body: string | Uint8Array | Uint8Array[],
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  const status = init.status ?? 200;
  const headerMap = new Map(
    Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const chunks = Array.isArray(body)
    ? body
    : [typeof body === 'string' ? Buffer.from(body, 'utf8') : body];

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });

  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    },
    body: stream,
  };
}

/**
 * SSRF & DNS-rebinding defense unit tests.
 * Covers `specs/04-ingestion-adapters.md §4` and `specs/08-observability-security-and-ops.md §2`.
 */
describe('isPrivateOrReservedIp (specs/04 §4, specs/08 §2)', () => {
  it.each([
    '0.0.0.0',
    '0.12.34.56',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.255.255.255',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '::127.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b:1::1',
    '2001:db8::1',
    'fe80::1%eth0',
    'not-an-ip',
  ])('blocks private, reserved, or mapped IP: %s', (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(true);
  });

  it.each([
    '93.184.216.34',
    '1.1.1.1',
    '8.8.8.8',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.255.255',
    '172.32.0.1',
    '2606:2800:220:1:248:1893:25c8:1946',
  ])('allows globally routable public IP: %s', (ip) => {
    expect(isPrivateOrReservedIp(ip)).toBe(false);
  });
});

/**
 * URL validation & scheme/port/credential guardrails.
 * Covers `specs/04-ingestion-adapters.md §4`.
 */
describe('validateManualFetchUrl (specs/04 §4)', () => {
  it('allows valid HTTPS URLs on default port 443', () => {
    expect(validateManualFetchUrl('https://www.lihp.org/rentals/').hostname).toBe('www.lihp.org');
    expect(validateManualFetchUrl('https://www.lihp.org:443/rentals/').hostname).toBe(
      'www.lihp.org',
    );
  });

  it.each([
    'http://www.lihp.org/rentals/',
    'ftp://www.lihp.org/file',
    'https://www.lihp.org:8443/rentals/',
    'https://user:pass@www.lihp.org/rentals/',
    'https://localhost/admin',
    'https://sub.localhost/admin',
    'https://service.local/status',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://internal.api.internal/secret',
    'https://127.0.0.1/admin',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/',
    'https://100.64.0.10/',
    'https://[::1]/',
    'https://[::ffff:169.254.169.254]/',
  ])('blocks unsafe URL: %s', (url) => {
    expect(() => validateManualFetchUrl(url)).toThrow(SsrfBlockedError);
  });

  it('rejects malformed URLs with ManualFetchError INVALID_URL', () => {
    expect(() => validateManualFetchUrl('not a url')).toThrow(ManualFetchError);
  });
});

/**
 * Connect-time IP pinning & DNS rebinding protection.
 * Covers `specs/04-ingestion-adapters.md §4` and `specs/08-observability-security-and-ops.md §2`.
 */
describe('createPinnedLookup & DNS rebinding defense (specs/04 §4)', () => {
  it('returns pinned IP for both single and all-address lookup modes and rejects mismatched hostnames', () => {
    const lookup = createPinnedLookup('example.com', '93.184.216.34', 4);

    lookup('example.com', { all: true }, (err, result) => {
      expect(err).toBeNull();
      expect(result).toEqual([{ address: '93.184.216.34', family: 4 }]);
    });

    lookup('EXAMPLE.COM.', {}, (err, address, family) => {
      expect(err).toBeNull();
      expect(address).toBe('93.184.216.34');
      expect(family).toBe(4);
    });

    lookup('evil.example.com', {}, (err) => {
      expect(err).toBeInstanceOf(SsrfBlockedError);
    });
  });

  it('resolves DNS once per hop and pins validated public IP to defeat DNS rebinding', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 as const }])
      .mockResolvedValueOnce([{ address: '169.254.169.254', family: 4 as const }]);

    const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
      expect(init.redirect).toBe('manual');
      expect(init.dispatcher).toBeDefined();
      return makeStreamResponse(
        '<html><head><title>Safe Apt</title></head><body>1BR $1200</body></html>',
        {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        },
      );
    });

    const result = await fetchSafeListingUrl('https://rebind.example.org/apt', {
      resolveHost,
      fetchImpl,
    });

    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.title).toBe('Safe Apt');
    expect(result.rawText).toContain('1BR $1200');
  });

  it('blocks a hostname if ANY DNS answer is private or reserved', async () => {
    const resolveHost = vi.fn().mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 as const },
      { address: '10.0.0.8', family: 4 as const },
    ]);
    const fetchImpl = vi.fn<FetchLike>();

    await expect(
      fetchSafeListingUrl('https://dual.example.org/apt', { resolveHost, fetchImpl }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/**
 * Redirect validation, body size caps, timeouts, content-type guards, and HTML normalization.
 * Covers `specs/04-ingestion-adapters.md §4`.
 */
describe('fetchSafeListingUrl redirects, limits & parsing (specs/04 §4)', () => {
  it('blocks open redirects to metadata IP before connecting', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async () =>
      makeStreamResponse('', {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      }),
    );

    await expect(
      fetchSafeListingUrl('https://public.example.org/go', { resolveHost, fetchImpl }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('blocks open redirects downgrading to HTTP before connecting', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async () =>
      makeStreamResponse('', {
        status: 301,
        headers: { location: 'http://public.example.org/plain' },
      }),
    );

    await expect(
      fetchSafeListingUrl('https://public.example.org/go', { resolveHost, fetchImpl }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('blocks redirects pointing to a hostname that resolves to a private IP', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 as const }])
      .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async () =>
      makeStreamResponse('', {
        status: 302,
        headers: { location: 'https://internal-hop.example.org/secret' },
      }),
    );

    await expect(
      fetchSafeListingUrl('https://public.example.org/go', { resolveHost, fetchImpl }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('enforces max 3 redirects', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      makeStreamResponse('', {
        status: 302,
        headers: { location: `${url}1` },
      }),
    );

    await expect(
      fetchSafeListingUrl('https://loop.example.org/r', { resolveHost, fetchImpl }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('aborts streaming responses exceeding byte cap even without Content-Length', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async () =>
      makeStreamResponse([Buffer.alloc(600, 'a'), Buffer.alloc(600, 'b')], {
        headers: { 'content-type': 'text/plain' },
      }),
    );

    await expect(
      fetchSafeListingUrl('https://huge.example.org/list', {
        resolveHost,
        fetchImpl,
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });
  });

  it('rejects unsupported binary content types', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async () =>
      makeStreamResponse(Buffer.from('%PDF-1.7'), {
        headers: { 'content-type': 'application/pdf' },
      }),
    );

    await expect(
      fetchSafeListingUrl('https://docs.example.org/brochure.pdf', { resolveHost, fetchImpl }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT_TYPE' });
  });

  it('times out slow responses cleanly', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
      await new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
      return makeStreamResponse('');
    });

    await expect(
      fetchSafeListingUrl('https://slow.example.org/apt', {
        resolveHost,
        fetchImpl,
        timeoutMs: 30,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('applies the timeout to DNS lookup as well', async () => {
    const fetchImpl = vi.fn<FetchLike>();
    await expect(
      fetchSafeListingUrl('https://slow-dns.example/', {
        timeoutMs: 30,
        resolveHost: () => new Promise(() => undefined),
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('destroys the connection agent when the request fails', async () => {
    let agent: Agent | undefined;
    const fetchImpl: FetchLike = async (_url, init) => {
      agent = init.dispatcher as Agent;
      throw new Error('connection reset');
    };
    await expect(
      fetchSafeListingUrl('https://example.org/', {
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(agent?.destroyed).toBe(true);
  });

  it('strips scripts/styles/nav and extracts title and pipe-delimited tables from HTML', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const html = `
      <html>
        <head>
          <title>Mineola Senior Lofts — Affordable 1BR</title>
          <style>.hidden { display: none; }</style>
          <script>alert('xss')</script>
        </head>
        <body>
          <nav>Home | About | Login</nav>
          <main>
            <h1>Mineola Senior Lofts</h1>
            <p>Elevator building for adults 62+. Heat and hot water included.</p>
            <table>
              <tr><th>Bedrooms</th><th>Rent</th></tr>
              <tr><td>1 BR</td><td>$1,250</td></tr>
            </table>
          </main>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `;
    const fetchImpl = vi.fn<FetchLike>(async () =>
      makeStreamResponse(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    );

    const result = await fetchSafeListingUrl('https://lihp.org/rentals/mineola', {
      resolveHost,
      fetchImpl,
    });

    expect(result.title).toBe('Mineola Senior Lofts — Affordable 1BR');
    expect(result.rawText).toContain('Elevator building for adults 62+');
    expect(result.rawText).toContain('1 BR | $1,250');
    expect(result.rawText).not.toContain('alert(');
    expect(result.rawText).not.toContain('Home | About | Login');
    expect(result.rawText).not.toContain('Copyright 2026');
  });
});

/**
 * POST JSON & redirect semantics for SSRF-hardened `fetchSafeText`.
 * Covers `specs/04-ingestion-adapters.md §2` & `§4`.
 */
describe('fetchSafeText POST JSON & redirects (specs/04 §2, §4)', () => {
  it('sends POST JSON with content-type and accepts JSON response', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>(async (_url, init) => {
      expect(init.method).toBe('POST');
      expect(init.headers['content-type']).toBe('application/json');
      expect(init.headers.accept).toBe('application/json');
      expect(init.body).toBe('{"HouseholdType":2}');
      return makeStreamResponse('{"rentals":[]}', {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    });

    const result = await fetchSafeText('https://api.example.org/search', {
      method: 'POST',
      body: '{"HouseholdType":2}',
      contentTypeHeader: 'application/json',
      allowedContentTypes: ['application/json'],
      acceptHeader: 'application/json',
      resolveHost,
      fetchImpl,
    });

    expect(result.bodyText).toBe('{"rentals":[]}');
    expect(result.contentType).toBe('application/json');
  });

  it('blocks POST requests targeting private or metadata IPs before connecting', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '169.254.169.254', family: 4 as const }]);
    const fetchImpl = vi.fn<FetchLike>();

    await expect(
      fetchSafeText('https://meta.example.org/api', {
        method: 'POST',
        body: '{}',
        contentTypeHeader: 'application/json',
        allowedContentTypes: ['application/json'],
        resolveHost,
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('switches POST to GET and drops body/content-type on 303 redirect', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const calls: Array<{ method: string; body?: string; contentType?: string }> = [];
    const fetchImpl = vi.fn<FetchLike>(async (url, init) => {
      calls.push({
        method: init.method,
        body: init.body,
        contentType: init.headers['content-type'],
      });
      if (url.endsWith('/start')) {
        return makeStreamResponse('', {
          status: 303,
          headers: { location: 'https://api.example.org/done' },
        });
      }
      return makeStreamResponse('{"ok":true}', {
        headers: { 'content-type': 'application/json' },
      });
    });

    const result = await fetchSafeText('https://api.example.org/start', {
      method: 'POST',
      body: '{"x":1}',
      contentTypeHeader: 'application/json',
      allowedContentTypes: ['application/json'],
      resolveHost,
      fetchImpl,
    });

    expect(result.bodyText).toBe('{"ok":true}');
    expect(calls).toEqual([
      { method: 'POST', body: '{"x":1}', contentType: 'application/json' },
      { method: 'GET', body: undefined, contentType: undefined },
    ]);
  });

  it('preserves POST method, body, and content-type on 307 redirect', async () => {
    const resolveHost = vi
      .fn()
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 as const }]);
    const calls: Array<{ method: string; body?: string; contentType?: string }> = [];
    const fetchImpl = vi.fn<FetchLike>(async (url, init) => {
      calls.push({
        method: init.method,
        body: init.body,
        contentType: init.headers['content-type'],
      });
      if (url.endsWith('/start')) {
        return makeStreamResponse('', {
          status: 307,
          headers: { location: 'https://api.example.org/next' },
        });
      }
      return makeStreamResponse('{"ok":true}', {
        headers: { 'content-type': 'application/json' },
      });
    });

    const result = await fetchSafeText('https://api.example.org/start', {
      method: 'POST',
      body: '{"x":1}',
      contentTypeHeader: 'application/json',
      allowedContentTypes: ['application/json'],
      resolveHost,
      fetchImpl,
    });

    expect(result.bodyText).toBe('{"ok":true}');
    expect(calls).toEqual([
      { method: 'POST', body: '{"x":1}', contentType: 'application/json' },
      { method: 'POST', body: '{"x":1}', contentType: 'application/json' },
    ]);
  });
});
