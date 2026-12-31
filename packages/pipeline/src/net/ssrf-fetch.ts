import dns from 'node:dns';
import net from 'node:net';
import * as cheerio from 'cheerio';
import { Agent, type Dispatcher, fetch as undiciFetch } from 'undici';
import { htmlToListingText, truncateUtf8Bytes } from '../text/html-to-text.js';

export const DEFAULT_MANUAL_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_MANUAL_FETCH_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MANUAL_FETCH_MAX_REDIRECTS = 3;
export const DEFAULT_MANUAL_FETCH_USER_AGENT =
  'HousingScout/1.0 (+https://github.com/DMcNamara/housing-scout)';

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_CONTENT_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain'];

const BLOCKED_HOSTNAMES = new Set(['localhost', 'metadata.google.internal', 'metadata.goog']);

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal'];

export class SsrfBlockedError extends Error {
  readonly code = 'SSRF_BLOCKED' as const;

  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export type ManualFetchErrorCode =
  | 'INVALID_URL'
  | 'TOO_MANY_REDIRECTS'
  | 'TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'UNSUPPORTED_CONTENT_TYPE'
  | 'UPSTREAM_HTTP_ERROR'
  | 'NETWORK_ERROR';

export class ManualFetchError extends Error {
  readonly code: ManualFetchErrorCode;
  readonly statusCode?: number;

  constructor(code: ManualFetchErrorCode, message: string, statusCode?: number) {
    super(message);
    this.name = 'ManualFetchError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupAll = (hostname: string) => Promise<ResolvedAddress[]>;

export type FetchLike = (
  input: string,
  init: {
    method: 'GET' | 'POST';
    redirect: 'manual';
    dispatcher: Dispatcher;
    signal: AbortSignal;
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
}>;

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  resolveHost?: DnsLookupAll;
  fetchImpl?: FetchLike;
}

export interface SafeTextFetchOptions extends SafeFetchOptions {
  method?: 'GET' | 'POST';
  body?: string;
  contentTypeHeader?: string;
  allowedContentTypes?: readonly string[];
  acceptHeader?: string;
  signal?: AbortSignal;
}

export interface SafeFetchedText {
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  contentType: string;
  byteLength: number;
}

export interface SafeFetchedListing {
  finalUrl: string;
  title: string;
  rawText: string;
  contentType: string;
  byteLength: number;
}

// ---------------------------------------------------------------------------
// IP parsing & private/reserved CIDR blocking
// ---------------------------------------------------------------------------

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value >>> 0;
}

function isInIpv4Cidr(addr: number, baseIp: string, prefixLen: number): boolean {
  const base = parseIpv4ToUint32(baseIp);
  if (base === null) return false;
  if (prefixLen === 0) return true;
  const mask = (0xffff_ffff << (32 - prefixLen)) >>> 0;
  return (addr & mask) === (base & mask);
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local & cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved
];

function parseIpv6ToBigInt(ip: string): bigint | null {
  const normalized = ip.toLowerCase();
  if (normalized.includes('%')) return null;

  let working = normalized;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:169.254.169.254) into two 16-bit hex groups.
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const tailIpv4 = parseIpv4ToUint32(working.slice(lastColon + 1));
    if (tailIpv4 === null) return null;
    const hi = ((tailIpv4 >>> 16) & 0xffff).toString(16);
    const lo = (tailIpv4 & 0xffff).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const leftGroups = halves[0] ? halves[0].split(':') : [];
  const rightGroups = halves.length === 2 && halves[1] ? halves[1].split(':') : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - (leftGroups.length + rightGroups.length);
    if (missing < 1) return null;
    groups = [...leftGroups, ...Array<string>(missing).fill('0'), ...rightGroups];
  } else {
    if (leftGroups.length !== 8) return null;
    groups = leftGroups;
  }

  let result = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    result = (result << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return result;
}

function isInIpv6Cidr(addr: bigint, baseIp: string, prefixLen: number): boolean {
  const base = parseIpv6ToBigInt(baseIp);
  if (base === null) return false;
  if (prefixLen === 0) return true;
  const shift = BigInt(128 - prefixLen);
  return addr >> shift === base >> shift;
}

const BLOCKED_IPV6_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // deprecated IPv4-compatible
  ['::ffff:0:0', 96], // all IPv4-mapped IPv6
  ['64:ff9b::', 96], // NAT64 well-known
  ['64:ff9b:1::', 48], // NAT64 local-use
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];

