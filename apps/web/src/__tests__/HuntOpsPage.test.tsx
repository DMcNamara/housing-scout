// @vitest-environment jsdom
import type {
  ExtractedFeatures,
  HuntDetailResponse,
  IngestionSourceDetailDto,
  ListRunsResponse,
  OpsSummaryResponse,
  SeenListingDto,
} from '@housing-scout/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { HuntOpsPage } from '../pages/HuntOpsPage.js';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const huntId = '01950000-0000-7000-8000-000000000060';

function makeDetail(role: 'owner' | 'editor'): HuntDetailResponse {
  return {
    hunt: {
      id: huntId,
      ownerId: 'user-owner',
      name: "Mom's Long Island Search",
      role,
      structuredCriteria: {
        jurisdictions: [{ state: 'NY', countyOrBorough: 'Suffolk' }],
        maxMonthlyRent: 2200,
        minBedrooms: 1,
        pets: { required: false },
        accessibility: {
          stepFreeEntranceRequired: true,
          elevatorOrGroundFloorRequired: true,
          adaBathroomRequired: false,
        },
        amenities: {
          laundry: 'in_building',
          parkingRequired: false,
          centralAcPreferred: true,
          nearTransitPreferred: true,
        },
        eligibility: {
          householdSize: 1,
          ageTier: '65_plus',
          vouchers: [],
          includeWaitlistsAndLotteries: true,
        },
      },
      preferencesDoc: { narrativeSummary: 'Quiet 1BR in Suffolk.', rules: [] },
      renderedPrompt: 'Quiet 1BR in Suffolk.',
      timezone: 'America/New_York',
      digestTimeLocal: '08:00',
      lastDigestSentLocalDate: null,
      isActive: true,
      createdAt: '2026-12-29T12:00:00.000Z',
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
    members: [],
    sources: [],
  };
}

function makeSource(overrides: Partial<IngestionSourceDetailDto> = {}): IngestionSourceDetailDto {
  return {
    id: '01950000-0000-7000-8000-000000000301',
    adapterType: 'lihp',
    label: 'LIHP Nassau & Suffolk',
    config: {},
    enabled: true,
    lastRunAt: '2026-12-30T11:00:00.000Z',
    lastStatus: 'ok',
    lastError: null,
    createdAt: '2026-12-29T12:00:00.000Z',
    ...overrides,
  };
}

function makeRunsResponse(): ListRunsResponse {
  return {
    runs: [
      {
        id: '01950000-0000-7000-8000-000000000401',
        huntId,
        trigger: 'scheduled',
        startedAt: '2026-12-30T11:00:00.000Z',
        completedAt: '2026-12-30T11:00:04.200Z',
        durationMs: 4200,
        stats: {
          fetched: 12,
          skippedSeen: 10,
          extracted: 2,
          rejectedHardFilter: 1,
          judged: 1,
          persistedStrong: 1,
          persistedPossible: 0,
        },
        tokenUsage: {
          promptTokens: 1200,
          completionTokens: 300,
          estimatedCostUsd: 0.0042,
          byStage: {},
        },
        errors: [],
      },
    ],
    monthlyBudget: {
      allowed: true,
      spentUsd: 0.12,
      budgetUsd: 10,
      remainingUsd: 9.88,
    },
  };
}

function makeSummary(): OpsSummaryResponse {
  return {
    window: '30d',
    runs: {
      total: 31,
      scheduled: 30,
      manual: 1,
      withErrors: 2,
      lastStartedAt: '2026-12-30T11:00:00.000Z',
      fetched: 360,
      skippedSeen: 340,
      extracted: 20,
      rejectedHardFilter: 12,
      rejectedJudge: 3,
      saved: 5,
      rejectionsByCode: [
        { code: 'OVER_MAX_RENT', count: 9 },
        { code: 'JUDGE_REJECTED', count: 3 },
      ],
      withoutBreakdown: 1,
    },
    listings: {
      tracked: 22,
      tabCounts: { needsReview: 2, interested: 2, appliedWaitlisted: 1, passed: 0 },
    },
    digest: { lastSentLocalDate: '2026-12-30', subscriberCount: 2 },
    feedback: {
      total: 140,
      bySource: { web: 100, email_link: 40 },
      byRating: { interested: 70, maybe: 40, not_a_fit: 29 },
      byReportFlag: { listing_gone: 0, bad_data: 1, scam_suspected: 0 },
      recent: [
        {
          id: '01950000-0000-7000-8000-000000000501',
          createdAt: '2026-12-30T15:00:00.000Z',
          userName: null,
          source: 'email_link',
          listingId: '01950000-0000-7000-8000-000000000502',
          listingTitle: 'Harborview Senior',
          rating: 'interested',
          reportFlag: null,
          commentText: '<b>Close to the train</b>',
        },
      ],
    },
  };
}

const unknown = { value: null, confidence: 'unknown' as const, quote: null };

function makeFeatures(): ExtractedFeatures {
  return {
    unitOfferings: [
      {
        label: '1BR',
        bedrooms: { value: 1, confidence: 'high', quote: 'one bedroom' },
        monthlyRent: { value: 3000, confidence: 'low', quote: 'rent is $3,000' },
        rentIsIncomeBased: unknown,
        amiTiers: { value: [50], confidence: 'high', quote: '50% AMI' },
        minAnnualIncomeRequiredUsd: unknown,
        maxAnnualIncomeCapUsd: unknown,
      },
    ],
    utilitiesIncluded: unknown,
    petsAllowed: unknown,
    petNotes: unknown,
    acType: unknown,
    laundry: unknown,
    hasParking: unknown,
    accessibility: {
      hasElevator: { value: true, confidence: 'high', quote: 'elevator building' },
      isGroundFloor: unknown,
      isUpperFloorWalkup: unknown,
      stepFreeEntrance: unknown,
      adaAccommodations: unknown,
    },
    eligibility: {
      isIncomeRestricted: unknown,
      ageRestrictedMin: unknown,
      acceptsVouchers: unknown,
    },
    availability: { type: unknown, availableDate: unknown, applicationDeadline: unknown },
    contactPhone: unknown,
    scamOrDuplicateRedFlags: [],
  };
}

function makeSeen(n: number, overrides: Partial<SeenListingDto> = {}): SeenListingDto {
  return {
    id: `01950000-0000-7000-8000-00000000060${n}`,
    sourceId: '01950000-0000-7000-8000-000000000301',
    sourceLabel: 'LIHP',
    title: `Home ${n}`,
    url: `https://example.org/${n}`,
    outcome: 'saved',
    rejectReason: null,
    judgeScore: null,
    judgeSummary: null,
    extractedFeatures: null,
    listingId: null,
    applicationStatus: null,
    firstSeenAt: '2026-12-29T11:00:00.000Z',
    lastSeenAt: '2026-12-30T11:00:00.000Z',
    ...overrides,
  };
}

/** Serves the whole page; `overrides` replaces the reply for any URL containing its key. */
function stubOpsApi(overrides: Record<string, (url: string) => Response> = {}) {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fetchMock = vi.fn(async (url: string) => {
    for (const [part, reply] of Object.entries(overrides)) {
      if (url.includes(part)) return reply(url);
    }
    if (url.includes('/ops/summary')) return json(makeSummary());
    if (url.includes('/ops/seen-listings')) return json({ items: [], nextCursor: null });
    if (url.includes('/sources')) return json({ sources: [makeSource()] });
    if (url.includes('/runs')) return json(makeRunsResponse());
    return json(makeDetail('owner'));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderWithClient(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('HuntOpsPage', () => {
  it('renders scheduled & manual sources, shows Add NYC Housing Connect when missing, monthly spend and runs table with zero severe axe violations', async () => {
    const manualSource = makeSource({
      id: '01950000-0000-7000-8000-000000000302',
      adapterType: 'manual',
      label: 'Manual Paste & URL Submissions',
      lastRunAt: null,
      lastStatus: null,
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('owner')), { status: 200 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/sources`)) {
        return new Response(JSON.stringify({ sources: [makeSource(), manualSource] }), {
          status: 200,
        });
      }
      if (url.includes(`/api/hunts/${huntId}/runs`)) {
        return new Response(JSON.stringify(makeRunsResponse()), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderWithClient(<HuntOpsPage huntId={huntId} />);

    expect(await screen.findByRole('heading', { name: 'LIHP Nassau & Suffolk' })).toBeTruthy();
    expect(screen.getByText('Manual On-Demand')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add NYC Housing Connect' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Housing Navigator MA' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Pause Source' })).toHaveLength(1);
    expect(screen.getByText('Within Budget')).toBeTruthy();
    expect(screen.getByText('12 fetched · 10 unchanged')).toBeTruthy();

    const results = await axe(container);
    const severe = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(severe).toEqual([]);
  });

  it('adds NYC Housing Connect via POST /sources and hides the add panel once present', async () => {
    const sources: IngestionSourceDetailDto[] = [makeSource()];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('owner')), { status: 200 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/sources`) && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          adapterType: 'nyc_housing_connect';
          label: string;
        };
        const created = makeSource({
          id: '01950000-0000-7000-8000-000000000399',
          adapterType: body.adapterType,
          label: body.label,
          lastRunAt: null,
          lastStatus: null,
        });
        sources.push(created);
        return new Response(JSON.stringify({ source: created }), { status: 201 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/sources`)) {
        return new Response(JSON.stringify({ sources: [...sources] }), { status: 200 });
      }
      if (url.includes(`/api/hunts/${huntId}/runs`)) {
        return new Response(JSON.stringify(makeRunsResponse()), { status: 200 });
      }
      if (url.includes('/ops/summary')) {
        return new Response(JSON.stringify(makeSummary()), { status: 200 });
      }
      if (url.includes('/ops/seen-listings')) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderWithClient(<HuntOpsPage huntId={huntId} />);
    const addBtn = await screen.findByRole('button', { name: 'Add NYC Housing Connect' });
    fireEvent.click(addBtn);

    await waitFor(() => {
      expect(screen.getByText(/Added "NYC Housing Connect"/)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Add NYC Housing Connect' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'NYC Housing Connect' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Housing Navigator MA' })).toBeTruthy();
  });

  it('adds Housing Navigator MA via POST /sources and hides its button once present', async () => {
    const sources: IngestionSourceDetailDto[] = [makeSource()];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('owner')), { status: 200 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/sources`) && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          adapterType: 'housing_navigator_ma';
          label: string;
        };
        const created = makeSource({
          id: '01950000-0000-7000-8000-000000000398',
          adapterType: body.adapterType,
          label: body.label,
          lastRunAt: null,
          lastStatus: null,
        });
        sources.push(created);
        return new Response(JSON.stringify({ source: created }), { status: 201 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/sources`)) {
        return new Response(JSON.stringify({ sources: [...sources] }), { status: 200 });
      }
      if (url.includes(`/api/hunts/${huntId}/runs`)) {
        return new Response(JSON.stringify(makeRunsResponse()), { status: 200 });
      }
      if (url.includes('/ops/summary')) {
        return new Response(JSON.stringify(makeSummary()), { status: 200 });
      }
      if (url.includes('/ops/seen-listings')) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = renderWithClient(<HuntOpsPage huntId={huntId} />);
    const addBtn = await screen.findByRole('button', { name: 'Add Housing Navigator MA' });
    fireEvent.click(addBtn);

    await waitFor(() => {
      expect(screen.getByText(/Added "Housing Navigator MA"/)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Add Housing Navigator MA' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Housing Navigator MA' })).toBeTruthy();

    const results = await axe(container);
    expect(
      results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });

  it('toggles source enabled and handles 409 RUN_ALREADY_IN_PROGRESS', async () => {
    let source = makeSource();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('owner')), { status: 200 });
      }
      if (
        url.endsWith(`/api/hunts/${huntId}/sources`) &&
        (!init?.method || init.method === 'GET')
      ) {
        return new Response(JSON.stringify({ sources: [source] }), { status: 200 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/sources/${source.id}`) && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { enabled: boolean };
        source = { ...source, enabled: body.enabled };
        return new Response(JSON.stringify({ source }), { status: 200 });
      }
      if (url.endsWith(`/api/hunts/${huntId}/runs`) && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'RUN_ALREADY_IN_PROGRESS',
              message: 'Already running.',
              requestId: 'req_1',
            },
          }),
          { status: 409 },
        );
      }
      if (url.includes(`/api/hunts/${huntId}/runs`)) {
        return new Response(JSON.stringify(makeRunsResponse()), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderWithClient(<HuntOpsPage huntId={huntId} />);
    await screen.findByRole('heading', { name: 'LIHP Nassau & Suffolk' });

    // Pause source
    fireEvent.click(screen.getByRole('button', { name: 'Pause Source' }));
    await waitFor(() => {
      expect(screen.getByText(/Paused "LIHP Nassau & Suffolk"/)).toBeTruthy();
    });

    // Run Sources Now returns 409
    fireEvent.click(screen.getByRole('button', { name: 'Run Sources Now' }));
    await waitFor(() => {
      expect(screen.getByText(/already running for this search/i)).toBeTruthy();
    });
  });

  it('shows owner access required notice for non-owners without querying /sources or /runs', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith(`/api/hunts/${huntId}`)) {
        return new Response(JSON.stringify(makeDetail('editor')), { status: 200 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderWithClient(<HuntOpsPage huntId={huntId} />);
    expect(await screen.findByText('Owner access required')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows run totals, rejection reasons, and interactions as plain text', async () => {
    const fetchMock = stubOpsApi();
    renderWithClient(<HuntOpsPage huntId={huntId} />);

    expect(await screen.findByText(/Rent too high/)).toBeTruthy();
    expect(screen.getByText(/1 older run did not record reasons/)).toBeTruthy();
    expect(screen.getByText('Showing the latest 1 of 140.')).toBeTruthy();
    expect(screen.getByText('<b>Close to the train</b>')).toBeTruthy();
    expect(screen.getByText('Former member')).toBeTruthy();
    // The stubbed run predates the breakdown, so missing counts are not shown as zero.
    expect(await screen.findByText('1 rules · Not recorded AI')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'All time' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url.includes('window=all'))).toBe(true);
    });
  });

  it('expands extracted fields, handles missing data, filters, and pages', async () => {
    const page = (url: string) => {
      const second = url.includes('cursor=');
      const items = second
        ? [makeSeen(4, { title: 'Second page home' })]
        : [
            makeSeen(1, {
              outcome: 'rejected_hard_filter',
              rejectReason: 'OVER_MAX_RENT: Monthly rent ($3000) exceeds ceiling ($2750).',
              extractedFeatures: makeFeatures(),
            }),
            makeSeen(2, { outcome: 'merged', rejectReason: 'MERGED_CROSS_SOURCE' }),
            makeSeen(3, { title: null, url: 'javascript:alert(1)' }),
          ];
      return new Response(JSON.stringify({ items, nextCursor: second ? null : makeSeen(3).id }), {
        status: 200,
      });
    };
    const fetchMock = stubOpsApi({ '/ops/seen-listings': page });
    const { container } = renderWithClient(<HuntOpsPage huntId={huntId} />);

    expect(await screen.findByText('1 BR: $3,000 (low)')).toBeTruthy();
    expect(screen.getByText('Monthly rent ($3000) exceeds ceiling ($2750).')).toBeTruthy();
    expect(screen.getByText('Details not recorded')).toBeTruthy();
    expect(screen.getByText('Title not recorded').closest('a')).toBeNull();
    expect(screen.getByText('Home 1').closest('a')?.rel).toBe('noopener noreferrer');

    fireEvent.click(screen.getByRole('button', { name: 'Check Details for Home 1' }));
    expect(screen.getByText('rent is $3,000')).toBeTruthy();
    expect(screen.getByText('Confidence: low')).toBeTruthy();
    const results = await axe(container);
    expect(
      results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Show More Listings' }));
    expect(await screen.findByText('Second page home')).toBeTruthy();
    expect(screen.getByText('Home 1')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'rejected_judge' } });
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url.includes('outcome=rejected_judge'))).toBe(
        true,
      );
    });
  });

  it('keeps other sections usable when the summary fails', async () => {
    stubOpsApi({ '/ops/summary': () => new Response('{}', { status: 500 }) });
    renderWithClient(<HuntOpsPage huntId={huntId} />);
    expect(await screen.findByText(/The overview is unavailable right now/)).toBeTruthy();
    expect(await screen.findByText('12 fetched · 10 unchanged')).toBeTruthy();
    expect(screen.getByText('No listings match these choices.')).toBeTruthy();
  });

  it('loads up to 100 runs on request', async () => {
    const base = makeRunsResponse();
    const [template] = base.runs;
    if (!template) throw new Error('Expected a run.');
    const runs = Array.from({ length: 25 }, (_, i) => ({ ...template, id: `run-${i}` }));
    const fetchMock = stubOpsApi({
      '/runs?': () => new Response(JSON.stringify({ ...base, runs }), { status: 200 }),
    });
    renderWithClient(<HuntOpsPage huntId={huntId} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show More Runs' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url.includes('limit=100'))).toBe(true);
    });
  });
});
