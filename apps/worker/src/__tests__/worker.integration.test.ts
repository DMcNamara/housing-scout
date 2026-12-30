import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  and,
  createDb,
  createPool,
  type Database,
  eq,
  houseHunts,
  ingestionSources,
  listings,
  migrateDatabase,
  pipelineRuns,
  seenListings,
  sql,
  users,
  withHuntAdvisoryLock,
} from '@housing-scout/db';
import {
  type AdapterExecutionContext,
  type AdapterRegistry,
  type EvaluateCandidateResult,
  type evaluateCandidate,
  type IngestionAdapter,
  LihpAdapter,
  runHuntIngestion,
} from '@housing-scout/pipeline';
import {
  type AdapterType,
  compileRenderedPrompt,
  type ExtractedFeatures,
  type HouseHuntMemoryDoc,
  type StructuredCriteria,
} from '@housing-scout/shared';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseWorkerArgs, runWorker } from '../runner.js';

vi.mock('@sentry/node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sentry/node')>();
  return {
    ...actual,
    captureException: vi.fn(() => ''),
  };
});

const DEFAULT_TEST_DATABASE_URL = 'postgres://housing:housing@localhost:5432/housing_scout_test';

function resolveTestDatabaseUrl(): string {
  const candidate = process.env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DATABASE_URL;
  const parsed = new URL(candidate);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!dbName || dbName === 'housing_scout' || !/test/i.test(dbName)) {
    throw new Error(`Refusing to run integration tests against database "${dbName}".`);
  }
  return candidate;
}

async function ensureTestDatabase(testUrl: string): Promise<void> {
  const parsed = new URL(testUrl);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(`Unsafe test database identifier: "${dbName}"`);
  }
  const adminUrl = new URL(parsed.toString());
  adminUrl.pathname = '/postgres';
  const adminPool = createPool(adminUrl.toString());
  try {
    const existing = await adminPool.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      dbName,
    ]);
    if (existing.rowCount === 0) {
      try {
        await adminPool.query(`CREATE DATABASE "${dbName}"`);
      } catch (err) {
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        if (code !== '42P04' && code !== '23505') {
          throw err;
        }
      }
    }
  } finally {
    await adminPool.end();
  }
}

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../packages/pipeline/evals/fixtures/lihp-samples',
);

function loadFixture(name: string): string {
  return readFileSync(path.join(fixturesDir, name), 'utf8');
}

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
    applicantAge: 70,
    annualGrossIncomeUsd: 72000,
    vouchers: [],
    includeWaitlistsAndLotteries: true,
  },
};

const samplePreferencesDoc: HouseHuntMemoryDoc = {
  narrativeSummary: '70-year-old renter looking in Suffolk County.',
  rules: [],
};

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

