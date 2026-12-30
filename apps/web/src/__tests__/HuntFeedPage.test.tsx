// @vitest-environment jsdom
import type {
  ApplicationStatus,
  HuntDetailResponse,
  ListingCardDto,
  ListingTabCounts,
  ListingTriageTab,
} from '@housing-scout/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ListingCard } from '../components/ListingCard.js';
import { HuntOverviewPage } from '../pages/HuntOverviewPage.js';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

const huntId = '01950000-0000-7000-8000-000000000050';
const editorUserId = 'user-editor';
const viewerUserId = 'user-viewer';
const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

function makeDetail(role: 'editor' | 'viewer'): HuntDetailResponse {
  return {
    hunt: {
      id: huntId,
      ownerId: 'user-owner',
      name: "Mom's Long Island Search",
      role,
      structuredCriteria: {
        jurisdictions: [{ state: 'NY', countyOrBorough: 'Nassau' }],
        maxMonthlyRent: 1650,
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
          vouchers: ['section_8'],
          includeWaitlistsAndLotteries: true,
        },
      },
      preferencesDoc: {
        narrativeSummary: 'Quiet elevator 1BR in Nassau County.',
        rules: [],
      },
      renderedPrompt: 'Quiet elevator 1BR in Nassau County.',
      timezone: 'America/New_York',
      digestTimeLocal: '08:00',
      lastDigestSentLocalDate: null,
      isActive: true,
      createdAt: '2026-12-29T12:00:00.000Z',
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
    members: [
      {
        id: '01950000-0000-7000-8000-000000000101',
        userId: role === 'editor' ? editorUserId : viewerUserId,
        name: role === 'editor' ? 'Bob Editor' : 'Carol Viewer',
        email: role === 'editor' ? 'bob@example.com' : 'carol@example.com',
        role,
        digestSubscribed: true,
        joinedAt: '2026-12-29T12:00:00.000Z',
      },
    ],
    sources: [
      {
        id: '01950000-0000-7000-8000-000000000301',
        adapterType: 'manual',
        label: 'Manual Paste & URL Submissions',
        enabled: true,
        lastRunAt: null,
        lastStatus: null,
        createdAt: '2026-12-29T12:00:00.000Z',
      },
    ],
  };
}

function makeListing(
  id: string,
  title: string,
  overrides: Partial<ListingCardDto> = {},
): ListingCardDto {
  return {
    id,
    huntId,
    seenListingId: '01950000-0000-7000-8000-000000000401',
    sourceType: 'manual',
    sourceLabel: 'Manual Paste & URL Submissions',
    url: 'https://www.lihp.org/rentals/mineola',
    alternateUrls: [],
    title,
    address: '100 Main St',
    municipality: 'Mineola',
    state: 'NY',
    postalCode: '11501',
    extractedFeatures: {
      unitOfferings: [
        {
          label: '1BR 50% AMI',
          bedrooms: { value: 1, confidence: 'high', quote: '1 Bedroom' },
          monthlyRent: { value: 1250, confidence: 'high', quote: '$1,250/month' },
          rentIsIncomeBased: { value: false, confidence: 'high', quote: '$1,250/month' },
          amiTiers: { value: [50], confidence: 'high', quote: '50% AMI' },
          minAnnualIncomeRequiredUsd: unknownField,
          maxAnnualIncomeCapUsd: unknownField,
        },
      ],
      utilitiesIncluded: {
        value: ['heat', 'hot_water'],
        confidence: 'high',
        quote: 'heat and hot water',
      },
      petsAllowed: unknownField,
      petNotes: unknownField,
      acType: { value: 'central', confidence: 'medium', quote: 'central air' },
      laundry: { value: 'in_building', confidence: 'high', quote: 'laundry room' },
      hasParking: { value: true, confidence: 'high', quote: 'parking included' },
      accessibility: {
        hasElevator: { value: true, confidence: 'high', quote: 'elevator building' },
        isGroundFloor: unknownField,
        isUpperFloorWalkup: { value: false, confidence: 'high', quote: 'elevator building' },
        stepFreeEntrance: { value: true, confidence: 'high', quote: 'step-free entrance' },
        adaAccommodations: unknownField,
      },
      eligibility: {
        isIncomeRestricted: { value: true, confidence: 'high', quote: 'affordable housing' },
        ageRestrictedMin: { value: 62, confidence: 'high', quote: '62+' },
        acceptsVouchers: { value: true, confidence: 'high', quote: 'vouchers welcome' },
      },
      availability: {
        type: { value: 'lottery', confidence: 'high', quote: 'lottery' },
        availableDate: unknownField,
        applicationDeadline: { value: '2027-01-15', confidence: 'high', quote: 'Jan 15, 2027' },
      },
      contactPhone: { value: '516-555-0199', confidence: 'high', quote: '516-555-0199' },
      scamOrDuplicateRedFlags: ['Listing requests a cash holding fee before touring.'],
    },
    judgeScore: 88,
    judgeTier: 'strong',
    judgeSummary: 'Quiet elevator 1-bedroom in Mineola with heat, hot water, and parking included.',
    judgePros: ['Elevator building', 'Heat and hot water included'],
    judgeCons: ['Cash fee warning should be checked carefully'],
    verifyWithLandlord: ['Confirm no upfront fee is required before touring'],
    applicationStatus: 'new',
    applicationDeadline: '2027-01-16T04:59:59.000Z',
    notifiedAt: null,
    createdAt: '2026-12-30T12:00:00.000Z',
    updatedAt: '2026-12-30T12:00:00.000Z',
    feedback: [],
    ...overrides,
  };
}

