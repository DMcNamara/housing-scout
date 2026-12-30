import { randomBytes } from 'node:crypto';
import {
  and,
  createDb,
  createPool,
  type Database,
  desc,
  eq,
  houseHuntMembers,
  houseHunts,
  inArray,
  listings,
  migrateDatabase,
  pipelineRuns,
  seenListings,
  sessions,
  users,
} from '@housing-scout/db';
import {
  CandidateEvaluationError,
  type evaluateCandidate,
  type fetchSafeListingUrl,
} from '@housing-scout/pipeline';
import {
  compileRenderedPrompt,
  type ExtractedFeatures,
  type HouseHuntMemoryDoc,
  type ListListingsResponse,
  type ManualListingResponse,
  type StructuredCriteria,
} from '@housing-scout/shared';
import { makeSignature } from 'better-auth/crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { createAuth, parseBootstrapAdminEmails } from '../auth.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const testDbUrl = resolveTestDatabaseUrl();
const AUTH_SECRET = 'm5-integration-test-secret-32-chars-min';

const sampleCriteria: StructuredCriteria = {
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
    applicantAge: 70,
    annualGrossIncomeUsd: 42750,
    vouchers: ['section_8'],
    includeWaitlistsAndLotteries: true,
  },
};

const samplePreferencesDoc: HouseHuntMemoryDoc = {
  narrativeSummary: '70-year-old renter seeking a quiet, step-free 1BR in Nassau County.',
  rules: [
    {
      ruleId: 'hard-elevator',
      category: 'hard_constraint',
      statement: 'Must have an elevator or ground-floor unit.',
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
  ],
};

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

function makeFeatures(overrides: Partial<ExtractedFeatures> = {}): ExtractedFeatures {
  return {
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
    scamOrDuplicateRedFlags: [],
    ...overrides,
  };
}

const emptyHardFilter = {
  passed: true,
  rejectRuleCode: null,
  rejectReason: null,
  failures: [],
  verifiedFeatures: makeFeatures(),
  downgradedQuoteFields: [],
  eligibilityCheckSummary: 'qualified',
  mandatoryVerifyQuestions: [],
};

const sampleTokenTotals = {
  promptTokens: 320,
  completionTokens: 110,
  estimatedCostUsd: 0.0004,
  byStage: {
    stage1: {
      modelId: 'gemini-3.5-flash-lite',
      inputTokens: 200,
      outputTokens: 60,
      estimatedCostUsd: 0.0001,
    },
    stage2: {
      modelId: 'gemini-helium',
      inputTokens: 120,
      outputTokens: 50,
      estimatedCostUsd: 0.0003,
    },
  },
};

async function createSessionCookie(
  db: Database,
  user: { id: string; name: string; email: string },
): Promise<string> {
  await db
    .insert(users)
    .values({
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: true,
    })
    .onConflictDoNothing();

  const token = randomBytes(24).toString('base64url');
  const sessionId = `sess-${randomBytes(12).toString('hex')}`;
  await db.insert(sessions).values({
    id: sessionId,
    userId: user.id,
    token,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });

  const signature = await makeSignature(token, AUTH_SECRET);
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

/**
 * M5 integration tests for manual URL/paste ingestion, SSRF enforcement,
 * cursor pagination, status transitions, and collaborative feedback.
 * Covers `specs/04-ingestion-adapters.md §4`, `specs/06-api-contract.md §2.3`,
 * and `specs/07-frontend-ux-and-digests.md §2.3`.
 */
describe('M5 manual ingest, listing feed, status & feedback integration', () => {
  const pool = createPool(testDbUrl);
  const db: Database = createDb(pool);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const ownerUser = {
    id: `m5-owner-${suffix}`,
    name: 'Alice Owner',
    email: `m5-owner-${suffix}@example.com`,
  };
  const editorUser = {
    id: `m5-editor-${suffix}`,
    name: 'Bob Editor',
    email: `m5-editor-${suffix}@example.com`,
  };
  const viewerUser = {
    id: `m5-viewer-${suffix}`,
    name: 'Carol Viewer',
    email: `m5-viewer-${suffix}@example.com`,
  };
  const outsiderUser = {
    id: `m5-outsider-${suffix}`,
    name: 'Dan Outsider',
    email: `m5-outsider-${suffix}@example.com`,
  };

  const auth = createAuth({
    db,
    baseURL: 'http://localhost:3000',
    secret: AUTH_SECRET,
    googleClientId: 'test-client-id',
    googleClientSecret: 'test-client-secret',
    bootstrapAdminEmails: parseBootstrapAdminEmails(ownerUser.email),
  });

  let ownerCookie = '';
  let editorCookie = '';
  let viewerCookie = '';
  let outsiderCookie = '';
  let huntId = '';
  let otherHuntId = '';

  beforeAll(async () => {
    await ensureTestDatabase(testDbUrl);
    await migrateDatabase(db);
    ownerCookie = await createSessionCookie(db, ownerUser);
    editorCookie = await createSessionCookie(db, editorUser);
    viewerCookie = await createSessionCookie(db, viewerUser);
    outsiderCookie = await createSessionCookie(db, outsiderUser);

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId: ownerUser.id,
        name: "M5 Mom's Search",
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePreferencesDoc,
        renderedPrompt: compileRenderedPrompt(samplePreferencesDoc),
        timezone: 'America/New_York',
        digestTimeLocal: '08:00',
      })
      .returning({ id: houseHunts.id });
    huntId = hunt?.id ?? '';

    const [otherHunt] = await db
      .insert(houseHunts)
      .values({
        ownerId: outsiderUser.id,
        name: 'Other Search',
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePreferencesDoc,
        renderedPrompt: compileRenderedPrompt(samplePreferencesDoc),
        timezone: 'America/New_York',
        digestTimeLocal: '08:00',
      })
      .returning({ id: houseHunts.id });
    otherHuntId = otherHunt?.id ?? '';

    await db.insert(houseHuntMembers).values([
      { huntId, userId: ownerUser.id, role: 'owner', digestSubscribed: true },
      { huntId, userId: editorUser.id, role: 'editor', digestSubscribed: true },
      { huntId, userId: viewerUser.id, role: 'viewer', digestSubscribed: true },
      { huntId: otherHuntId, userId: outsiderUser.id, role: 'owner', digestSubscribed: true },
    ]);
  });

  afterAll(async () => {
    const huntIds = [huntId, otherHuntId].filter(Boolean);
    if (huntIds.length > 0) {
      await db.delete(houseHunts).where(inArray(houseHunts.id, huntIds));
    }
    await db
      .delete(users)
      .where(inArray(users.id, [ownerUser.id, editorUser.id, viewerUser.id, outsiderUser.id]));
    await pool.end();
  });

  it('persists pasted listing text, tracks pipeline_runs, and converts local deadline to UTC 23:59:59 EST', async () => {
    const stubEvaluate = vi.fn<typeof evaluateCandidate>(async () => ({
      disposition: 'matched',
      extractedFeatures: makeFeatures(),
      hardFilter: emptyHardFilter,
      evaluation: {
        score: 88,
        tier: 'strong',
        plainEnglishSummary: 'Quiet elevator 1-bedroom in Nassau with heat and parking included.',
        pros: ['Elevator building', 'Heat and hot water included'],
        cons: ['Lottery deadline coming up'],
        verifyWithLandlord: ['Confirm voucher paperwork timeline'],
        shouldPersist: true,
      },
      tokenTotals: sampleTokenTotals,
    }));

    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: stubEvaluate,
    });

    const res = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: editorCookie },
      payload: {
        title: 'Mineola Senior Lofts',
        rawText:
          '1 Bedroom $1,250/month elevator building in Mineola, NY. Heat and hot water included. Apply by Jan 15, 2027.',
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json<ManualListingResponse>();
    expect(body.outcome).toBe('persisted');
    if (body.outcome === 'persisted') {
      expect(body.listing.title).toBe('Mineola Senior Lofts');
      expect(body.listing.judgeScore).toBe(88);
      expect(body.listing.judgeTier).toBe('strong');
      expect(body.listing.applicationDeadline).toBe('2027-01-16T04:59:59.000Z');
      expect(body.listing.municipality).toBe('Mineola');
      expect(body.listing.state).toBe('NY');
      expect(body.tabCounts.needsReview).toBe(1);
    }

    const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, huntId));
    expect(runs.length).toBeGreaterThanOrEqual(1);
    await app.close();
  });

  it('returns hard-filter rejection inline and persists with warnings when forcePersist is true', async () => {
    const stubEvaluate = vi.fn<typeof evaluateCandidate>(async (input) => {
      if (!input.forcePersist) {
        return {
          disposition: 'rejected_hard_filter',
          extractedFeatures: makeFeatures(),
          hardFilter: {
            ...emptyHardFilter,
            passed: false,
            rejectRuleCode: 'OVER_MAX_RENT',
            rejectReason: 'Monthly rent ($2200) exceeds ceiling ($1815).',
            failures: [
              {
                ruleCode: 'OVER_MAX_RENT',
                reason: 'Monthly rent ($2200) exceeds ceiling ($1815).',
              },
            ],
          },
          rejectRuleCode: 'OVER_MAX_RENT',
          rejectReason: 'Monthly rent ($2200) exceeds ceiling ($1815).',
          tokenTotals: sampleTokenTotals,
        };
      }
      return {
        disposition: 'matched',
        extractedFeatures: makeFeatures(),
        hardFilter: {
          ...emptyHardFilter,
          passed: false,
          rejectRuleCode: 'OVER_MAX_RENT',
          rejectReason: 'Monthly rent ($2200) exceeds ceiling ($1815).',
          failures: [
            {
              ruleCode: 'OVER_MAX_RENT',
              reason: 'Monthly rent ($2200) exceeds ceiling ($1815).',
            },
          ],
        },
        evaluation: {
          score: 54,
          tier: 'possible',
          plainEnglishSummary:
            'Accessible elevator apartment, but rent is above your target limit.',
          pros: ['Step-free entrance'],
          cons: ['Rent is higher than budget'],
          verifyWithLandlord: ['Ask if voucher covers the higher rent'],
          shouldPersist: true,
        },
        tokenTotals: sampleTokenTotals,
      };
    });

    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: stubEvaluate,
    });

    const textPayload =
      'Garden City Towers 1 Bedroom $2,200/month with elevator and parking near LIRR station.';

    const firstRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: editorCookie },
      payload: { title: 'Garden City Towers', rawText: textPayload },
    });
    expect(firstRes.statusCode).toBe(200);
    const firstBody = firstRes.json<ManualListingResponse>();
    expect(firstBody.outcome).toBe('rejected_hard_filter');

    const [seenRejected] = await db
      .select()
      .from(seenListings)
      .where(
        and(eq(seenListings.huntId, huntId), eq(seenListings.disposition, 'rejected_hard_filter')),
      );
    expect(seenRejected).toBeTruthy();

    const overrideRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: editorCookie },
      payload: { title: 'Garden City Towers', rawText: textPayload, forcePersist: true },
    });
    expect(overrideRes.statusCode).toBe(201);
    const overrideBody = overrideRes.json<ManualListingResponse>();
    expect(overrideBody.outcome).toBe('persisted');
    if (overrideBody.outcome === 'persisted') {
      expect(overrideBody.listing.judgeScore).toBe(54);
      expect(overrideBody.hardFilterWarnings).toHaveLength(1);
      expect(overrideBody.listing.judgeCons[0]).toContain('OVER_MAX_RENT');
    }

    await app.close();
  });

  it('returns judge weak rejection inline and allows forcePersist override', async () => {
    const stubEvaluate = vi.fn<typeof evaluateCandidate>(async () => ({
      disposition: 'rejected_judge',
      extractedFeatures: makeFeatures(),
      hardFilter: emptyHardFilter,
      evaluation: {
        score: 42,
        tier: 'weak',
        plainEnglishSummary: 'Unusual deposit request and missing landlord details.',
        pros: ['Near bus stop'],
        cons: ['Possible red flag in ad wording'],
        verifyWithLandlord: ['Verify management company license'],
        shouldPersist: false,
      },
      tokenTotals: sampleTokenTotals,
    }));

    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: stubEvaluate,
    });

    const weakText = 'Westbury Room 1BR listing — email for fee before seeing the apartment.';
    const res1 = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: ownerCookie },
      payload: { title: 'Westbury Room', rawText: weakText },
    });
    expect(res1.statusCode).toBe(200);
    expect(res1.json<ManualListingResponse>().outcome).toBe('rejected_judge');

    const res2 = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: ownerCookie },
      payload: { title: 'Westbury Room', rawText: weakText, forcePersist: true },
    });
    expect(res2.statusCode).toBe(201);
    const body2 = res2.json<ManualListingResponse>();
    expect(body2.outcome).toBe('persisted');
    if (body2.outcome === 'persisted') {
      expect(body2.listing.judgeTier).toBe('weak');
      expect(body2.listing.judgeScore).toBe(42);
    }

    // Monitoring data (M8): the rejection and the override are both recorded.
    const [seen] = await db
      .select()
      .from(seenListings)
      .where(and(eq(seenListings.huntId, huntId), eq(seenListings.title, 'Westbury Room')));
    expect(seen).toMatchObject({
      url: null,
      disposition: 'matched',
      judgeScore: 42,
      judgeSummary: 'Unusual deposit request and missing landlord details.',
      extractedFeatures: makeFeatures(),
    });
    const runs = await db
      .select()
      .from(pipelineRuns)
      .where(eq(pipelineRuns.huntId, huntId))
      .orderBy(desc(pipelineRuns.id))
      .limit(2);
    expect(runs.map((run) => run.stats)).toMatchObject([
      { rejectedJudge: 0, persistedWeak: 1, rejectionsByCode: {}, adapterTypes: ['manual'] },
      { rejectedJudge: 1, persistedWeak: 0, rejectionsByCode: { JUDGE_REJECTED: 1 } },
    ]);

    await app.close();
  });

  it('uses only a location stated in the listing for income limits, never the search criteria', async () => {
    const stubEvaluate = vi.fn<typeof evaluateCandidate>(async () => {
      throw new Error('stop after capturing input');
    });
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: stubEvaluate,
    });
    // The hunt's only jurisdiction is Nassau.
    for (const rawText of [
      '1BR in Astoria, NY 11102. 50% AMI units, $1,400/month.',
      'Sunny 1BR with elevator. 50% AMI units, $1,400/month.',
    ]) {
      await app.inject({
        method: 'POST',
        url: `/api/hunts/${otherHuntId}/listings/manual`,
        headers: { cookie: outsiderCookie },
        payload: { rawText },
      });
    }
    const [astoria, unstated] = stubEvaluate.mock.calls.map(([input]) => input);
    expect(astoria?.location).toEqual({ state: 'NY', municipality: 'Astoria' });
    expect(astoria?.hudLimits?.mtspLihtc?.areaName).toContain('New York');
    expect(unstated?.location).toBeUndefined();
    expect(unstated?.hudLimits).toEqual({ section8: null, mtspLihtc: null });
    await app.close();
  });

  it('records spend for failed evaluations so retries count toward the budget', async () => {
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: async () => {
        throw new CandidateEvaluationError('stage2', sampleTokenTotals, new Error('boom'));
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/hunts/${otherHuntId}/listings/manual`,
      headers: { cookie: outsiderCookie },
      payload: { rawText: 'A listing whose evaluation fails in Stage 2.' },
    });
    expect(res.statusCode).toBe(503);
    const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, otherHuntId));
    const failed = runs.find((run) => run.tokenUsage.estimatedCostUsd === 0.0004);
    expect(failed?.errors).toEqual([{ stage: 'stage2', code: 'EVALUATION_FAILED' }]);
    await app.close();
  });

  it.each([
    ['unverified', { value: '2027-01-15', confidence: 'low' as const, quote: null }],
    ['impossible', { value: '2027-02-30', confidence: 'high' as const, quote: 'Feb 30' }],
  ])('saves a listing with an %s deadline without storing the date', async (label, deadline) => {
    const features = makeFeatures();
    features.availability.applicationDeadline = deadline;
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: async () => ({
        disposition: 'matched',
        extractedFeatures: features,
        hardFilter: emptyHardFilter,
        evaluation: {
          score: 60,
          tier: 'possible',
          plainEnglishSummary: 'Worth a closer look.',
          pros: [],
          cons: [],
          verifyWithLandlord: [],
          shouldPersist: true,
        },
        tokenTotals: sampleTokenTotals,
      }),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/hunts/${otherHuntId}/listings/manual`,
      headers: { cookie: outsiderCookie },
      payload: { rawText: `Listing with an ${label} application deadline.` },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<ManualListingResponse>();
    expect(body.outcome === 'persisted' && body.listing.applicationDeadline).toBeNull();
    await app.close();
  });

  it('blocks SSRF URLs before calling the pipeline and enforces RBAC on manual ingest', async () => {
    const stubEvaluate = vi.fn<typeof evaluateCandidate>();
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      evaluateCandidate: stubEvaluate,
    });

    for (const badUrl of ['https://169.254.169.254/latest/meta-data/', 'http://127.0.0.1/admin']) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/listings/manual`,
        headers: { cookie: editorCookie },
        payload: { url: badUrl },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('SSRF_BLOCKED');
    }

    const viewerRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: viewerCookie },
      payload: { rawText: 'Valid length listing text that a viewer should not submit.' },
    });
    expect(viewerRes.statusCode).toBe(403);

    const outsiderRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: outsiderCookie },
      payload: { rawText: 'Valid length listing text that an outsider should not submit.' },
    });
    expect(outsiderRes.statusCode).toBe(404);

    expect(stubEvaluate).not.toHaveBeenCalled();
    await app.close();
  });

  it('fetches safe URL via injected fetcher and records URL-based submission', async () => {
    const stubFetch = vi.fn<typeof fetchSafeListingUrl>(async () => ({
      finalUrl: 'https://www.lihp.org/rentals/hempstead-senior',
      title: 'Hempstead Senior Commons',
      rawText: 'Hempstead Senior Commons 1 Bedroom $1,150/mo elevator building for 62+ adults.',
      contentType: 'text/html',
      byteLength: 512,
    }));
    const stubEvaluate = vi.fn<typeof evaluateCandidate>(async () => ({
      disposition: 'matched',
      extractedFeatures: makeFeatures(),
      hardFilter: emptyHardFilter,
      evaluation: {
        score: 91,
        tier: 'strong',
        plainEnglishSummary: 'Strong fit in Hempstead with elevator and affordable rent.',
        pros: ['Low rent', 'Elevator'],
        cons: [],
        verifyWithLandlord: [],
        shouldPersist: true,
      },
      tokenTotals: sampleTokenTotals,
    }));

    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      fetchListingUrl: stubFetch,
      evaluateCandidate: stubEvaluate,
    });

    const res = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/manual`,
      headers: { cookie: editorCookie },
      payload: { url: 'https://www.lihp.org/rentals/hempstead-senior' },
    });

    expect(res.statusCode).toBe(201);
    expect(stubFetch).toHaveBeenCalledTimes(1);
    const body = res.json<ManualListingResponse>();
    expect(body.outcome).toBe('persisted');
    if (body.outcome === 'persisted') {
      expect(body.listing.title).toBe('Hempstead Senior Commons');
      expect(body.listing.judgeScore).toBe(91);
    }

    await app.close();
  });

  it('supports cursor pagination, tab filters, feedback/reportFlag, status updates, and deadline-pinned applied tab', async () => {
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
    });

    // Viewer can read paginated feed (limit=2)
    const page1Res = await app.inject({
      method: 'GET',
      url: `/api/hunts/${huntId}/listings?tab=needs_review&limit=2`,
      headers: { cookie: viewerCookie },
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json<ListListingsResponse>();
    expect(page1.listings).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.listings[0]?.judgeScore).toBeGreaterThanOrEqual(
      page1.listings[1]?.judgeScore ?? 0,
    );

    const page2Res = await app.inject({
      method: 'GET',
      url: `/api/hunts/${huntId}/listings?tab=needs_review&limit=2&cursor=${encodeURIComponent(page1.nextCursor ?? '')}`,
      headers: { cookie: viewerCookie },
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json<ListListingsResponse>();
    const allIds = [...page1.listings, ...page2.listings].map((l) => l.id);
    expect(new Set(allIds).size).toBe(allIds.length);

    // Outsider denied (404)
    const outsiderGet = await app.inject({
      method: 'GET',
      url: `/api/hunts/${huntId}/listings`,
      headers: { cookie: outsiderCookie },
    });
    expect(outsiderGet.statusCode).toBe(404);

    // Feedback validation: missing rating and reportFlag -> 400
    const firstId = page1.listings[0]?.id ?? '';
    const secondId = page1.listings[1]?.id ?? '';
    const thirdId = page2.listings[0]?.id ?? '';
    const fourthId = page2.listings[1]?.id ?? '';

    const badFb = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/${firstId}/feedback`,
      headers: { cookie: editorCookie },
      payload: { commentText: 'No rating or flag' },
    });
    expect(badFb.statusCode).toBe(400);

    // Viewer cannot post feedback or update status
    const viewerFb = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/${firstId}/feedback`,
      headers: { cookie: viewerCookie },
      payload: { rating: 'interested' },
    });
    expect(viewerFb.statusCode).toBe(403);

    const viewerStatus = await app.inject({
      method: 'PATCH',
      url: `/api/hunts/${huntId}/listings/${firstId}/status`,
      headers: { cookie: viewerCookie },
      payload: { applicationStatus: 'applied' },
    });
    expect(viewerStatus.statusCode).toBe(403);

    // Two collaborators vote on the same listing; both feedback rows preserved
    const fb1 = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/${firstId}/feedback`,
      headers: { cookie: editorCookie },
      payload: { rating: 'interested', commentText: 'Great elevator access!' },
    });
    expect(fb1.statusCode).toBe(201);
    expect(fb1.json().listing.applicationStatus).toBe('interested');

    const fb2 = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/${firstId}/feedback`,
      headers: { cookie: ownerCookie },
      payload: { rating: 'maybe', commentText: 'Let us call about laundry first.' },
    });
    expect(fb2.statusCode).toBe(201);
    expect(fb2.json().listing.applicationStatus).toBe('reviewing');
    expect(fb2.json().listing.feedback).toHaveLength(2);

    // Pure reportFlag (rating: null) transitions to unavailable (Passed tab)
    const flagRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${huntId}/listings/${secondId}/feedback`,
      headers: { cookie: editorCookie },
      payload: { reportFlag: 'listing_gone', rating: null, commentText: 'Phone said rented.' },
    });
    expect(flagRes.statusCode).toBe(201);
    expect(flagRes.json().listing.applicationStatus).toBe('unavailable');

    // Move two listings to applied/waitlisted with distinct deadlines to verify pinned sorting
    await db
      .update(listings)
      .set({ applicationDeadline: new Date('2027-02-01T04:59:59.000Z') })
      .where(eq(listings.id, thirdId));
    await db.update(listings).set({ applicationDeadline: null }).where(eq(listings.id, fourthId));

    const appliedRes1 = await app.inject({
      method: 'PATCH',
      url: `/api/hunts/${huntId}/listings/${thirdId}/status`,
      headers: { cookie: editorCookie },
      payload: { applicationStatus: 'applied' },
    });
    expect(appliedRes1.statusCode).toBe(200);

    const appliedRes2 = await app.inject({
      method: 'PATCH',
      url: `/api/hunts/${huntId}/listings/${fourthId}/status`,
      headers: { cookie: editorCookie },
      payload: { applicationStatus: 'waitlisted' },
    });
    expect(appliedRes2.statusCode).toBe(200);

    // Cross-hunt listingId rejected with 404
    const crossHuntStatus = await app.inject({
      method: 'PATCH',
      url: `/api/hunts/${otherHuntId}/listings/${firstId}/status`,
      headers: { cookie: outsiderCookie },
      payload: { applicationStatus: 'applied' },
    });
    expect(crossHuntStatus.statusCode).toBe(404);

    // Applied/Waitlisted tab pins upcoming deadline first (thirdId before fourthId)
    const appliedFeedRes = await app.inject({
      method: 'GET',
      url: `/api/hunts/${huntId}/listings?tab=applied_waitlisted`,
      headers: { cookie: viewerCookie },
    });
    expect(appliedFeedRes.statusCode).toBe(200);
    const appliedFeed = appliedFeedRes.json<ListListingsResponse>();
    expect(appliedFeed.listings.map((l) => l.id)).toEqual([thirdId, fourthId]);
    expect(appliedFeed.tabCounts).toEqual({
      needsReview: 0,
      interested: 1,
      appliedWaitlisted: 2,
      passed: 1,
    });

    // Tier filter works
    const strongOnly = await app.inject({
      method: 'GET',
      url: `/api/hunts/${huntId}/listings?tier=strong`,
      headers: { cookie: viewerCookie },
    });
    expect(strongOnly.statusCode).toBe(200);
    expect(
      strongOnly.json<ListListingsResponse>().listings.every((l) => l.judgeTier === 'strong'),
    ).toBe(true);

    await app.close();
  });
});