function makeEvalResult(params: {
  rent: number;
  score: number;
  tier: 'strong' | 'possible';
}): EvaluateCandidateResult {
  const extractedFeatures: ExtractedFeatures = {
    unitOfferings: [
      {
        label: 'Studio 80% AMI',
        bedrooms: { value: 0, confidence: 'high', quote: 'Studio' },
        monthlyRent: { value: params.rent, confidence: 'high', quote: `$${params.rent}` },
        rentIsIncomeBased: { value: false, confidence: 'high', quote: `$${params.rent}` },
        amiTiers: { value: [80], confidence: 'high', quote: '80% AMI' },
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
      type: { value: 'open_waitlist', confidence: 'high', quote: 'Ongoing' },
      availableDate: unknownField,
      applicationDeadline: unknownField,
    },
    contactPhone: unknownField,
    scamOrDuplicateRedFlags: [],
  };

  return {
    disposition: 'matched',
    extractedFeatures,
    hardFilter: {
      passed: true,
      rejectRuleCode: null,
      rejectReason: null,
      failures: [],
      verifiedFeatures: extractedFeatures,
      downgradedQuoteFields: [],
      eligibilityCheckSummary: 'Eligible',
      mandatoryVerifyQuestions: [],
    },
    evaluation: {
      shouldPersist: true,
      score: params.score,
      tier: params.tier,
      plainEnglishSummary: `Good option at $${params.rent}/month.`,
      pros: ['Open waitlist'],
      cons: ['Confirm utilities'],
      verifyWithLandlord: ['Ask if heat is included.'],
    },
    tokenTotals: {
      promptTokens: 500,
      completionTokens: 150,
      estimatedCostUsd: 0.0025,
      byStage: {
        stage1: {
          modelId: 'gemini-3.5-flash-lite',
          inputTokens: 300,
          outputTokens: 80,
          estimatedCostUsd: 0.0001,
        },
        stage2: {
          modelId: 'gemini-helium',
          inputTokens: 200,
          outputTokens: 70,
          estimatedCostUsd: 0.0024,
        },
      },
    },
  };
}

function makeWpRestAdapter(
  getDocs: () => Array<{
    id: number;
    slug: string;
    title: string;
    html: string;
  }>,
  seenContexts?: AdapterExecutionContext[],
): IngestionAdapter {
  const inner = new LihpAdapter({
    defaultRequestDelayMs: 0,
    sleep: async () => {},
    fetchText: async (url) => ({
      finalUrl: url,
      status: 200,
      headers: { 'content-type': 'application/json', 'x-wp-totalpages': '1' },
      contentType: 'application/json',
      byteLength: 100,
      bodyText: JSON.stringify(
        getDocs().map((doc) => ({
          id: doc.id,
          slug: doc.slug,
          status: 'publish',
          link: `https://www.lihp.org/project/${doc.slug}/`,
          title: { rendered: doc.title },
          content: { rendered: doc.html },
          class_list: ['project_category-rentals', 'project_tag-active'],
        })),
      ),
    }),
  });

  return {
    adapterType: 'lihp',
    async fetchCandidates(ctx) {
      seenContexts?.push(ctx);
      return inner.fetchCandidates(ctx);
    },
  };
}

describe('parseWorkerArgs', () => {
  it('parses optional --hunt-id and --mode flags', () => {
    expect(parseWorkerArgs([])).toEqual({ mode: 'ingest' });
    expect(
      parseWorkerArgs(['--mode=ingest', '--hunt-id', '01950000-0000-7000-8000-000000000001']),
    ).toEqual({ mode: 'ingest', huntId: '01950000-0000-7000-8000-000000000001' });
    expect(() => parseWorkerArgs(['--hunt-id', 'not-a-uuid'])).toThrow(/Invalid --hunt-id/);
  });
});

describe('worker ingestion, seen_listings dedup & advisory lock (integration)', () => {
  const testDbUrl = resolveTestDatabaseUrl();
  let pool: ReturnType<typeof createPool>;
  let db: Database;
  const createdUserIds: string[] = [];
  const createdHuntIds: string[] = [];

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

  async function seedHunt(name: string) {
    const userId = `worker-user-${crypto.randomUUID()}`;
    createdUserIds.push(userId);
    await db.insert(users).values({
      id: userId,
      name: 'Worker Test Owner',
      email: `${userId}@example.com`,
      emailVerified: true,
    });

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId: userId,
        name,
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePreferencesDoc,
        renderedPrompt: compileRenderedPrompt(samplePreferencesDoc),
      })
      .returning();
    if (!hunt) throw new Error('Failed to seed hunt.');
    createdHuntIds.push(hunt.id);

    const [lihpSource] = await db
      .insert(ingestionSources)
      .values({
        huntId: hunt.id,
        adapterType: 'lihp',
        label: 'LIHP Suffolk',
        config: { mode: 'wp_rest' },
        enabled: true,
      })
      .returning();
    if (!lihpSource) throw new Error('Failed to seed source.');

    return { hunt, lihpSource };
  }

  it('skips unchanged LIHP fixtures (0 LLM calls), preserves applied status on rent drop, and resets notified_at only for material drops', async () => {
    const { hunt, lihpSource } = await seedHunt('M6 Dedup & Status Test');
    let chelseaHtml = loadFixture('chelsea-commons.html');
    let belmontHtml = loadFixture('the-belmont-at-eastview.html');
    const seenContexts: AdapterExecutionContext[] = [];

    const evalMock = vi.fn<typeof evaluateCandidate>(async (input) => {
      const rent = input.rawText.includes('$1,950')
        ? 1950
        : input.title?.includes('Chelsea')
          ? 2160
          : 2138;
      return makeEvalResult({ rent, score: rent === 1950 ? 91 : 78, tier: 'strong' });
    });

    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        makeWpRestAdapter(
          () => [
            { id: 2231, slug: 'chelsea-commons', title: 'Chelsea Commons', html: chelseaHtml },
            {
              id: 1211,
              slug: 'the-belmont-at-eastview',
              title: 'Belmont at Eastview',
              html: belmontHtml,
            },
          ],
          seenContexts,
        ),
      ],
    ]);

    // Run 1: Both fixtures evaluated and persisted.
    const run1 = await runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    expect(run1.completed).toBe(1);
    expect(evalMock).toHaveBeenCalledTimes(2);

    // Privacy check: annualGrossIncomeUsd MUST NEVER reach IngestionAdapter context.
    expect(seenContexts[0]).toBeDefined();
    expect('annualGrossIncomeUsd' in (seenContexts[0]?.criteria.eligibility ?? {})).toBe(false);

    const savedAfterRun1 = await db.select().from(listings).where(eq(listings.huntId, hunt.id));
    expect(savedAfterRun1).toHaveLength(2);
    const chelsea = savedAfterRun1.find((l) => l.title.includes('Chelsea'));
    const belmont = savedAfterRun1.find((l) => l.title.includes('Belmont'));
    if (!chelsea || !belmont) {
      throw new Error('Expected Chelsea and Belmont listings to be saved.');
    }

    // Mark Chelsea as 'applied' and both as already notified.
    const priorNotifiedAt = new Date('2026-12-29T13:00:00.000Z');
    await db
      .update(listings)
      .set({ applicationStatus: 'applied', notifiedAt: priorNotifiedAt })
      .where(eq(listings.id, chelsea.id));
    await db
      .update(listings)
      .set({ notifiedAt: priorNotifiedAt })
      .where(eq(listings.id, belmont.id));

    // Run 2: Unchanged fixtures -> 0 LLM calls.
    evalMock.mockClear();
    const run2 = await runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    expect(run2.completed).toBe(1);
    expect(run2.results[0]?.skippedSeen).toBe(2);
    expect(evalMock).toHaveBeenCalledTimes(0);

    // Run 3: Chelsea rent drops $2,160 -> $1,950 (>= $50 drop) -> re-evaluates only Chelsea, preserves 'applied', resets notifiedAt to null.
    chelseaHtml = chelseaHtml.replace('$2,160', '$1,950');
    evalMock.mockClear();
    const run3 = await runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    expect(run3.completed).toBe(1);
    expect(run3.results[0]?.skippedSeen).toBe(1);
    expect(evalMock).toHaveBeenCalledTimes(1);

    const [chelseaAfterDrop] = await db.select().from(listings).where(eq(listings.id, chelsea.id));
    expect(chelseaAfterDrop?.applicationStatus).toBe('applied');
    expect(chelseaAfterDrop?.notifiedAt).toBeNull();
    expect(chelseaAfterDrop?.judgeScore).toBe(91);

    // Run 4: Non-material wording edit on Belmont (rent unchanged) -> re-evaluates Belmont, keeps notifiedAt set.
    belmontHtml = belmontHtml.replace(
      'Central Islip, New York',
      'Central Islip, NY (newly painted lobby)',
    );
    evalMock.mockClear();
    const run4 = await runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    expect(run4.completed).toBe(1);
    expect(evalMock).toHaveBeenCalledTimes(1);

    const [belmontAfterEdit] = await db.select().from(listings).where(eq(listings.id, belmont.id));
    expect(belmontAfterEdit?.notifiedAt?.toISOString()).toBe(priorNotifiedAt.toISOString());

    // Source health should be updated.
    const [updatedSource] = await db
      .select()
      .from(ingestionSources)
      .where(eq(ingestionSources.id, lihpSource.id));
    expect(updatedSource?.lastStatus).toBe('ok');
    expect(updatedSource?.lastRunAt).not.toBeNull();
  });

  it('merges cross-source duplicate addresses (same unit) into alternate_urls without extra LLM calls, while keeping distinct units separate', async () => {
    const { hunt } = await seedHunt('M6 Cross-Source Dedup');

    await db.insert(ingestionSources).values({
      huntId: hunt.id,
      adapterType: 'nys_housing',
      label: 'Second Feed',
      config: {},
      enabled: true,
    });

    const evalMock = vi.fn<typeof evaluateCandidate>(async () =>
      makeEvalResult({ rent: 1600, score: 84, tier: 'strong' }),
    );

    let callRound = 1;
    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        {
          adapterType: 'lihp',
          async fetchCandidates() {
            if (callRound !== 1) return [];
            return [
              {
                externalId: 'lihp:unit-2a',
                sourceType: 'lihp',
                url: 'https://www.lihp.org/project/sample-2a/',
                title: 'Sample Building Unit 2A',
                rawText: '1BR at 227 4th Avenue Apt 2A, Bay Shore, NY 11706',
                address: '227 4th Avenue',
                unitNumber: 'Apt 2A',
                municipality: 'Bay Shore',
                state: 'NY',
                postalCode: '11706',
                listedRentHint: 1600,
                fetchedAt: '2026-12-30T15:00:00.000Z',
              },
            ];
          },
        },
      ],
      [
        'nys_housing',
        {
          adapterType: 'nys_housing',
          async fetchCandidates() {
            if (callRound !== 2) return [];
            return [
              {
                externalId: 'nys:dup-2a',
                sourceType: 'nys_housing',
                url: 'https://example.org/rentals/sample-2a',
                title: 'Sample Building Apt. 2-A',
                rawText: 'Same unit on second portal',
                address: '227 4th Ave',
                unitNumber: 'Unit 2A',
                postalCode: '11706',
                listedRentHint: 1600,
                fetchedAt: '2026-12-30T15:05:00.000Z',
              },
              {
                externalId: 'nys:distinct-2b',
                sourceType: 'nys_housing',
                url: 'https://example.org/rentals/sample-2b',
                title: 'Sample Building Unit 2B',
                rawText: 'Different apartment in same building',
                address: '227 4th Ave',
                unitNumber: 'Apt 2B',
                postalCode: '11706',
                listedRentHint: 1600,
                fetchedAt: '2026-12-30T15:05:00.000Z',
              },
            ];
          },
        },
      ],
    ]);

    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    expect(evalMock).toHaveBeenCalledTimes(1);

    callRound = 2;
    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    // Only Unit 2B should invoke the LLM; dup 2A merges alternate_urls with 0 LLM calls.
    expect(evalMock).toHaveBeenCalledTimes(2);

    const rows = await db.select().from(listings).where(eq(listings.huntId, hunt.id));
    expect(rows).toHaveLength(2);
    const unit2a = rows.find((r) => r.title.includes('2A'));
    expect(unit2a?.alternateUrls).toEqual(['https://example.org/rentals/sample-2a']);

    const mergedSeen = await db
      .select()
      .from(seenListings)
      .where(and(eq(seenListings.huntId, hunt.id), eq(seenListings.externalId, 'nys:dup-2a')));
    expect(mergedSeen[0]?.rejectReason).toBe('MERGED_CROSS_SOURCE');
  });

  it('skips concurrent overlapping worker invocations cleanly via pg_try_advisory_lock', async () => {
    const { hunt } = await seedHunt('M6 Advisory Lock Test');

    let releaseFirst!: () => void;
    let firstEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      firstEntered = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const evalMock = vi.fn<typeof evaluateCandidate>(async () =>
      makeEvalResult({ rent: 1500, score: 80, tier: 'strong' }),
    );

    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        {
          adapterType: 'lihp',
          async fetchCandidates() {
            firstEntered();
            await gatePromise;
            return [];
          },
        },
      ],
    ]);

    const firstRunPromise = runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    await enteredPromise;

    // Concurrent second run must skip cleanly without waiting or inserting a pipeline_runs row.
    const secondRun = await runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    expect(secondRun.skippedLocked).toBe(1);
    expect(secondRun.completed).toBe(0);

    releaseFirst();
    const firstRun = await firstRunPromise;
    expect(firstRun.completed).toBe(1);

    const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, hunt.id));
    expect(runs).toHaveLength(1);

    // After release, a third run acquires the lock cleanly.
    const thirdRun = await runWorker(db, {
      huntId: hunt.id,
      adapters: new Map([
        [
          'lihp',
          {
            adapterType: 'lihp',
            async fetchCandidates() {
              return [];
            },
          },
        ],
      ]),
      evaluateCandidate: evalMock,
      budgetUsd: 10,
    });
    expect(thirdRun.completed).toBe(1);
  });

  it('halts evaluation gracefully when monthly LLM budget is exceeded', async () => {
    const { hunt } = await seedHunt('M6 Budget Circuit Breaker');
    const evalMock = vi.fn<typeof evaluateCandidate>();

    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        makeWpRestAdapter(() => [
          {
            id: 2231,
            slug: 'chelsea-commons',
            title: 'Chelsea Commons',
            html: loadFixture('chelsea-commons.html'),
          },
        ]),
      ],
    ]);

    const summary = await runWorker(db, {
      huntId: hunt.id,
      adapters,
      evaluateCandidate: evalMock,
      budgetUsd: 0,
    });

    expect(summary.completed).toBe(1);
    expect(summary.results[0]?.errorCount).toBe(1);
    expect(evalMock).toHaveBeenCalledTimes(0);

    const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, hunt.id));
    expect(run?.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'LLM_BUDGET_EXCEEDED' })]),
    );
  });

  it('refreshes matched listing on later rejection (moving untouched new -> unavailable, keeping applied) and resets notified_at when reopened', async () => {
    const { hunt } = await seedHunt('M6 Rejection & Reopen Test');
    let phase: 'open1' | 'closed' | 'open2' = 'open1';

    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        {
          adapterType: 'lihp',
          async fetchCandidates() {
            return [
              {
                externalId: 'lihp:untouched',
                sourceType: 'lihp',
                url: 'https://www.lihp.org/project/untouched/',
                title: 'Untouched Waitlist',
                rawText: `Phase ${phase} untouched`,
                municipality: 'Bay Shore',
                state: 'NY',
                listedRentHint: 1500,
                fetchedAt: '2026-12-30T15:00:00.000Z',
              },
              {
                externalId: 'lihp:applied-one',
                sourceType: 'lihp',
                url: 'https://www.lihp.org/project/applied-one/',
                title: 'Applied Waitlist',
                rawText: `Phase ${phase} applied`,
                municipality: 'Bay Shore',
                state: 'NY',
                listedRentHint: 1500,
                fetchedAt: '2026-12-30T15:00:00.000Z',
              },
            ];
          },
        },
      ],
    ]);

    const evalMock = vi.fn<typeof evaluateCandidate>(async () => {
      if (phase === 'closed') {
        const closedFeatures = makeEvalResult({
          rent: 1500,
          score: 80,
          tier: 'strong',
        }).extractedFeatures;
        closedFeatures.availability.type = { value: 'closed', confidence: 'high', quote: 'closed' };
        return {
          disposition: 'rejected_hard_filter',
          extractedFeatures: closedFeatures,
          hardFilter: {
            passed: false,
            rejectRuleCode: 'CLOSED_OR_PAST_DEADLINE',
            rejectReason: 'Listing application period is closed.',
            failures: [
              {
                ruleCode: 'CLOSED_OR_PAST_DEADLINE',
                reason: 'Listing application period is closed.',
              },
            ],
            verifiedFeatures: closedFeatures,
            downgradedQuoteFields: [],
            eligibilityCheckSummary: 'closed',
            mandatoryVerifyQuestions: [],
          },
          rejectRuleCode: 'CLOSED_OR_PAST_DEADLINE',
          rejectReason: 'Listing application period is closed.',
          tokenTotals: {
            promptTokens: 100,
            completionTokens: 20,
            estimatedCostUsd: 0.0001,
            byStage: {},
          },
        };
      }
      return makeEvalResult({ rent: 1500, score: 82, tier: 'strong' });
    });

    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    const afterOpen1 = await db.select().from(listings).where(eq(listings.huntId, hunt.id));
    const appliedRow = afterOpen1.find((r) => r.title === 'Applied Waitlist');
    const untouchedRow = afterOpen1.find((r) => r.title === 'Untouched Waitlist');
    if (!appliedRow || !untouchedRow) throw new Error('Expected both listings to exist.');

    const priorNotified = new Date('2026-12-29T12:00:00.000Z');
    await db
      .update(listings)
      .set({ applicationStatus: 'applied', notifiedAt: priorNotified })
      .where(eq(listings.id, appliedRow.id));

    // Phase 2: both close -> untouched moves to 'unavailable', applied stays 'applied', both refresh features.
    phase = 'closed';
    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    const [untouchedClosed] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, untouchedRow.id));
    const [appliedClosed] = await db.select().from(listings).where(eq(listings.id, appliedRow.id));
    expect(untouchedClosed?.applicationStatus).toBe('unavailable');
    expect(untouchedClosed?.extractedFeatures.availability.type.value).toBe('closed');
    expect(appliedClosed?.applicationStatus).toBe('applied');
    expect(appliedClosed?.extractedFeatures.availability.type.value).toBe('closed');

    // Phase 3: both reopen at same rent -> notified_at resets to null on appliedRow via prior CLOSED_OR_PAST_DEADLINE seen row.
    phase = 'open2';
    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    const [appliedReopened] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, appliedRow.id));
    expect(appliedReopened?.applicationStatus).toBe('applied');
    expect(appliedReopened?.notifiedAt).toBeNull();
  });

  it('keeps edited MERGED_CROSS_SOURCE duplicates merged without calling LLM or creating a second card', async () => {
    const { hunt } = await seedHunt('M6 Edited Merge Test');
    await db.insert(ingestionSources).values({
      huntId: hunt.id,
      adapterType: 'nys_housing',
      label: 'Second Feed',
      config: {},
      enabled: true,
    });

    let round = 1;
    const evalMock = vi.fn<typeof evaluateCandidate>(async () =>
      makeEvalResult({ rent: 1600, score: 85, tier: 'strong' }),
    );
    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        {
          adapterType: 'lihp',
          async fetchCandidates() {
            if (round !== 1) return [];
            return [
              {
                externalId: 'lihp:merge-me',
                sourceType: 'lihp',
                url: 'https://www.lihp.org/project/merge-me/',
                title: 'Merge Tower Unit 4A',
                rawText: 'Initial copy',
                address: '50 Oak Street',
                unitNumber: 'Apt 4A',
                postalCode: '11706',
                listedRentHint: 1600,
                fetchedAt: '2026-12-30T15:00:00.000Z',
              },
            ];
          },
        },
      ],
      [
        'nys_housing',
        {
          adapterType: 'nys_housing',
          async fetchCandidates() {
            if (round === 1) return [];
            return [
              {
                externalId: 'nys:merge-me-dup',
                sourceType: 'nys_housing',
                url: 'https://example.org/merge-me',
                title: 'Merge Tower Apt 4A',
                rawText: round === 2 ? 'First duplicate text' : 'Edited duplicate text',
                address: '50 Oak St',
                unitNumber: 'Unit 4A',
                postalCode: '11706',
                listedRentHint: 1600,
                fetchedAt: '2026-12-30T15:05:00.000Z',
              },
            ];
          },
        },
      ],
    ]);

    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    expect(evalMock).toHaveBeenCalledTimes(1);

    round = 2;
    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    expect(evalMock).toHaveBeenCalledTimes(1);

    round = 3;
    await runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock, budgetUsd: 10 });
    expect(evalMock).toHaveBeenCalledTimes(1);

    const rows = await db.select().from(listings).where(eq(listings.huntId, hunt.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.alternateUrls).toEqual(['https://example.org/merge-me']);
  });

  it('survives a terminated advisory lock backend without uncaught exceptions and re-acquires cleanly afterward', async () => {
    const { hunt } = await seedHunt('M6 Terminated Lock Test');
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);

    try {
      const outcome = await withHuntAdvisoryLock(db, hunt.id, async () => {
        const killerPool = createPool(testDbUrl);
        try {
          await killerPool.query(
            `SELECT pg_terminate_backend(l.pid)
               FROM pg_locks l
              WHERE l.locktype = 'advisory'
                AND l.pid <> pg_backend_pid()`,
          );
          await new Promise((resolve) => setTimeout(resolve, 100));
        } finally {
          await killerPool.end();
        }
        return 'ok';
      });
      expect(outcome).toEqual({ acquired: true, result: 'ok' });
      expect(uncaught).toHaveLength(0);

      // Subsequent lock acquisition must succeed cleanly on a fresh healthy connection.
      const next = await withHuntAdvisoryLock(db, hunt.id, async () => 'reacquired');
      expect(next).toEqual({ acquired: true, result: 'reacquired' });
    } finally {
      process.removeListener('uncaughtException', onUncaught);
    }
  });

  it('reports failed hunt & captures Sentry exception when all sources fail, and finalizes pipeline_runs on unexpected errors', async () => {
    const { hunt } = await seedHunt('M6 All Sources Failed Test');
    const captureMock = vi.mocked(Sentry.captureException);
    captureMock.mockClear();

    const failingAdapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      [
        'lihp',
        {
          adapterType: 'lihp',
          async fetchCandidates() {
            throw new Error('Upstream LIHP outage');
          },
        },
      ],
    ]);

    const summary = await runWorker(db, {
      huntId: hunt.id,
      adapters: failingAdapters,
      budgetUsd: 10,
    });
    expect(summary.failed).toBe(1);
    expect(summary.completed).toBe(0);
    expect(captureMock).toHaveBeenCalledTimes(1);

    // Also verify runHuntIngestion finalizes completed_at even if a fatal error throws mid-run.
    let selectCalls = 0;
    const realSelect = db.select.bind(db);
    const dbErrorSpy = vi
      .spyOn(db, 'select')
      .mockImplementation((...args: Parameters<typeof db.select>) => {
        selectCalls += 1;
        if (selectCalls === 2) {
          return {
            from: () => ({
              where: async () => {
                throw new Error('Simulated DB crash loading sources');
              },
            }),
          } as never;
        }
        return realSelect(...args);
      });
    await expect(
      runHuntIngestion(db, {
        huntId: hunt.id,
        trigger: 'manual',
        adapters: failingAdapters,
      }),
    ).rejects.toThrow('Simulated DB crash loading sources');
    dbErrorSpy.mockRestore();

    const runs = await db
      .select()
      .from(pipelineRuns)
      .where(and(eq(pipelineRuns.huntId, hunt.id), sql`${pipelineRuns.completedAt} IS NOT NULL`));
    expect(runs).toHaveLength(2);
    expect(runs.some((r) => JSON.stringify(r.errors).includes('UNEXPECTED_ERROR'))).toBe(true);
  });
});
