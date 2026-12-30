import * as cheerio from 'cheerio';
import {
  fetchSafeText,
  type SafeFetchedText,
  type SafeTextFetchOptions,
  validateManualFetchUrl,
} from '../net/ssrf-fetch.js';
import { detectListingLocation } from '../stages/listing-location.js';
import { htmlToListingText } from '../text/html-to-text.js';
import type { AdapterExecutionContext, IngestionAdapter, RawCandidate } from './types.js';

export const DEFAULT_LIHP_BASE_URL = 'https://www.lihp.org';
export const DEFAULT_LIHP_REQUEST_DELAY_MS = 1_100;
const DEFAULT_MAX_PAGES = 5;
const DEFAULT_MAX_LISTINGS = 50;
const CLOSED_NOTICE = 'The application period is now closed.';
const LIHP_OFFICE_ADDRESS_RE = /\b180\s+oser\s+ave/i;

export type LihpFetchMode = 'auto' | 'wp_rest' | 'html';

export interface LihpAdapterConfig {
  baseUrl: string;
  mode: LihpFetchMode;
  includeClosed: boolean;
  maxPages: number;
  maxListings: number;
  requestDelayMs: number;
}

export interface LihpAdapterOptions {
  fetchText?: (url: string, options?: SafeTextFetchOptions) => Promise<SafeFetchedText>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => Date;
  defaultRequestDelayMs?: number;
}

export interface LihpIndexEntry {
  url: string;
  slug: string;
  title: string;
  isClosed: boolean;
}

export interface ParsedLihpIndex {
  entries: LihpIndexEntry[];
  nextPageUrl: string | null;
}

interface WpProjectRecord {
  id?: number;
  slug?: string;
  status?: string;
  link?: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
  class_list?: string[];
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function decodeHtmlText(raw: string): string {
  const $ = cheerio.load(`<span>${raw}</span>`);
  return $('span').text().replace(/\s+/g, ' ').trim();
}

/**
 * Extracts a canonical slug from a LIHP project URL (e.g. `/project/chelsea-commons/` -> `chelsea-commons`).
 */
export function extractLihpSlug(urlOrSlug: string): string | null {
  const trimmed = urlOrSlug.trim();
  if (!trimmed) return null;
  const projectMatch = /\/project\/([^/?#]+)/i.exec(trimmed);
  const candidate = projectMatch?.[1] ?? trimmed;
  const normalized = candidate
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(value)));
}

function parseLihpConfig(
  rawConfig: Record<string, unknown>,
  defaultDelayMs: number,
): LihpAdapterConfig {
  const rawBaseUrl =
    typeof rawConfig.baseUrl === 'string' && rawConfig.baseUrl.trim().length > 0
      ? rawConfig.baseUrl.trim()
      : DEFAULT_LIHP_BASE_URL;
  // Validate HTTPS/non-private host before issuing any network requests.
  const validated = validateManualFetchUrl(rawBaseUrl);
  const baseUrl = validated.toString().replace(/\/+$/, '');

  const rawMode = rawConfig.mode;
  const mode: LihpFetchMode =
    rawMode === 'wp_rest' || rawMode === 'html' || rawMode === 'auto' ? rawMode : 'auto';

  const includeClosed = rawConfig.includeClosed === true;
  const maxPages = clampInt(rawConfig.maxPages, DEFAULT_MAX_PAGES, 1, 10);
  const maxListings = clampInt(rawConfig.maxListings, DEFAULT_MAX_LISTINGS, 1, 100);
  const requestDelayMs = clampInt(rawConfig.requestDelayMs, defaultDelayMs, 0, 10_000);

  return { baseUrl, mode, includeClosed, maxPages, maxListings, requestDelayMs };
}

function extractRentFromCellText(text: string): number | null {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned === '-' || cleaned === '—') {
    return null;
  }
  const match = /\$\s*([\d,]+(?:\.\d{2})?)/.exec(cleaned);
  if (!match?.[1]) {
    return null;
  }
  const value = Math.round(Number(match[1].replace(/,/g, '')));
  if (!Number.isFinite(value) || value < 200 || value > 20_000) {
    return null;
  }
  return value;
}