function computeCounts(store: ListingCardDto[]): ListingTabCounts {
  return {
    needsReview: store.filter((l) => l.applicationStatus === 'new').length,
    interested: store.filter(
      (l) => l.applicationStatus === 'interested' || l.applicationStatus === 'reviewing',
    ).length,
    appliedWaitlisted: store.filter(
      (l) => l.applicationStatus === 'applied' || l.applicationStatus === 'waitlisted',
    ).length,
    passed: store.filter(
      (l) => l.applicationStatus === 'passed' || l.applicationStatus === 'unavailable',
    ).length,
  };
}

function filterByTab(store: ListingCardDto[], tab: ListingTriageTab): ListingCardDto[] {
  if (tab === 'needs_review') return store.filter((l) => l.applicationStatus === 'new');
  if (tab === 'interested')
    return store.filter(
      (l) => l.applicationStatus === 'interested' || l.applicationStatus === 'reviewing',
    );
  if (tab === 'applied_waitlisted')
    return store.filter(
      (l) => l.applicationStatus === 'applied' || l.applicationStatus === 'waitlisted',
    );
  return store.filter(
    (l) => l.applicationStatus === 'passed' || l.applicationStatus === 'unavailable',
  );
}

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * M5 frontend end-to-end triage feed, manual drawer, feedback, reportFlag,
 * status transitions, viewer RBAC, and WCAG accessibility tests.
 * Covers `specs/07-frontend-ux-and-digests.md §2.3` and `§2.5`.
 */