/**
 * Returns `true` if `ip` is private, loopback, link-local, CGNAT, multicast,
 * IPv4-mapped IPv6, NAT64, documentation, or invalid.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  if (!ip || ip.includes('%')) {
    return true;
  }
  const family = net.isIP(ip);
  if (family === 4) {
    const addr = parseIpv4ToUint32(ip);
    if (addr === null) return true;
    return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => isInIpv4Cidr(addr, base, prefix));
  }
  if (family === 6) {
    const addr = parseIpv6ToBigInt(ip);
    if (addr === null) return true;
    return BLOCKED_IPV6_CIDRS.some(([base, prefix]) => isInIpv6Cidr(addr, base, prefix));
  }
  return true;
}

function getBareHostname(url: URL): string {
  const lower = url.hostname.toLowerCase();
  const unbracketed = lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower;
  return unbracketed.replace(/\.+$/, '');
}

/**
 * Validates that a manual URL is strictly `https:` on port 443, has no embedded
 * credentials, and does not target a blocked local hostname or private IP literal.
 */
export function validateManualFetchUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ManualFetchError('INVALID_URL', 'Please enter a valid HTTPS website address.');
  }

  if (parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('Only secure HTTPS website links are allowed.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfBlockedError('Website links with embedded login credentials are not allowed.');
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw new SsrfBlockedError('Only standard HTTPS links (port 443) are allowed.');
  }

  const host = getBareHostname(parsed);
  if (!host) {
    throw new ManualFetchError('INVALID_URL', 'Please enter a valid HTTPS website address.');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new SsrfBlockedError('This website address is blocked for security reasons.');
  }

  if (net.isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    throw new SsrfBlockedError('Private or internal network addresses are not allowed.');
  }

  return parsed;
}

async function defaultResolveHost(hostname: string): Promise<ResolvedAddress[]> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records
    .filter((r): r is { address: string; family: 4 | 6 } => r.family === 4 || r.family === 6)
    .map((r) => ({ address: r.address, family: r.family }));
}

/**
 * Resolves `hostname` once, validates every returned address is globally routable,
 * and returns the first validated address for connect-time IP pinning.
 */
export async function resolveAndValidateHost(
  hostname: string,
  resolveHost: DnsLookupAll = defaultResolveHost,
): Promise<ResolvedAddress> {
  const bare = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  const literalFamily = net.isIP(bare);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isPrivateOrReservedIp(bare)) {
      throw new SsrfBlockedError('Private or internal network addresses are not allowed.');
    }
    return { address: bare, family: literalFamily };
  }

  let addresses: ResolvedAddress[];
  try {
    addresses = await resolveHost(bare);
  } catch {
    throw new ManualFetchError(
      'NETWORK_ERROR',
      'Could not look up that website address. Please check the link or paste the listing text instead.',
    );
  }

  if (addresses.length === 0) {
    throw new SsrfBlockedError('Website hostname did not resolve to a public address.');
  }

  for (const record of addresses) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new SsrfBlockedError('Website resolved to a private or blocked network address.');
    }
  }

  return addresses[0] as ResolvedAddress;
}

/**
 * Creates a `net.LookupFunction` pinned to a single pre-validated IP address so
 * short-TTL DNS records cannot rebind between validation and TCP connect.
 */
export function createPinnedLookup(
  expectedHostname: string,
  pinnedAddress: string,
  pinnedFamily: 4 | 6,
): net.LookupFunction {
  const expected = expectedHostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  return (hostname, options, callback) => {
    const actual = hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    if (actual !== expected) {
      callback(new SsrfBlockedError('Unexpected hostname during pinned connection.'), '', 4);
      return;
    }
    if (typeof options === 'object' && options !== null && options.all === true) {
      callback(null, [{ address: pinnedAddress, family: pinnedFamily }]);
      return;
    }
    callback(null, pinnedAddress, pinnedFamily);
  };
}

function isAllowedContentType(
  rawHeader: string | null,
  allowedContentTypes: readonly string[] = ALLOWED_CONTENT_TYPES,
): { allowed: boolean; normalized: string } {
  if (!rawHeader) {
    return { allowed: true, normalized: allowedContentTypes[0] ?? 'text/html' };
  }
  const normalized = rawHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!normalized) {
    return { allowed: true, normalized: allowedContentTypes[0] ?? 'text/html' };
  }
  return {
    allowed: allowedContentTypes.includes(normalized),
    normalized,
  };
}

