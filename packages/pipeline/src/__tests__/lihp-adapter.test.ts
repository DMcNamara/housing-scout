import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  extractLihpSlug,
  LihpAdapter,
  parseLihpDetailHtml,
  parseLihpIndexHtml,
} from '../adapters/lihp-adapter.js';
import type { AdapterExecutionContext } from '../adapters/types.js';
import { SsrfBlockedError } from '../net/ssrf-fetch.js';

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../evals/fixtures/lihp-samples',
);

function loadSample(name: string): string {
  return readFileSync(path.join(fixturesDir, name), 'utf8');
}

function makeCtx(config: Record<string, unknown> = {}): AdapterExecutionContext {
  return {
    huntId: '01950000-0000-7000-8000-000000000001',
    sourceId: '01950000-0000-7000-8000-000000000002',
    criteria: {
      jurisdictions: [{ state: 'NY', countyOrBorough: 'Suffolk' }],
      maxMonthlyRent: 2500,
      minBedrooms: 0,
      pets: { required: false },
      accessibility: {
        stepFreeEntranceRequired: false,
        elevatorOrGroundFloorRequired: false,
        adaBathroomRequired: false,
      },
      amenities: {
        laundry: 'any',
        parkingRequired: false,
        centralAcPreferred: false,
        nearTransitPreferred: false,
      },
      eligibility: {
        householdSize: 1,
        ageTier: '65_plus',
        vouchers: [],
        includeWaitlistsAndLotteries: true,
      },
    },
    config,
    signal: new AbortController().signal,
  };
}

describe('extractLihpSlug', () => {
  it('extracts normalized slugs from project URLs', () => {
    expect(extractLihpSlug('https://www.lihp.org/project/chelsea-commons/')).toBe(
      'chelsea-commons',
    );
    expect(extractLihpSlug('https://www.lihp.org/project/the-belmont-at-eastview?foo=bar')).toBe(
      'the-belmont-at-eastview',
    );
  });
});

describe('parseLihpDetailHtml (real anonymized fixtures)', () => {
  it('parses chelsea-commons.html with rent hint, location, and preserved table rows', () => {
    const html = loadSample('chelsea-commons.html');
    const candidate = parseLihpDetailHtml(html, {
      url: 'https://www.lihp.org/project/chelsea-commons/',
      fetchedAt: '2026-12-30T15:00:00.000Z',
    });

    expect(candidate.externalId).toBe('lihp:chelsea-commons');
    expect(candidate.sourceType).toBe('lihp');
    expect(candidate.title).toContain('Chelsea Commons');
    expect(candidate.municipality).toBe('Bay Shore');
    expect(candidate.state).toBe('NY');
    expect(candidate.listedRentHint).toBe(2160);
    expect(candidate.rawText).toContain('Studio | 80% AMI | $2,160');
    expect(candidate.rawText).toContain('- | - | - | - | 2 person');
  });

  it('parses the-belmont-at-eastview.html with address, ZIP, and lowest rent hint', () => {
    const html = loadSample('the-belmont-at-eastview.html');
    const candidate = parseLihpDetailHtml(html, {
      url: 'https://www.lihp.org/project/the-belmont-at-eastview/',
      fetchedAt: '2026-12-30T15:00:00.000Z',
    });

    expect(candidate.externalId).toBe('lihp:the-belmont-at-eastview');
    expect(candidate.address).toBe('300 Carleton Avenue');
    expect(candidate.municipality).toBe('Central Islip');
    expect(candidate.state).toBe('NY');
    expect(candidate.postalCode).toBe('11722');
    expect(candidate.listedRentHint).toBe(2138);
    expect(candidate.rawText).toContain('1-bedroom | 80% | $2,417');
  });

  it('parses 15-bond.html and cornerstone-hauppauge.html and prepends closed notice when flagged', () => {
    const bond = parseLihpDetailHtml(loadSample('15-bond.html'), {
      url: 'https://www.lihp.org/project/15-bond/',
      isClosed: true,
    });
    expect(bond.externalId).toBe('lihp:15-bond');
    expect(bond.address).toBe('15 Bond Street');
    expect(bond.municipality).toBe('Great Neck');
    expect(bond.rawText).toContain('The application period is now closed.');

    const hauppauge = parseLihpDetailHtml(
      '<div><h2>Historical Project</h2><table><tr><th>Monthly Rent</th></tr><tr><td>$1,800</td></tr></table></div>',
      {
        url: 'https://www.lihp.org/project/old-project/',
        isClosed: true,
      },
    );
    expect(hauppauge.rawText.startsWith('The application period is now closed.')).toBe(true);
  });
});

