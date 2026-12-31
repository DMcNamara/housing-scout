import { randomBytes } from 'node:crypto';
import {
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntMembers,
  houseHunts,
  ingestionSources,
  migrateDatabase,
  sessions,
  users,
  withHuntAdvisoryLock,
} from '@housing-scout/db';
import type { AdapterRegistry, evaluateCandidate, IngestionAdapter } from '@housing-scout/pipeline';
import {
  type AdapterType,
  compileRenderedPrompt,
  type HouseHuntMemoryDoc,
  type ListRunsResponse,
  type ListSourcesResponse,
  type StructuredCriteria,
  type TriggerRunResponse,
} from '@housing-scout/shared';
import { makeSignature } from 'better-auth/crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { createAuth, parseBootstrapAdminEmails } from '../auth.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const AUTH_SECRET = 'm6-ops-integration-secret-32-chars-min';

const sampleCriteria: StructuredCriteria = {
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
    annualGrossIncomeUsd: 55000,
    vouchers: [],
    includeWaitlistsAndLotteries: true,
  },
};

const samplePreferencesDoc: HouseHuntMemoryDoc = {
  narrativeSummary: 'Test search preferences.',
  rules: [],
};

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

describe('Owner Ops /sources & /runs API (integration)', () => {
  const testDbUrl = resolveTestDatabaseUrl();
  let pool: ReturnType<typeof createPool>;
  let db: Database;
  const createdUserIds: string[] = [];
  const createdHuntIds: string[] = [];

  async function createSessionCookie(userId: string): Promise<string> {
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db.insert(sessions).values({
      id: `sess-${randomBytes(8).toString('hex')}`,
      userId,
      token,
      expiresAt,
    });
    const sig = await makeSignature(token, AUTH_SECRET);
    return `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
  }

  async function seedUser(label: string) {
    const id = `ops-user-${label}-${randomBytes(4).toString('hex')}`;
    createdUserIds.push(id);
    await db.insert(users).values({
      id,
      name: `User ${label}`,
      email: `${id}@example.com`,
      emailVerified: true,
    });
    const cookie = await createSessionCookie(id);
    return { id, cookie };
  }

  beforeAll(async () => {
    await ensureTestDatabase(testDbUrl);
    pool = createPool(testDbUrl);
    db = createDb(pool);
    await migrateDatabase(db);
  });

  afterAll(async () => {
    if (!db || !pool) return;
    for (const huntId of createdHuntIds) {
      await db.delete(houseHunts).where(eq(houseHunts.id, huntId));
    }
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await pool.end();
  });

  async function setupAppAndHunt(adapters?: AdapterRegistry, evalFn?: typeof evaluateCandidate) {
    const owner = await seedUser('owner');
    const editor = await seedUser('editor');
    const viewer = await seedUser('viewer');
    const outsider = await seedUser('outsider');

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId: owner.id,
        name: 'M6 Ops Test Hunt',
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePreferencesDoc,
        renderedPrompt: compileRenderedPrompt(samplePreferencesDoc),
      })
      .returning();
    if (!hunt) throw new Error('Failed to create hunt.');
    createdHuntIds.push(hunt.id);

    await db.insert(houseHuntMembers).values([
      { huntId: hunt.id, userId: owner.id, role: 'owner', digestSubscribed: true },
      { huntId: hunt.id, userId: editor.id, role: 'editor', digestSubscribed: true },
      { huntId: hunt.id, userId: viewer.id, role: 'viewer', digestSubscribed: false },
    ]);

    const [lihpSource] = await db
      .insert(ingestionSources)
      .values({
        huntId: hunt.id,
        adapterType: 'lihp',
        label: 'LIHP Rentals',
        config: {},
        enabled: true,
      })
      .returning();
    if (!lihpSource) throw new Error('Failed to create source.');

    const auth = createAuth({
      db,
      baseURL: 'http://localhost:3000',
      secret: AUTH_SECRET,
      bootstrapAdminEmails: parseBootstrapAdminEmails(''),
    });

    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      adapters,
      evaluateCandidate: evalFn,
    });

    return { app, hunt, lihpSource, owner, editor, viewer, outsider };
  }

  it('enforces owner-only RBAC across /sources and /runs routes', async () => {
    const { app, hunt, lihpSource, editor, viewer, outsider } = await setupAppAndHunt();

    const endpoints: Array<{
      method: 'GET' | 'POST' | 'PATCH';
      url: string;
      payload?: Record<string, unknown>;
    }> = [
      { method: 'GET', url: `/api/hunts/${hunt.id}/sources` },
      {
        method: 'POST',
        url: `/api/hunts/${hunt.id}/sources`,
        payload: { adapterType: 'lihp', label: 'Extra', config: {}, enabled: true },
      },
      {
        method: 'PATCH',
        url: `/api/hunts/${hunt.id}/sources/${lihpSource.id}`,
        payload: { enabled: false },
      },
      { method: 'POST', url: `/api/hunts/${hunt.id}/runs`, payload: {} },
      { method: 'GET', url: `/api/hunts/${hunt.id}/runs` },
    ];

    for (const ep of endpoints) {
      const editorRes = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: { cookie: editor.cookie },
        payload: ep.payload,
      });
      expect(editorRes.statusCode).toBe(403);

      const viewerRes = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: { cookie: viewer.cookie },
        payload: ep.payload,
      });
      expect(viewerRes.statusCode).toBe(403);

      const outsiderRes = await app.inject({
        method: ep.method,
        url: ep.url,
        headers: { cookie: outsider.cookie },
        payload: ep.payload,
      });
      expect(outsiderRes.statusCode).toBe(404);
    }

    await app.close();
  });

  it('creates, lists, toggles, and SSRF-validates sources and triggers/lists pipeline runs', async () => {
    const mockAdapter: IngestionAdapter = {
      adapterType: 'lihp',
      async fetchCandidates() {
        return [
          {
            externalId: 'lihp:ops-demo',
            sourceType: 'lihp',
            url: 'https://www.lihp.org/project/ops-demo/',
            title: 'Ops Demo Apartments',
            rawText: 'Studio $1,400/mo in Bay Shore, NY.',
            municipality: 'Bay Shore',
            state: 'NY',
            listedRentHint: 1400,
            fetchedAt: '2026-12-30T15:00:00.000Z',
          },
        ];
      },
    };
    const mockEval = vi.fn<typeof evaluateCandidate>(async () => ({
      disposition: 'matched',
      extractedFeatures: {
        unitOfferings: [
          {
            label: 'Studio',
            bedrooms: { value: 0, confidence: 'high', quote: 'Studio' },
            monthlyRent: { value: 1400, confidence: 'high', quote: '$1,400' },
            rentIsIncomeBased: { value: false, confidence: 'high', quote: '$1,400' },
            amiTiers: { value: [80], confidence: 'high', quote: '80%' },
            minAnnualIncomeRequiredUsd: unknownField,
            maxAnnualIncomeCapUsd: unknownField,
          },
        ],
        utilitiesIncluded: unknownField,
        petsAllowed: unknownField,
        petNotes: unknownField,
        acType: unknownField,
        laundry: unknownField,
        hasParking: unknownField,
        accessibility: {
          hasElevator: unknownField,
          isGroundFloor: unknownField,
          isUpperFloorWalkup: unknownField,
          stepFreeEntrance: unknownField,
          adaAccommodations: unknownField,
        },
        eligibility: {
          isIncomeRestricted: unknownField,
          ageRestrictedMin: unknownField,
          acceptsVouchers: unknownField,
        },
        availability: {
          type: { value: 'open_waitlist', confidence: 'high', quote: 'open' },
          availableDate: unknownField,
          applicationDeadline: unknownField,
        },
        contactPhone: unknownField,
        scamOrDuplicateRedFlags: [],
      },
      hardFilter: {
        passed: true,
        rejectRuleCode: null,
        rejectReason: null,
        failures: [],
        verifiedFeatures: {} as never,
        downgradedQuoteFields: [],
        eligibilityCheckSummary: 'Eligible',
        mandatoryVerifyQuestions: [],
      },
      evaluation: {
        shouldPersist: true,
        score: 86,
        tier: 'strong',
        plainEnglishSummary: 'Strong match in Bay Shore.',
        pros: ['Affordable rent'],
        cons: [],
        verifyWithLandlord: [],
      },
      tokenTotals: {
        promptTokens: 400,
        completionTokens: 120,
        estimatedCostUsd: 0.002,
        byStage: {},
      },
    }));

    const { app, hunt, lihpSource, owner } = await setupAppAndHunt(
      new Map<AdapterType, IngestionAdapter>([['lihp', mockAdapter]]),
      mockEval,
    );

    // Reject duplicate adapterType on the same hunt (409 SOURCE_ALREADY_EXISTS).
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${hunt.id}/sources`,
      headers: { cookie: owner.cookie },
      payload: {
        adapterType: 'lihp',
        label: 'Second LIHP',
        config: {},
        enabled: true,
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('SOURCE_ALREADY_EXISTS');

    // Reject unimplemented v1.1 adapterType (400 ADAPTER_NOT_IMPLEMENTED).
    const unimplRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${hunt.id}/sources`,
      headers: { cookie: owner.cookie },
      payload: {
        adapterType: 'nys_housing',
        label: 'NY Housing Search',
        config: {},
        enabled: true,
      },
    });
    expect(unimplRes.statusCode).toBe(400);
    expect(unimplRes.json().error.code).toBe('ADAPTER_NOT_IMPLEMENTED');

    // Allow adding nyc_housing_connect (now registered in default adapter registry).
    const { app: nycApp, hunt: nycHunt, owner: nycOwner } = await setupAppAndHunt();
    const addNycRes = await nycApp.inject({
      method: 'POST',
      url: `/api/hunts/${nycHunt.id}/sources`,
      headers: { cookie: nycOwner.cookie },
      payload: {
        adapterType: 'nyc_housing_connect',
        label: 'NYC Housing Connect',
        config: {},
        enabled: true,
      },
    });
    expect(addNycRes.statusCode).toBe(201);
    const nycSourceId = addNycRes.json().source.id as string;

    // Reject SSRF portalBaseUrl on PATCH config update.
    const ssrfPortalRes = await nycApp.inject({
      method: 'PATCH',
      url: `/api/hunts/${nycHunt.id}/sources/${nycSourceId}`,
      headers: { cookie: nycOwner.cookie },
      payload: {
        config: { portalBaseUrl: 'http://169.254.169.254/latest/meta-data/' },
      },
    });
    expect(ssrfPortalRes.statusCode).toBe(400);

    // Allow adding housing_navigator_ma and SSRF-block invalid baseUrl.
    const addMaRes = await nycApp.inject({
      method: 'POST',
      url: `/api/hunts/${nycHunt.id}/sources`,
      headers: { cookie: nycOwner.cookie },
      payload: {
        adapterType: 'housing_navigator_ma',
        label: 'Housing Navigator MA',
        config: {},
        enabled: true,
      },
    });
    expect(addMaRes.statusCode).toBe(201);
    const maSourceId = addMaRes.json().source.id as string;

    const ssrfMaRes = await nycApp.inject({
      method: 'PATCH',
      url: `/api/hunts/${nycHunt.id}/sources/${maSourceId}`,
      headers: { cookie: nycOwner.cookie },
      payload: {
        config: { baseUrl: 'http://169.254.169.254/latest/meta-data/' },
      },
    });
    expect(ssrfMaRes.statusCode).toBe(400);
    await nycApp.close();

    // Reject SSRF baseUrl on PATCH config update.
    const ssrfRes = await app.inject({
      method: 'PATCH',
      url: `/api/hunts/${hunt.id}/sources/${lihpSource.id}`,
      headers: { cookie: owner.cookie },
      payload: {
        config: { baseUrl: 'http://169.254.169.254/latest/meta-data/' },
      },
    });
    expect(ssrfRes.statusCode).toBe(400);

    // Trigger manual run.
    const runRes = await app.inject({
      method: 'POST',
      url: `/api/hunts/${hunt.id}/runs`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    expect(runRes.statusCode).toBe(201);
    const runBody = runRes.json<TriggerRunResponse>();
    expect(runBody.run.stats.fetched).toBe(1);
    expect(runBody.run.stats.persistedStrong).toBe(1);
    expect(runBody.run.durationMs).toBeGreaterThanOrEqual(0);

    // List sources and confirm lastStatus updated to 'ok'.
    const sourcesRes = await app.inject({
      method: 'GET',
      url: `/api/hunts/${hunt.id}/sources`,
      headers: { cookie: owner.cookie },
    });
    expect(sourcesRes.statusCode).toBe(200);
    const sourcesBody = sourcesRes.json<ListSourcesResponse>();
    expect(sourcesBody.sources.find((s) => s.id === lihpSource.id)?.lastStatus).toBe('ok');

    // Toggle source paused.
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/hunts/${hunt.id}/sources/${lihpSource.id}`,
      headers: { cookie: owner.cookie },
      payload: { enabled: false },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().source.enabled).toBe(false);

    // List runs and verify monthlyBudget summary is present.
    const listRunsRes = await app.inject({
      method: 'GET',
      url: `/api/hunts/${hunt.id}/runs?limit=10`,
      headers: { cookie: owner.cookie },
    });
    expect(listRunsRes.statusCode).toBe(200);
    const listRunsBody = listRunsRes.json<ListRunsResponse>();
    expect(listRunsBody.runs).toHaveLength(1);
    expect(listRunsBody.monthlyBudget.budgetUsd).toBeGreaterThan(0);

    // While advisory lock is held externally, POST /runs returns 409 RUN_ALREADY_IN_PROGRESS.
    await withHuntAdvisoryLock(db, hunt.id, async () => {
      const lockedRes = await app.inject({
        method: 'POST',
        url: `/api/hunts/${hunt.id}/runs`,
        headers: { cookie: owner.cookie },
        payload: {},
      });
      expect(lockedRes.statusCode).toBe(409);
      expect(lockedRes.json().error.code).toBe('RUN_ALREADY_IN_PROGRESS');
    });

    await app.close();
  });
});