function extractTitleFromHtml(html: string, fallbackUrl: URL): string {
  const $ = cheerio.load(html);
  const titleCandidate =
    $('title').first().text().trim() || $('h1').first().text().trim() || fallbackUrl.hostname;
  return titleCandidate.replace(/\s+/g, ' ').slice(0, 200);
}

function deriveTitleFromText(text: string, fallbackUrl: URL): string {
  const firstLine = text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return fallbackUrl.hostname;
  return firstLine.slice(0, 200);
}

function createTimeoutError(): ManualFetchError {
  return new ManualFetchError(
    'TIMEOUT',
    'That website took too long to respond. Please paste the listing text instead.',
  );
}

/** Rejects with a `TIMEOUT` error if `signal` aborts first (`dns.lookup` itself cannot be aborted). */
function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createTimeoutError());
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function isAbortTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

async function readBodyWithByteCap(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ buffer: Buffer; byteLength: number }> {
  if (!body) {
    return { buffer: Buffer.alloc(0), byteLength: 0 };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw createTimeoutError();
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ManualFetchError(
          'RESPONSE_TOO_LARGE',
          'That webpage is too large to read safely. Please paste the listing text instead.',
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return { buffer: Buffer.concat(chunks, totalBytes), byteLength: totalBytes };
}

const CAPTURED_RESPONSE_HEADERS = [
  'content-type',
  'x-wp-total',
  'x-wp-totalpages',
  'link',
  'last-modified',
] as const;

/**
 * Fetches an arbitrary HTTPS URL as UTF-8 text (HTML, plain text, or JSON) with strict SSRF protection:
 * - HTTPS on port 443 only
 * - DNS validation + connect-time IP pinning via `undici` `Agent`
 * - Manual redirect handling (max 3 hops), re-validating every hop before connect
 * - 10s total timeout (combined with optional caller `AbortSignal`) and 2 MB streaming body cap
 */
export async function fetchSafeText(
  rawUrl: string,
  options: SafeTextFetchOptions = {},
): Promise<SafeFetchedText> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_MANUAL_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MANUAL_FETCH_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MANUAL_FETCH_MAX_REDIRECTS;
  const userAgent = options.userAgent ?? DEFAULT_MANUAL_FETCH_USER_AGENT;
  const allowedContentTypes = options.allowedContentTypes ?? ALLOWED_CONTENT_TYPES;
  const acceptHeader =
    options.acceptHeader ?? 'text/html, text/plain;q=0.9, application/xhtml+xml;q=0.8';
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const fetchImpl: FetchLike = options.fetchImpl ?? (undiciFetch as unknown as FetchLike);

  const deadlineMs = Date.now() + timeoutMs;
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort(new DOMException('Safe fetch timed out', 'TimeoutError'));
  }, timeoutMs);

  const externalSignal = options.signal;
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new DOMException('Request aborted', 'AbortError'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let nextUrl = rawUrl;
  let currentMethod: 'GET' | 'POST' = options.method ?? 'GET';
  let currentBody: string | undefined = options.body;
  let redirects = 0;

  try {
    while (true) {
      const currentUrl = validateManualFetchUrl(nextUrl);
      const bareHost = getBareHostname(currentUrl);
      const pinned = await raceWithAbort(
        resolveAndValidateHost(bareHost, resolveHost),
        controller.signal,
      );

      const remainingMs = Math.max(1, deadlineMs - Date.now());
      const agent = new Agent({
        connect: {
          timeout: remainingMs,
          lookup: createPinnedLookup(bareHost, pinned.address, pinned.family),
        },
      });

      const requestHeaders: Record<string, string> = {
        'user-agent': userAgent,
        accept: acceptHeader,
        ...(currentMethod === 'POST' && currentBody !== undefined && options.contentTypeHeader
          ? { 'content-type': options.contentTypeHeader }
          : {}),
      };

      let response: Awaited<ReturnType<FetchLike>>;
      try {
        response = await fetchImpl(currentUrl.toString(), {
          method: currentMethod,
          redirect: 'manual',
          dispatcher: agent,
          signal: controller.signal,
          headers: requestHeaders,
          ...(currentMethod === 'POST' && currentBody !== undefined ? { body: currentBody } : {}),
        });
      } catch (err) {
        await agent.destroy().catch(() => undefined);
        if (err instanceof SsrfBlockedError || err instanceof ManualFetchError) {
          throw err;
        }
        if (controller.signal.aborted || isAbortTimeoutError(err)) {
          throw createTimeoutError();
        }
        throw new ManualFetchError(
          'NETWORK_ERROR',
          'Could not connect to that website. Please check the link or paste the listing text instead.',
        );
      }

      if (REDIRECT_STATUS_CODES.has(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        await agent.close().catch(() => undefined);

        const location = response.headers.get('location');
        if (!location) {
          throw new ManualFetchError(
            'UPSTREAM_HTTP_ERROR',
            'The website redirected to an empty address. Please paste the listing text instead.',
            response.status,
          );
        }
        if (redirects >= maxRedirects) {
          throw new ManualFetchError(
            'TOO_MANY_REDIRECTS',
            'That website redirected too many times. Please open it and paste the listing text instead.',
          );
        }
        if (response.status === 301 || response.status === 302 || response.status === 303) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        redirects += 1;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new ManualFetchError(
            'INVALID_URL',
            'The website redirected to an invalid address. Please paste the listing text instead.',
          );
        }
        continue;
      }

      try {
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new ManualFetchError(
            'UPSTREAM_HTTP_ERROR',
            `That website returned an error (HTTP ${response.status}). Please paste the listing text instead.`,
            response.status,
          );
        }

        const contentTypeInfo = isAllowedContentType(
          response.headers.get('content-type'),
          allowedContentTypes,
        );
        if (!contentTypeInfo.allowed) {
          await response.body?.cancel().catch(() => undefined);
          throw new ManualFetchError(
            'UNSUPPORTED_CONTENT_TYPE',
            'That link is not a standard webpage or text listing. Please paste the listing text instead.',
          );
        }

        const contentLengthHeader = response.headers.get('content-length');
        if (contentLengthHeader) {
          const parsedLength = Number(contentLengthHeader);
          if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
            await response.body?.cancel().catch(() => undefined);
            throw new ManualFetchError(
              'RESPONSE_TOO_LARGE',
              'That webpage is too large to read safely. Please paste the listing text instead.',
            );
          }
        }

        const { buffer, byteLength } = await readBodyWithByteCap(
          response.body,
          maxBytes,
          controller.signal,
        );

        const headers: Record<string, string> = {};
        for (const name of CAPTURED_RESPONSE_HEADERS) {
          const value = response.headers.get(name);
          if (value !== null) {
            headers[name] = value;
          }
        }

        return {
          finalUrl: currentUrl.toString(),
          status: response.status,
          headers,
          bodyText: buffer.toString('utf8'),
          contentType: contentTypeInfo.normalized,
          byteLength,
        };
      } catch (err) {
        if (err instanceof SsrfBlockedError || err instanceof ManualFetchError) {
          throw err;
        }
        if (controller.signal.aborted || isAbortTimeoutError(err)) {
          throw createTimeoutError();
        }
        throw new ManualFetchError(
          'NETWORK_ERROR',
          'Could not read the listing page. Please paste the listing text instead.',
        );
      } finally {
        await agent.close().catch(() => undefined);
      }
    }
  } finally {
    clearTimeout(timeoutHandle);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Fetches an arbitrary listing URL with strict SSRF protection and converts it
 * into normalized plain text suited for LLM extraction and storage.
 */
export async function fetchSafeListingUrl(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchedListing> {
  const fetched = await fetchSafeText(rawUrl, options);
  const currentUrl = new URL(fetched.finalUrl);
  const isPlainText = fetched.contentType === 'text/plain';

  const rawText = isPlainText
    ? truncateUtf8Bytes(
        fetched.bodyText
          .replace(/\r\n/g, '\n')
          .replace(/[ \t\f\v]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim(),
      )
    : htmlToListingText(fetched.bodyText);

  const title = isPlainText
    ? deriveTitleFromText(rawText, currentUrl)
    : extractTitleFromHtml(fetched.bodyText, currentUrl);

  return {
    finalUrl: fetched.finalUrl,
    title,
    rawText,
    contentType: fetched.contentType,
    byteLength: fetched.byteLength,
  };
}