function extractListedRentHint($: cheerio.CheerioAPI): number | undefined {
  let lowest: number | null = null;

  $('td[data-label]').each((_idx, el) => {
    const label = ($(el).attr('data-label') ?? '').toLowerCase();
    if (!label.includes('rent')) return;
    const rent = extractRentFromCellText($(el).text());
    if (rent !== null && (lowest === null || rent < lowest)) {
      lowest = rent;
    }
  });

  if (lowest !== null) {
    return lowest;
  }

  $('table').each((_tableIdx, table) => {
    const headerCells = $(table).find('thead th, tr:first-child th');
    let rentColIdx = -1;
    headerCells.each((colIdx, th) => {
      if (/monthly\s+rent|\brent\b/i.test($(th).text()) && rentColIdx === -1) {
        rentColIdx = colIdx;
      }
    });
    if (rentColIdx === -1) return;

    $(table)
      .find('tbody tr')
      .each((_rowIdx, tr) => {
        const cell = $(tr).children('td, th').eq(rentColIdx);
        if (cell.length === 0) return;
        const rent = extractRentFromCellText(cell.text());
        if (rent !== null && (lowest === null || rent < lowest)) {
          lowest = rent;
        }
      });
  });

  return lowest ?? undefined;
}

const STREET_SUFFIX_PATTERN =
  '(?:Street|St\\.?|Avenue|Ave\\.?|Road|Rd\\.?|Boulevard|Blvd\\.?|Drive|Dr\\.?|Lane|Ln\\.?|Court|Ct\\.?|Place|Pl\\.?|Terrace|Ter\\.?|Parkway|Pkwy\\.?|Highway|Hwy\\.?|Turnpike|Tpke\\.?)';

const LOCATED_AT_RE = new RegExp(
  `\\blocated\\s+at\\s+(\\d{1,6}\\s+[A-Za-z0-9.'-]+(?:\\s+[A-Za-z0-9.'-]+){0,4}?\\s+${STREET_SUFFIX_PATTERN})(?![A-Za-z])`,
  'i',
);

const STANDALONE_STREET_LINE_RE = new RegExp(
  `^(\\d{1,6}\\s+[A-Za-z0-9.'-]+(?:\\s+[A-Za-z0-9.'-]+){0,4}?\\s+${STREET_SUFFIX_PATTERN})(?![A-Za-z])$`,
  'im',
);

const LIHP_OFFICE_HEADER_RE =
  /^(?:long\s+island\s+housing\s+partnership(?:\s*\(lihp\))?|lihp)\s*:?$/i;
const LIHP_OFFICE_CONT_RE = /\b(?:hauppauge|11788|suite\s+800|\(?631\)?[\s.-]*435[\s.-]*4710)\b/i;

/**
 * Removes LIHP's Hauppauge office block (e.g. `LIHP\n180 Oser Avenue, Suite 800\nHauppauge, NY 11788`)
 * so its street/town/ZIP never overrides the actual apartment listing's location.
 */
function stripLihpOfficeBlock(text: string): string {
  const lines = text.split('\n');
  const drop = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    if (!LIHP_OFFICE_ADDRESS_RE.test(lines[i] ?? '')) continue;
    drop.add(i);
    if (i > 0 && LIHP_OFFICE_HEADER_RE.test((lines[i - 1] ?? '').trim())) {
      drop.add(i - 1);
    }
    for (let offset = 1; offset <= 2; offset += 1) {
      const nextIdx = i + offset;
      if (nextIdx >= lines.length) break;
      const nextLine = (lines[nextIdx] ?? '').trim();
      if (nextLine.length > 0 && LIHP_OFFICE_CONT_RE.test(nextLine)) {
        drop.add(nextIdx);
      } else {
        break;
      }
    }
  }
  return lines.filter((_line, idx) => !drop.has(idx)).join('\n');
}

function extractAddressAndZip(text: string): { address?: string; postalCode?: string } {
  const withoutOffice = stripLihpOfficeBlock(text);

  let address: string | undefined;
  const locatedMatch = LOCATED_AT_RE.exec(withoutOffice);
  if (locatedMatch?.[1]) {
    address = locatedMatch[1].replace(/\s+/g, ' ').trim();
  } else {
    const lineMatch = STANDALONE_STREET_LINE_RE.exec(withoutOffice);
    if (lineMatch?.[1]) {
      address = lineMatch[1].replace(/\s+/g, ' ').trim();
    }
  }

  const zipMatch = /\b(?:NY|N\.Y\.|New York)\s*,?\s+(\d{5})(?:-\d{4})?\b/i.exec(withoutOffice);
  const postalCode = zipMatch?.[1];

  return {
    ...(address ? { address } : {}),
    ...(postalCode ? { postalCode } : {}),
  };
}

