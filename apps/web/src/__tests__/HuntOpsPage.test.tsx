// @vitest-environment jsdom
import type {
  HuntDetailResponse,
  IngestionSourceDetailDto,
  ListRunsResponse,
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
  it('renders scheduled & manual sources, hides Add a Source, shows monthly spend and runs table with zero severe axe violations', async () => {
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

    expect(await screen.findByText('LIHP Nassau & Suffolk')).toBeTruthy();
    expect(screen.getByText('Manual On-Demand')).toBeTruthy();
    expect(screen.queryByText('Add a Source')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Pause Source' })).toHaveLength(1);
    expect(screen.getByText('Within Budget')).toBeTruthy();
    expect(screen.getByText('12 fetched · 10 unchanged')).toBeTruthy();

    const results = await axe(container);
    const severe = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(severe).toEqual([]);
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
    await screen.findByText('LIHP Nassau & Suffolk');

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
});