describe('parseLihpIndexHtml', () => {
  it('ignores nav menu links and skips closed projects by default', () => {
    const indexHtml = `
      <ul>
        <li class="menu-item"><a href="https://www.lihp.org/project/clt/">CLT</a></li>
      </ul>
      <article class="df-cpt-item project_category-rentals project_tag-active">
        <h2><a href="https://www.lihp.org/project/chelsea-commons/">Chelsea Commons</a></h2>
      </article>
      <article class="df-cpt-item project_category-rentals project_tag-closed">
        <h2><a href="https://www.lihp.org/project/15-bond/">15 Bond</a></h2>
      </article>
      <article class="df-cpt-item project_category-homeownership project_tag-active">
        <h2><a href="https://www.lihp.org/project/brookhavendpap/">Brookhaven DPA</a></h2>
      </article>
      <a class="next page-numbers" href="https://www.lihp.org/project_tag/active/page/2/">Older</a>
    `;

    const activeOnly = parseLihpIndexHtml(indexHtml, 'https://www.lihp.org');
    expect(activeOnly.entries.map((e) => e.slug)).toEqual(['chelsea-commons']);
    expect(activeOnly.nextPageUrl).toBe('https://www.lihp.org/project_tag/active/page/2/');

    const withClosed = parseLihpIndexHtml(indexHtml, 'https://www.lihp.org', {
      includeClosed: true,
    });
    expect(withClosed.entries.map((e) => e.slug)).toEqual(['chelsea-commons', '15-bond']);
  });
});