function parseLocationHintText(raw: string): { municipality?: string; state?: string } {
  const detected = detectListingLocation(raw);
  if (!detected) {
    return {};
  }
  const municipality = detected.municipality ?? detected.countyOrBorough;
  return {
    ...(municipality ? { municipality } : {}),
    ...(detected.state ? { state: detected.state } : {}),
  };
}

export interface ParseLihpDetailOptions {
  url: string;
  slug?: string;
  fallbackTitle?: string;
  isClosed?: boolean;
  fetchedAt?: string;
}

/**
 * Parses a LIHP project detail HTML snippet (or WP REST `content.rendered` fragment)
 * into a normalized `RawCandidate`.
 */
export function parseLihpDetailHtml(html: string, options: ParseLihpDetailOptions): RawCandidate {
  const $ = cheerio.load(html);
  const mainArea = $('#et-main-area');
  const articleEl = $('article').first();
  const mainEl = $('main').first();
  const scopedHtml =
    (mainArea.length ? mainArea.html() : null) ??
    (articleEl.length ? articleEl.html() : null) ??
    (mainEl.length ? mainEl.html() : null) ??
    html;
  const $scoped = cheerio.load(scopedHtml);

  const headingTitle =
    $scoped('.et_pb_heading h2, .et_pb_heading h1, h2.et_pb_module_header, h1.entry-title')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim() ||
    $('title').first().text().split('|')[0]?.replace(/\s+/g, ' ').trim() ||
    '';

  const title = (headingTitle || options.fallbackTitle || 'LIHP Rental Listing').slice(0, 200);
  const slug =
    options.slug ?? extractLihpSlug(options.url) ?? title.toLowerCase().replace(/\W+/g, '-');

  let rawText = htmlToListingText(scopedHtml);
  if (options.isClosed && !/application period is now closed/i.test(rawText)) {
    rawText = `${CLOSED_NOTICE}\n${rawText}`;
  }

  const blurbLocation = $scoped('.pro_blurb h5').first().text().replace(/\s+/g, ' ').trim();
  const location = (blurbLocation ? parseLocationHintText(blurbLocation) : null) ?? {};
  const textWithoutOffice = stripLihpOfficeBlock(rawText);
  const fallbackLocation =
    location.state && location.municipality
      ? location
      : parseLocationHintText(`${title}\n${textWithoutOffice}`);

  const { address, postalCode } = extractAddressAndZip(textWithoutOffice);
  const listedRentHint = extractListedRentHint($scoped);

  return {
    externalId: `lihp:${slug}`,
    sourceType: 'lihp',
    url: options.url,
    title,
    rawText,
    ...(address ? { address } : {}),
    ...(fallbackLocation.municipality ? { municipality: fallbackLocation.municipality } : {}),
    ...(fallbackLocation.state ? { state: fallbackLocation.state } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(listedRentHint !== undefined ? { listedRentHint } : {}),
    fetchedAt: options.fetchedAt ?? new Date().toISOString(),
  };
}

/**
 * Parses a LIHP rentals listing or active-tag archive HTML page into rental project links,
 * explicitly excluding site navigation `.menu-item` links and (by default) closed programs.
 */
export function parseLihpIndexHtml(
  html: string,
  baseUrl: string,
  options: { includeClosed?: boolean } = {},
): ParsedLihpIndex {
  const includeClosed = options.includeClosed === true;
  const $ = cheerio.load(html);
  const seenSlugs = new Set<string>();
  const entries: LihpIndexEntry[] = [];

  $('article.project_category-rentals, .df-cpt-item.project_category-rentals').each((_idx, el) => {
    const $el = $(el);
    if ($el.closest('.menu-item').length > 0) {
      return;
    }

    const classes = ($el.attr('class') ?? '').split(/\s+/);
    const isClosed = classes.includes('project_tag-closed');
    if (isClosed && !includeClosed) {
      return;
    }

    const linkEl = $el.find('a[href*="/project/"]').first();
    const href = linkEl.attr('href');
    if (!href) return;

    let resolvedUrl: string;
    try {
      resolvedUrl = new URL(href, baseUrl).toString();
    } catch {
      return;
    }

    const slug = extractLihpSlug(resolvedUrl);
    if (!slug || seenSlugs.has(slug)) return;
    seenSlugs.add(slug);

    const title =
      $el.find('h1, h2, h3').first().text().replace(/\s+/g, ' ').trim() ||
      linkEl.text().replace(/\s+/g, ' ').trim() ||
      slug;

    entries.push({ url: resolvedUrl, slug, title, isClosed });
  });

  let nextPageUrl: string | null = null;
  const nextHref = $('a.next.page-numbers, a[rel="next"], .nav-previous a').first().attr('href');
  if (nextHref) {
    try {
      nextPageUrl = new URL(nextHref, baseUrl).toString();
    } catch {
      nextPageUrl = null;
    }
  }

  return { entries, nextPageUrl };
}

function isWpRentalProject(record: WpProjectRecord): boolean {
  if (record.status !== 'publish') return false;
  const classes = Array.isArray(record.class_list) ? record.class_list : [];
  if (classes.length > 0) {
    return classes.includes('project_category-rentals');
  }
  const title = record.title?.rendered ?? '';
  return (
    /\brental\b/i.test(title) && !/\bhomeownership\b|\bdown payment\b|\bassistance\b/i.test(title)
  );
}

/**
 * Primary v1 adapter for Long Island Housing Partnership (`lihp.org/rentals/`).
 *
 * Uses WordPress REST JSON (`/wp-json/wp/v2/project`) as the primary listing source
 * because the initial `/rentals/` page only renders 9 projects behind an AJAX "Load More"
 * control. Falls back to HTML archive + detail crawling if WP REST is unavailable.
 */
export class LihpAdapter implements IngestionAdapter {
  readonly adapterType = 'lihp' as const;
  private readonly fetchTextFn: (
    url: string,
    options?: SafeTextFetchOptions,
  ) => Promise<SafeFetchedText>;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly nowFn: () => Date;
  private readonly defaultRequestDelayMs: number;

  constructor(options: LihpAdapterOptions = {}) {
    this.fetchTextFn = options.fetchText ?? fetchSafeText;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.nowFn = options.now ?? (() => new Date());
    this.defaultRequestDelayMs = options.defaultRequestDelayMs ?? DEFAULT_LIHP_REQUEST_DELAY_MS;
  }

  async fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]> {
    const config = parseLihpConfig(ctx.config, this.defaultRequestDelayMs);

    if (config.mode === 'wp_rest') {
      return this.fetchViaWpRest(config, ctx.signal);
    }
    if (config.mode === 'html') {
      return this.fetchViaHtml(config, ctx.signal);
    }

    try {
      return await this.fetchViaWpRest(config, ctx.signal);
    } catch (err) {
      if (ctx.signal.aborted) {
        throw err;
      }
      return this.fetchViaHtml(config, ctx.signal);
    }
  }

  private async fetchViaWpRest(
    config: LihpAdapterConfig,
    signal: AbortSignal,
  ): Promise<RawCandidate[]> {
    const candidates: RawCandidate[] = [];
    const seenIds = new Set<string>();
    const fetchedAt = this.nowFn().toISOString();

    for (let page = 1; page <= config.maxPages; page += 1) {
      if (signal.aborted || candidates.length >= config.maxListings) {
        break;
      }
      if (page > 1) {
        await this.sleepFn(config.requestDelayMs, signal);
      }

      const apiUrl = `${config.baseUrl}/wp-json/wp/v2/project?per_page=100&page=${page}`;
      const response = await this.fetchTextFn(apiUrl, {
        allowedContentTypes: ['application/json', 'text/plain'],
        acceptHeader: 'application/json, text/plain;q=0.5',
        signal,
      });

      const parsed = JSON.parse(response.bodyText) as unknown;
      if (!Array.isArray(parsed)) {
        throw new Error('LIHP WordPress REST response was not a JSON array.');
      }

      for (const item of parsed) {
        if (candidates.length >= config.maxListings) break;
        const record = item as WpProjectRecord;
        if (!isWpRentalProject(record)) continue;

        const classes = Array.isArray(record.class_list) ? record.class_list : [];
        const isClosed = classes.includes('project_tag-closed');
        if (isClosed && !config.includeClosed) continue;

        const link =
          typeof record.link === 'string' && record.link.trim() ? record.link.trim() : null;
        const slug =
          extractLihpSlug(record.slug ?? link ?? '') ?? (record.id ? String(record.id) : null);
        if (!slug) continue;

        const externalId = `lihp:${slug}`;
        if (seenIds.has(externalId)) continue;
        seenIds.add(externalId);

        const contentHtml = record.content?.rendered ?? '';
        const fallbackTitle = record.title?.rendered ? decodeHtmlText(record.title.rendered) : slug;
        const detailUrl = link ?? `${config.baseUrl}/project/${slug}/`;

        candidates.push(
          parseLihpDetailHtml(contentHtml, {
            url: detailUrl,
            slug,
            fallbackTitle,
            isClosed,
            fetchedAt,
          }),
        );
      }

      const totalPagesRaw = response.headers['x-wp-totalpages'];
      const totalPages = totalPagesRaw ? Number.parseInt(totalPagesRaw, 10) : 1;
      if (!Number.isFinite(totalPages) || page >= totalPages || parsed.length === 0) {
        break;
      }
    }

    return candidates;
  }

  private async fetchViaHtml(
    config: LihpAdapterConfig,
    signal: AbortSignal,
  ): Promise<RawCandidate[]> {
    const entries: LihpIndexEntry[] = [];
    const seenSlugs = new Set<string>();
    const visitedPages = new Set<string>();

    const startUrls = config.includeClosed
      ? [`${config.baseUrl}/rentals/`]
      : [`${config.baseUrl}/project_tag/active/`, `${config.baseUrl}/rentals/`];

    let requestCount = 0;
    let successfulIndexPages = 0;
    let lastIndexError: unknown;
    const queue = [...startUrls];

    while (queue.length > 0 && visitedPages.size < config.maxPages) {
      if (signal.aborted || entries.length >= config.maxListings) {
        break;
      }
      const pageUrl = queue.shift();
      if (!pageUrl || visitedPages.has(pageUrl)) continue;
      visitedPages.add(pageUrl);

      if (requestCount > 0) {
        await this.sleepFn(config.requestDelayMs, signal);
      }
      requestCount += 1;

      let response: SafeFetchedText;
      try {
        response = await this.fetchTextFn(pageUrl, { signal });
      } catch (err) {
        if (signal.aborted) throw err;
        lastIndexError = err;
        continue;
      }
      successfulIndexPages += 1;

      const parsed = parseLihpIndexHtml(response.bodyText, config.baseUrl, {
        includeClosed: config.includeClosed,
      });

      for (const entry of parsed.entries) {
        if (seenSlugs.has(entry.slug)) continue;
        seenSlugs.add(entry.slug);
        entries.push(entry);
        if (entries.length >= config.maxListings) break;
      }

      if (parsed.nextPageUrl && !visitedPages.has(parsed.nextPageUrl)) {
        queue.push(parsed.nextPageUrl);
      }
    }

    if (successfulIndexPages === 0) {
      throw lastIndexError instanceof Error
        ? lastIndexError
        : new Error('All LIHP HTML index pages failed to load.');
    }

    const candidates: RawCandidate[] = [];
    const fetchedAt = this.nowFn().toISOString();
    let lastDetailError: unknown;

    for (const entry of entries) {
      if (signal.aborted) break;
      if (requestCount > 0) {
        await this.sleepFn(config.requestDelayMs, signal);
      }
      requestCount += 1;

      let detail: SafeFetchedText;
      try {
        detail = await this.fetchTextFn(entry.url, { signal });
      } catch (err) {
        if (signal.aborted) throw err;
        lastDetailError = err;
        continue;
      }

      candidates.push(
        parseLihpDetailHtml(detail.bodyText, {
          url: detail.finalUrl,
          slug: entry.slug,
          fallbackTitle: entry.title,
          isClosed: entry.isClosed,
          fetchedAt,
        }),
      );
    }

    if (entries.length > 0 && candidates.length === 0) {
      throw lastDetailError instanceof Error
        ? lastDetailError
        : new Error('All LIHP HTML detail pages failed to load.');
    }

    return candidates;
  }
}