describe('HuntOverviewPage M5 Triage Feed & Add a Listing drawer (specs/07 §2.3, §2.5)', () => {
  it('supports manual paste -> hard filter override -> feedback -> applied -> reportFlag and passes axe', async () => {
    const store: ListingCardDto[] = [];
    let hardFilterOnce = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const url = new URL(urlStr, 'http://localhost:3000');
      const method = init?.method ?? 'GET';

      if (method === 'GET' && url.pathname === `/api/hunts/${huntId}`) {
        return new Response(JSON.stringify(makeDetail('editor')), { status: 200 });
      }

      if (method === 'GET' && url.pathname === `/api/hunts/${huntId}/listings`) {
        const tab = (url.searchParams.get('tab') ?? 'needs_review') as ListingTriageTab;
        const tier = url.searchParams.get('tier');
        const items = filterByTab(store, tab).filter((l) => !tier || l.judgeTier === tier);
        return new Response(
          JSON.stringify({
            listings: items,
            nextCursor: null,
            tabCounts: computeCounts(store),
          }),
          { status: 200 },
        );
      }

      if (method === 'POST' && url.pathname === `/api/hunts/${huntId}/listings/manual`) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          title?: string;
          forcePersist?: boolean;
        };
        if (hardFilterOnce && !body.forcePersist) {
          hardFilterOnce = false;
          return new Response(
            JSON.stringify({
              outcome: 'rejected_hard_filter',
              title: body.title ?? 'Mineola Senior Lofts',
              url: null,
              extractedFeatures: makeListing('tmp', 'tmp').extractedFeatures,
              rejectRuleCode: 'OVER_MAX_RENT',
              rejectReason: 'Monthly rent ($1900) exceeds ceiling ($1815).',
              failures: [
                {
                  ruleCode: 'OVER_MAX_RENT',
                  reason: 'Monthly rent ($1900) exceeds ceiling ($1815).',
                },
              ],
            }),
            { status: 200 },
          );
        }
        const created = makeListing(
          '01950000-0000-7000-8000-000000000901',
          body.title ?? 'Mineola Senior Lofts',
        );
        store.push(created);
        return new Response(
          JSON.stringify({
            outcome: 'persisted',
            listing: created,
            hardFilterWarnings: [],
            tabCounts: computeCounts(store),
          }),
          { status: 201 },
        );
      }

      if (method === 'POST' && url.pathname.endsWith('/feedback')) {
        const id = url.pathname.split('/')[5] ?? '';
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          rating?: 'interested' | 'maybe' | 'not_a_fit' | null;
          reportFlag?: 'listing_gone' | 'bad_data' | 'scam_suspected' | null;
          commentText?: string | null;
        };
        const target = store.find((l) => l.id === id);
        if (!target) return new Response('Not found', { status: 404 });
        const fb = {
          id: `01950000-0000-7000-8000-000000000${store.length + 100}`,
          userId: editorUserId,
          userName: 'Bob Editor',
          rating: body.rating ?? null,
          reportFlag: body.reportFlag ?? null,
          commentText: body.commentText ?? null,
          source: 'web' as const,
          createdAt: '2026-12-30T13:00:00.000Z',
        };
        target.feedback.unshift(fb);
        if (!body.rating && body.reportFlag) {
          target.applicationStatus = 'unavailable';
        } else if (body.rating === 'interested') {
          target.applicationStatus = 'interested';
        }
        return new Response(
          JSON.stringify({
            feedback: fb,
            listing: target,
            tabCounts: computeCounts(store),
          }),
          { status: 201 },
        );
      }

      if (method === 'PATCH' && url.pathname.endsWith('/status')) {
        const id = url.pathname.split('/')[5] ?? '';
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          applicationStatus: ApplicationStatus;
        };
        const target = store.find((l) => l.id === id);
        if (!target) return new Response('Not found', { status: 404 });
        target.applicationStatus = body.applicationStatus;
        return new Response(
          JSON.stringify({
            listing: target,
            tabCounts: computeCounts(store),
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    });

    const { container } = renderWithQuery(
      <HuntOverviewPage huntId={huntId} currentUserId={editorUserId} />,
    );

    await waitFor(() => {
      expect(screen.getByText('No new listings waiting for review')).toBeTruthy();
    });

    // Open Add a Listing drawer
    fireEvent.click(screen.getByRole('button', { name: 'Add a Listing' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Add a Listing' })).toBeTruthy();
    });

    // Axe check with open drawer
    const drawerAxe = await axe(container);
    expect(drawerAxe.violations).toHaveLength(0);

    // Submit pasted text -> triggers inline hard-filter rejection
    fireEvent.change(screen.getByLabelText('Listing Title (Optional)'), {
      target: { value: 'Mineola Senior Lofts' },
    });
    fireEvent.change(screen.getByLabelText('Listing Details'), {
      target: { value: '1 Bedroom $1,900/month elevator building in Mineola, NY. Heat included.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review & Add Listing' }));

    await waitFor(() => {
      expect(screen.getByText('This listing did not meet your required rules')).toBeTruthy();
    });

    // Override with forcePersist
    fireEvent.click(screen.getByRole('button', { name: 'Save to Feed Anyway' }));

    await waitFor(() => {
      expect(screen.getByText('Mineola Senior Lofts')).toBeTruthy();
    });

    // Verify card anatomy: badge, deadline banner, red-flag banner, tel: link, checklist
    expect(screen.getByText('Strong Match — 88/100')).toBeTruthy();
    expect(screen.getByText(/Application Deadline: Friday, Jan 15, 2027/i)).toBeTruthy();
    expect(screen.getByText('Warning: Please double-check this listing')).toBeTruthy();
    const telLink = screen.getByRole('link', {
      name: /Call 516-555-0199 about Mineola Senior Lofts/i,
    });
    expect(telLink.getAttribute('href')).toBe('tel:5165550199');
    expect(screen.getByLabelText('Confirm no upfront fee is required before touring')).toBeTruthy();

    // Axe check on populated feed
    const feedAxe = await axe(container);
    expect(feedAxe.violations).toHaveLength(0);

    // Submit Interested feedback with note -> moves to Interested tab
    fireEvent.change(screen.getByLabelText('Tell Us Why (Optional Note)'), {
      target: { value: 'Looks bright and quiet.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Interested in Mineola Senior Lofts' }));

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Interested\s+1/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('tab', { name: /Interested\s+1/i }));
    await waitFor(() => {
      expect(screen.getByText('Bob Editor: Interested')).toBeTruthy();
    });

    // Mark Applied -> moves to Applied / Waitlisted tab
    fireEvent.click(screen.getByRole('button', { name: 'Mark Applied for Mineola Senior Lofts' }));
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Applied \/ Waitlisted\s+1/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('tab', { name: /Applied \/ Waitlisted\s+1/i }));
    await waitFor(() => {
      expect(screen.getByText('Mineola Senior Lofts')).toBeTruthy();
    });

    // Submit pure reportFlag -> moves to Passed tab
    fireEvent.click(screen.getByRole('button', { name: 'Report: Listing Gone / Incorrect Info' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Report' }));
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Passed\s+1/i })).toBeTruthy();
    });
  });

  it('hides Add a Listing and triage controls for viewer role and passes axe', async () => {
    const listing = makeListing('01950000-0000-7000-8000-000000000902', 'Hempstead Senior Commons');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const url = new URL(urlStr, 'http://localhost:3000');
      if (url.pathname === `/api/hunts/${huntId}`) {
        return new Response(JSON.stringify(makeDetail('viewer')), { status: 200 });
      }
      if (url.pathname === `/api/hunts/${huntId}/listings`) {
        return new Response(
          JSON.stringify({
            listings: [listing],
            nextCursor: null,
            tabCounts: { needsReview: 1, interested: 0, appliedWaitlisted: 0, passed: 0 },
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const { container } = renderWithQuery(
      <HuntOverviewPage huntId={huntId} currentUserId={viewerUserId} />,
    );

    await waitFor(() => {
      expect(screen.getByText('Hempstead Senior Commons')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: 'Add a Listing' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Interested in/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Mark Applied/i })).toBeNull();

    const axeResults = await axe(container);
    expect(axeResults.violations).toHaveLength(0);
  });
});

describe('ListingCard confidence, dates & status (specs/07 §2.3)', () => {
  const cardId = '01950000-0000-7000-8000-000000000903';
  const noop = async () => undefined;
  const renderCard = (listing: ListingCardDto) => (
    <ListingCard
      listing={listing}
      huntTimezone="America/New_York"
      canEdit
      onSubmitFeedback={noop}
      onUpdateStatus={noop}
    />
  );
  const low = <T,>(value: T) => ({ value, confidence: 'low' as const, quote: null });

  it('never presents low-confidence values as facts', () => {
    const base = makeListing(cardId, 'Unverified Home', { applicationDeadline: null });
    const f = base.extractedFeatures;
    render(
      renderCard({
        ...base,
        extractedFeatures: {
          ...f,
          unitOfferings: f.unitOfferings.map((o) => ({ ...o, monthlyRent: low(1250) })),
          hasParking: low(true),
          contactPhone: low('516-555-0199'),
          accessibility: {
            ...f.accessibility,
            hasElevator: low(true),
            stepFreeEntrance: low(true),
          },
          availability: { ...f.availability, applicationDeadline: low('2027-01-15') },
        },
      }),
    );
    expect(screen.queryByText('$1,250/month')).toBeNull();
    expect(screen.queryByText('Parking available')).toBeNull();
    expect(screen.getByText('Confirm stairs/elevator')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Call/ })).toBeNull();
    expect(screen.queryByText(/Application Deadline:/)).toBeNull();
    expect(screen.getByText(/Possible Deadline: Friday, Jan 15, 2027/)).toBeTruthy();
    expect(screen.getByText('Please confirm this date with the landlord.')).toBeTruthy();
  });

  it('renders without a deadline banner when the date is impossible', () => {
    const base = makeListing(cardId, 'Bad Date Home', { applicationDeadline: null });
    base.extractedFeatures.availability.applicationDeadline = {
      value: '2027-02-30',
      confidence: 'high',
      quote: 'Feb 30',
    };
    render(renderCard(base));
    expect(screen.getByText('Bad Date Home')).toBeTruthy();
    expect(screen.queryByText(/Deadline:/)).toBeNull();
  });

  it('keeps the status dropdown in step after a vote changes the status', () => {
    const { rerender } = render(
      renderCard(makeListing(cardId, 'Home', { applicationStatus: 'interested' })),
    );
    rerender(renderCard(makeListing(cardId, 'Home', { applicationStatus: 'reviewing' })));
    expect((screen.getByLabelText('Change status') as HTMLSelectElement).value).toBe('reviewing');
    expect(
      (screen.getByRole('button', { name: 'Update Status for Home' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('shows an error when loading more listings fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost:3000');
      if (url.pathname === `/api/hunts/${huntId}`) {
        return new Response(JSON.stringify(makeDetail('viewer')), { status: 200 });
      }
      if (url.searchParams.get('cursor')) {
        return new Response('{}', { status: 500 });
      }
      return new Response(
        JSON.stringify({
          listings: [makeListing(cardId, 'First Page Home')],
          nextCursor: 'next',
          tabCounts: { needsReview: 2, interested: 0, appliedWaitlisted: 0, passed: 0 },
        }),
        { status: 200 },
      );
    });
    renderWithQuery(<HuntOverviewPage huntId={huntId} currentUserId={viewerUserId} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load More Listings' }));
    expect(await screen.findByText(/could not load more listings/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load More Listings' })).toBeTruthy();
  });
});