describe('LihpAdapter', () => {
  it('paginates WP REST projects, filters non-rentals & closed items, and preserves closed notice when enabled', async () => {
    const chelseaHtml = loadSample('chelsea-commons.html');
    const belmontHtml = loadSample('the-belmont-at-eastview.html');
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith('&page=1')) {
        return {
          finalUrl: url,
          status: 200,
          headers: { 'content-type': 'application/json', 'x-wp-totalpages': '2' },
          contentType: 'application/json',
          byteLength: 100,
          bodyText: JSON.stringify([
            {
              id: 2231,
              slug: 'chelsea-commons',
              status: 'publish',
              link: 'https://www.lihp.org/project/chelsea-commons/',
              title: { rendered: 'Chelsea Commons Affordable Rental Housing Program' },
              content: { rendered: chelseaHtml },
              class_list: ['project_category-rentals', 'project_tag-active'],
            },
            {
              id: 1352,
              slug: 'brookhavendpap',
              status: 'publish',
              link: 'https://www.lihp.org/project/brookhavendpap/',
              title: { rendered: 'Town of Brookhaven Down Payment Assistance Program' },
              content: { rendered: '<p>DPA</p>' },
              class_list: ['project_category-homeownership', 'project_tag-active'],
            },
            {
              id: 437,
              slug: 'bryant-plaza',
              status: 'publish',
              link: 'https://www.lihp.org/project/bryant-plaza/',
              title: { rendered: 'Bryant Plaza Affordable Rental Housing Program' },
              content: {
                rendered:
                  '<div><table><tr><th>Monthly Rent</th></tr><tr><td>$1,900</td></tr></table></div>',
              },
              class_list: ['project_category-rentals', 'project_tag-closed'],
            },
          ]),
        };
      }
      return {
        finalUrl: url,
        status: 200,
        headers: { 'content-type': 'application/json', 'x-wp-totalpages': '2' },
        contentType: 'application/json',
        byteLength: 100,
        bodyText: JSON.stringify([
          {
            id: 1211,
            slug: 'the-belmont-at-eastview',
            status: 'publish',
            link: 'https://www.lihp.org/project/the-belmont-at-eastview/',
            title: { rendered: 'Belmont at Eastview Affordable Rental Housing Program' },
            content: { rendered: belmontHtml },
            class_list: ['project_category-rentals', 'project_tag-active'],
          },
        ]),
      };
    });

    const sleep = vi.fn(async () => {});
    const adapter = new LihpAdapter({ fetchText, sleep, defaultRequestDelayMs: 0 });
    const candidates = await adapter.fetchCandidates(makeCtx({ mode: 'wp_rest', maxPages: 5 }));

    expect(fetchText).toHaveBeenCalledTimes(2);
    expect(candidates.map((c) => c.externalId)).toEqual([
      'lihp:chelsea-commons',
      'lihp:the-belmont-at-eastview',
    ]);

    const withClosed = await adapter.fetchCandidates(
      makeCtx({ mode: 'wp_rest', includeClosed: true, maxPages: 5 }),
    );
    const closedItem = withClosed.find((c) => c.externalId === 'lihp:bryant-plaza');
    expect(closedItem).toBeDefined();
    expect(closedItem?.rawText).toContain('The application period is now closed.');
  });

  it('falls back to HTML crawling in auto mode when WP REST fails', async () => {
    const chelseaHtml = loadSample('chelsea-commons.html');
    const fetchText = vi.fn(async (url: string) => {
      if (url.includes('/wp-json/')) {
        throw new Error('HTTP 503');
      }
      if (url.endsWith('/project_tag/active/') || url.endsWith('/rentals/')) {
        return {
          finalUrl: url,
          status: 200,
          headers: { 'content-type': 'text/html' },
          contentType: 'text/html',
          byteLength: 100,
          bodyText: `
            <article class="df-cpt-item project_category-rentals project_tag-active">
              <h2><a href="https://www.lihp.org/project/chelsea-commons/">Chelsea Commons</a></h2>
            </article>
          `,
        };
      }
      return {
        finalUrl: url,
        status: 200,
        headers: { 'content-type': 'text/html' },
        contentType: 'text/html',
        byteLength: chelseaHtml.length,
        bodyText: chelseaHtml,
      };
    });

    const adapter = new LihpAdapter({
      fetchText,
      sleep: async () => {},
      defaultRequestDelayMs: 0,
    });
    const candidates = await adapter.fetchCandidates(makeCtx({ mode: 'auto' }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.externalId).toBe('lihp:chelsea-commons');
  });

  it('blocks non-HTTPS or private baseUrl values via SSRF validation', async () => {
    const adapter = new LihpAdapter({ fetchText: vi.fn() });
    await expect(
      adapter.fetchCandidates(makeCtx({ baseUrl: 'http://169.254.169.254' })),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(
      adapter.fetchCandidates(makeCtx({ baseUrl: 'https://127.0.0.1' })),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('excludes WP REST rental-assistance programs when class_list omits project_category-rentals', async () => {
    const fetchText = vi.fn(async (url: string) => ({
      finalUrl: url,
      status: 200,
      headers: { 'content-type': 'application/json', 'x-wp-totalpages': '1' },
      contentType: 'application/json',
      byteLength: 100,
      bodyText: JSON.stringify([
        {
          id: 901,
          slug: 'babylon-arp',
          status: 'publish',
          link: 'https://www.lihp.org/project/babylon-arp/',
          title: { rendered: 'Town of Babylon Rental Assistance Program' },
          content: { rendered: '<p>Rental assistance grant program.</p>' },
          class_list: ['project_category-assistance', 'project_tag-active'],
        },
      ]),
    }));

    const adapter = new LihpAdapter({ fetchText, sleep: async () => {}, defaultRequestDelayMs: 0 });
    const candidates = await adapter.fetchCandidates(makeCtx({ mode: 'wp_rest' }));
    expect(candidates).toHaveLength(0);
  });

  it('continues HTML fallback when /project_tag/active/ or a detail page fails', async () => {
    const chelseaHtml = loadSample('chelsea-commons.html');
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith('/project_tag/active/')) {
        throw new Error('HTTP 500');
      }
      if (url.endsWith('/rentals/')) {
        return {
          finalUrl: url,
          status: 200,
          headers: { 'content-type': 'text/html' },
          contentType: 'text/html',
          byteLength: 100,
          bodyText: `
            <article class="df-cpt-item project_category-rentals project_tag-active">
              <h2><a href="https://www.lihp.org/project/broken-page/">Broken</a></h2>
            </article>
            <article class="df-cpt-item project_category-rentals project_tag-active">
              <h2><a href="https://www.lihp.org/project/chelsea-commons/">Chelsea Commons</a></h2>
            </article>
          `,
        };
      }
      if (url.includes('/broken-page/')) {
        throw new Error('HTTP 404');
      }
      return {
        finalUrl: url,
        status: 200,
        headers: { 'content-type': 'text/html' },
        contentType: 'text/html',
        byteLength: chelseaHtml.length,
        bodyText: chelseaHtml,
      };
    });

    const adapter = new LihpAdapter({ fetchText, sleep: async () => {}, defaultRequestDelayMs: 0 });
    const candidates = await adapter.fetchCandidates(makeCtx({ mode: 'html' }));
    expect(candidates.map((c) => c.externalId)).toEqual(['lihp:chelsea-commons']);
  });

  it('strips LIHP office block before extracting location/ZIP and enforces street suffix boundaries', () => {
    const officeAndListing = parseLihpDetailHtml(
      `
      <div>
        <h2>Uniondale Commons</h2>
        <p>Apartments located at 5 Front Street, Uniondale, NY 11553.</p>
        <p>Mail applications to:</p>
        <p>LIHP<br>180 Oser Avenue, Suite 800<br>Hauppauge, NY 11788</p>
      </div>
      `,
      { url: 'https://www.lihp.org/project/uniondale-commons/' },
    );
    expect(officeAndListing.address).toBe('5 Front Street');
    expect(officeAndListing.postalCode).toBe('11553');
    // Uniondale resolves to Nassau via ZIP 11553 — never Hauppauge (11788) from LIHP's office block.
    expect(officeAndListing.municipality).toBe('Nassau');

    const suffixBoundary = parseLihpDetailHtml(
      '<div><h2>Maple Arms</h2><p>Located at 12 Maple Avenue and includes stainless steel appliances.</p></div>',
      { url: 'https://www.lihp.org/project/maple-arms/' },
    );
    expect(suffixBoundary.address).toBe('12 Maple Avenue');

    const stJames = parseLihpDetailHtml(
      '<div><h2>St James Terrace</h2><p>Located at 12 St. James Avenue, St. James, NY.</p></div>',
      { url: 'https://www.lihp.org/project/st-james-terrace/' },
    );
    expect(stJames.address).toBe('12 St. James Avenue');
  });
});
