import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  and,
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntMembers,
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
  type EmailMessage,
  type EmailSender,
  type EvaluateCandidateResult,
  type evaluateCandidate,
  type IngestionAdapter,
  LihpAdapter,
  runHuntIngestion,
  SmtpMailpitEmailSender,
} from '@housing-scout/pipeline';
import {
  type AdapterType,
  compileRenderedPrompt,
  type ExtractedFeatures,
  type HouseHuntMemoryDoc,
  type JudgeTier,
  type StructuredCriteria,
} from '@housing-scout/shared';
import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseWorkerArgs, resolveAppBaseUrl, runDigestWorker, runWorker } from '../runner.js';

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
  it('parses optional --hunt-id and --mode ingest|digest|all flags', () => {
    expect(parseWorkerArgs([])).toEqual({ mode: 'ingest' });
    expect(parseWorkerArgs(['--mode', 'digest'])).toEqual({ mode: 'digest' });
    expect(parseWorkerArgs(['--mode=all'])).toEqual({ mode: 'all' });
    expect(
      parseWorkerArgs(['--mode=ingest', '--hunt-id', '01950000-0000-7000-8000-000000000001']),
    ).toEqual({ mode: 'ingest', huntId: '01950000-0000-7000-8000-000000000001' });
    expect(() => parseWorkerArgs(['--hunt-id', 'not-a-uuid'])).toThrow(/Invalid --hunt-id/);
    expect(() => parseWorkerArgs(['--mode', 'bogus'])).toThrow(/Unsupported --mode/);
  });
});

describe('resolveAppBaseUrl', () => {
  it('requires an https URL in production and falls back to localhost elsewhere', () => {
    expect(resolveAppBaseUrl({ NODE_ENV: 'development' })).toBe('http://localhost:3000');
    expect(() => resolveAppBaseUrl({ NODE_ENV: 'production' })).toThrow(/https:\/\//);
    expect(() =>
      resolveAppBaseUrl({ NODE_ENV: 'production', WEB_APP_URL: 'http://localhost:3000' }),
    ).toThrow(/https:\/\//);
    expect(
      resolveAppBaseUrl({
        NODE_ENV: 'production',
        WEB_APP_URL: '',
        BETTER_AUTH_URL: 'https://housing.example.com',
      }),
    ).toBe('https://housing.example.com');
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
    expect(mergedSeen[0]).toMatchObject({
      rejectReason: 'MERGED_CROSS_SOURCE',
      title: expect.any(String),
      url: expect.stringContaining('https://'),
      extractedFeatures: null,
      judgeScore: null,
      judgeSummary: null,
    });
  });

  it('records a snapshot of every evaluation and per-run rejection reasons (M8)', async () => {
    const { hunt } = await seedHunt('M8 Snapshot Test');
    // Distinctive income that must never appear in monitoring data.
    const income = 73_219;
    await db
      .update(houseHunts)
      .set({
        structuredCriteria: {
          ...sampleCriteria,
          eligibility: { ...sampleCriteria.eligibility, annualGrossIncomeUsd: income },
        },
      })
      .where(eq(houseHunts.id, hunt.id));

    const candidate = (id: string, rawText: string) => ({
      externalId: `lihp:${id}`,
      sourceType: 'lihp' as const,
      url: `https://www.lihp.org/project/${id}/`,
      title: `Home ${id}`,
      rawText,
      municipality: 'Bay Shore',
      state: 'NY' as const,
      fetchedAt: '2026-12-30T15:00:00.000Z',
    });
    let candidates = [
      candidate('saved', 'saved v1'),
      candidate('rule', 'rule v1'),
      candidate('judge', 'judge v1'),
    ];
    const adapters: AdapterRegistry = new Map<AdapterType, IngestionAdapter>([
      ['lihp', { adapterType: 'lihp', fetchCandidates: async () => candidates }],
    ]);
    const matched = makeEvalResult({ rent: 1400, score: 80, tier: 'strong' });
    if (matched.disposition !== 'matched') throw new Error('Expected a matched result.');
    const evalMock = vi.fn<typeof evaluateCandidate>(async (input) => {
      if (input.rawText.startsWith('saved v1')) return matched;
      if (input.rawText.startsWith('judge')) {
        return {
          ...matched,
          disposition: 'rejected_judge',
          evaluation: {
            ...matched.evaluation,
            score: 42,
            tier: 'weak',
            plainEnglishSummary: 'Asks for a deposit before viewing.',
            shouldPersist: false,
          },
        };
      }
      return {
        disposition: 'rejected_hard_filter',
        extractedFeatures: matched.extractedFeatures,
        hardFilter: matched.hardFilter,
        rejectRuleCode: 'OVER_MAX_RENT',
        rejectReason: 'Monthly rent ($3000) exceeds ceiling ($2750).',
        tokenTotals: matched.tokenTotals,
      };
    });
    const run = () => runWorker(db, { huntId: hunt.id, adapters, evaluateCandidate: evalMock });
    const seen = async (id: string) => {
      const [row] = await db
        .select()
        .from(seenListings)
        .where(and(eq(seenListings.huntId, hunt.id), eq(seenListings.externalId, `lihp:${id}`)));
      if (!row) throw new Error(`Missing seen_listings row ${id}`);
      return row;
    };

    await run();
    expect(await seen('saved')).toMatchObject({
      title: 'Home saved',
      url: 'https://www.lihp.org/project/saved/',
      extractedFeatures: matched.extractedFeatures,
      judgeScore: 80,
      judgeSummary: matched.evaluation.plainEnglishSummary,
    });
    expect(await seen('rule')).toMatchObject({
      title: 'Home rule',
      extractedFeatures: matched.extractedFeatures,
      judgeScore: null,
      judgeSummary: null,
    });
    expect(await seen('judge')).toMatchObject({
      extractedFeatures: matched.extractedFeatures,
      judgeScore: 42,
      judgeSummary: 'Asks for a deposit before viewing.',
    });

    const [firstRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, hunt.id));
    expect(firstRun?.stats).toMatchObject({
      rejectedHardFilter: 1,
      rejectedJudge: 1,
      persistedStrong: 1,
      persistedWeak: 0,
      rejectionsByCode: { OVER_MAX_RENT: 1, JUDGE_REJECTED: 1 },
      adapterTypes: ['lihp'],
    });

    // Unchanged listing: fills a missing title and URL without calling the LLM.
    await db
      .update(seenListings)
      .set({ title: null, url: null })
      .where(eq(seenListings.id, (await seen('rule')).id));
    evalMock.mockClear();
    await run();
    expect(evalMock).not.toHaveBeenCalled();
    expect(await seen('rule')).toMatchObject({
      title: 'Home rule',
      url: 'https://www.lihp.org/project/rule/',
    });

    // A saved listing that later fails a rule drops its old judge result but keeps its status.
    await db
      .update(listings)
      .set({ applicationStatus: 'applied' })
      .where(eq(listings.seenListingId, (await seen('saved')).id));
    candidates = [candidate('saved', 'now over budget')];
    await run();
    const rejectedLater = await seen('saved');
    expect(rejectedLater).toMatchObject({
      disposition: 'rejected_hard_filter',
      judgeScore: null,
      judgeSummary: null,
    });
    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.seenListingId, rejectedLater.id));
    expect(listing?.applicationStatus).toBe('applied');

    const recorded = JSON.stringify([
      await db.select().from(seenListings).where(eq(seenListings.huntId, hunt.id)),
      await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, hunt.id)),
    ]);
    expect(recorded).not.toContain(String(income));
    expect(recorded).not.toContain('annualGrossIncomeUsd');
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

  it('saves LLM usage as it goes and finalizes the run when cancelled mid-evaluation', async () => {
    const { hunt } = await seedHunt('Worker Shutdown Test');
    const docs = [1, 2, 3].map((id) => ({
      id: 9100 + id,
      slug: `shutdown-${id}`,
      title: `Shutdown ${id}`,
      html: `<p>Studio ${id} rent $1500</p>`,
    }));
    const shutdown = new AbortController();
    let calls = 0;
    let costSavedBeforeCancel: unknown;
    const evaluate: typeof evaluateCandidate = async (input) => {
      calls += 1;
      if (calls === 1) return makeEvalResult({ rent: 1500, score: 80, tier: 'strong' });
      const [midRun] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, hunt.id));
      costSavedBeforeCancel = midRun?.tokenUsage.estimatedCostUsd;
      shutdown.abort();
      expect(input.abortSignal?.aborted).toBe(true);
      throw new Error('aborted');
    };

    await runWorker(db, {
      huntId: hunt.id,
      adapters: new Map<AdapterType, IngestionAdapter>([['lihp', makeWpRestAdapter(() => docs)]]),
      evaluateCandidate: evaluate,
      budgetUsd: 10,
      signal: shutdown.signal,
      evaluationSignal: shutdown.signal,
    });

    expect(calls).toBe(2);
    expect(costSavedBeforeCancel).toBe(0.0025);
    const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.huntId, hunt.id));
    expect(run?.completedAt).not.toBeNull();
    expect(run?.tokenUsage.estimatedCostUsd).toBe(0.0025);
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

describe('worker daily digest sweep, DST transitions & advisory lock (integration)', () => {
  const testDbUrl = resolveTestDatabaseUrl();
  const digestSecret = 'worker-digest-integration-secret-32-chars-min';
  const appBaseUrl = 'https://housingscout.test';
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

  async function seedDigestHunt(opts?: {
    name?: string;
    digestTimeLocal?: string;
    lastDigestSentLocalDate?: string | null;
  }) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const ownerId = `dg-owner-${suffix}`;
    const editorId = `dg-editor-${suffix}`;
    const viewerId = `dg-viewer-${suffix}`;
    const unsubId = `dg-unsub-${suffix}`;
    createdUserIds.push(ownerId, editorId, viewerId, unsubId);

    await db.insert(users).values([
      { id: ownerId, name: 'Hunt Owner', email: `${ownerId}@example.com`, emailVerified: true },
      {
        id: editorId,
        name: 'Family Editor',
        email: `${editorId}@example.com`,
        emailVerified: true,
      },
      { id: viewerId, name: 'Read Viewer', email: `${viewerId}@example.com`, emailVerified: true },
      { id: unsubId, name: 'Unsubscribed', email: `${unsubId}@example.com`, emailVerified: true },
    ]);

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId,
        name: opts?.name ?? `Digest Hunt ${suffix}`,
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePreferencesDoc,
        renderedPrompt: compileRenderedPrompt(samplePreferencesDoc),
        timezone: 'America/New_York',
        digestTimeLocal: opts?.digestTimeLocal ?? '08:00',
        lastDigestSentLocalDate: opts?.lastDigestSentLocalDate ?? null,
      })
      .returning();
    if (!hunt) throw new Error('Failed to seed digest hunt.');
    createdHuntIds.push(hunt.id);

    await db.insert(houseHuntMembers).values([
      { huntId: hunt.id, userId: ownerId, role: 'owner', digestSubscribed: true },
      { huntId: hunt.id, userId: editorId, role: 'editor', digestSubscribed: true },
      { huntId: hunt.id, userId: viewerId, role: 'viewer', digestSubscribed: true },
      { huntId: hunt.id, userId: unsubId, role: 'editor', digestSubscribed: false },
    ]);

    const [source] = await db
      .insert(ingestionSources)
      .values({
        huntId: hunt.id,
        adapterType: 'lihp',
        label: 'LIHP Suffolk',
        config: {},
        enabled: true,
      })
      .returning();
    if (!source) throw new Error('Failed to seed source.');

    const huntId = hunt.id;
    const sourceId = source.id;

    async function addListing(params: {
      title: string;
      tier: JudgeTier;
      score: number;
      applicationStatus?: 'new' | 'reviewing' | 'applied' | 'passed';
      notifiedAt?: Date | null;
      applicationDeadline?: Date | null;
    }) {
      const extId = `lihp:${crypto.randomUUID()}`;
      const [seen] = await db
        .insert(seenListings)
        .values({
          huntId,
          sourceId,
          externalId: extId,
          contentHash: `hash-${extId}`,
          disposition: 'matched',
        })
        .returning();
      if (!seen) throw new Error('Failed to seed seen listing.');

      const evalResult = makeEvalResult({ rent: 1600, score: params.score, tier: 'strong' });
      const [listing] = await db
        .insert(listings)
        .values({
          huntId,
          seenListingId: seen.id,
          sourceType: 'lihp',
          url: `https://www.lihp.org/project/${encodeURIComponent(params.title.toLowerCase().replace(/\s+/g, '-'))}/`,
          title: params.title,
          municipality: 'Bay Shore',
          state: 'NY',
          rawText: 'Senior accessible listing.',
          extractedFeatures: evalResult.extractedFeatures,
          judgeScore: params.score,
          judgeTier: params.tier,
          judgeSummary: `${params.title} summary.`,
          judgePros: ['Elevator'],
          judgeCons: ['Confirm parking'],
          verifyWithLandlord: ['Ask about heat'],
          applicationStatus: params.applicationStatus ?? 'new',
          notifiedAt: params.notifiedAt ?? null,
          applicationDeadline: params.applicationDeadline ?? null,
        })
        .returning();
      if (!listing) throw new Error('Failed to seed listing.');
      return listing;
    }

    return { hunt, ownerId, editorId, viewerId, unsubId, addListing };
  }

  it('waits until morning on late-night sweeps, selects max 5 with possible backfill, respects DST spring-forward, and avoids duplicate daily sends', async () => {
    const { hunt, ownerId, editorId, viewerId, unsubId, addListing } = await seedDigestHunt({
      name: 'M7 DST & Backfill Hunt',
      digestTimeLocal: '08:00',
    });

    // 3 strong + 4 possible + 1 weak + 1 passed + 1 applied + 1 already-notified
    const s1 = await addListing({ title: 'Strong One', tier: 'strong', score: 94 });
    const s2 = await addListing({ title: 'Strong Two', tier: 'strong', score: 88 });
    const s3 = await addListing({
      title: 'Strong Three',
      tier: 'strong',
      score: 80,
      applicationStatus: 'reviewing',
    });
    const p1 = await addListing({ title: 'Possible One', tier: 'possible', score: 72 });
    const p2 = await addListing({ title: 'Possible Two', tier: 'possible', score: 66 });
    const p3 = await addListing({ title: 'Possible Overflow One', tier: 'possible', score: 60 });
    const p4 = await addListing({ title: 'Possible Overflow Two', tier: 'possible', score: 54 });
    await addListing({ title: 'Weak Excluded', tier: 'weak', score: 42 });
    await addListing({
      title: 'Passed Excluded',
      tier: 'strong',
      score: 99,
      applicationStatus: 'passed',
    });
    await addListing({
      title: 'Applied Excluded',
      tier: 'strong',
      score: 98,
      applicationStatus: 'applied',
    });
    await addListing({
      title: 'Already Notified Excluded',
      tier: 'strong',
      score: 97,
      notifiedAt: new Date('2027-03-12T13:05:00.000Z'),
    });

    const sentMessages: EmailMessage[] = [];
    const emailSender: EmailSender = {
      async send(msg) {
        sentMessages.push(msg);
        return { messageId: `mock-${sentMessages.length}` };
      },
    };

    // 1. Late-night sweep (2027-03-12 23:00 EST = 2027-03-13T04:00:00Z) -> must wait until morning
    const lateNight = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-03-13T04:00:00.000Z'),
    });
    expect(lateNight.skippedOutsideWindow).toBe(1);
    expect(sentMessages).toHaveLength(0);

    // 2. Morning sweep (2027-03-13 08:05 EST = 2027-03-13T13:05:00Z)
    const morning = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-03-13T13:05:00.000Z'),
    });
    expect(morning.sent).toBe(1);
    // owner + editor + viewer (NOT unsubscribed member)
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages.some((m) => String(m.to).includes(unsubId))).toBe(false);

    const editorMsg = sentMessages.find((m) => String(m.to).includes(editorId));
    const viewerMsg = sentMessages.find((m) => String(m.to).includes(viewerId));
    const ownerMsg = sentMessages.find((m) => String(m.to).includes(ownerId));
    expect(editorMsg).toBeDefined();
    expect(viewerMsg).toBeDefined();
    expect(ownerMsg).toBeDefined();

    // RFC 8058 headers
    expect(editorMsg?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(editorMsg?.headers?.['List-Unsubscribe']).toMatch(
      /^<https:\/\/housingscout\.test\/api\/email-actions\/unsubscribe\?token=/,
    );

    // Editor gets vote buttons; Viewer does NOT
    expect(editorMsg?.html).toContain('/api/email-actions/vote?token=');
    expect(viewerMsg?.html).not.toContain('/api/email-actions/vote?token=');

    // Selected 3 strong + 2 possible; overflow 2 remain waiting; excluded items absent
    for (const title of [
      'Strong One',
      'Strong Two',
      'Strong Three',
      'Possible One',
      'Possible Two',
    ]) {
      expect(editorMsg?.html).toContain(title);
    }
    expect(editorMsg?.html).toContain('Plus 2 more matches waiting in your feed.');
    for (const excluded of [
      'Possible Overflow One',
      'Weak Excluded',
      'Passed Excluded',
      'Applied Excluded',
      'Already Notified Excluded',
    ]) {
      expect(editorMsg?.html).not.toContain(excluded);
    }

    // DB state: ONLY the 5 sent listings marked notified_at; overflow stays NULL
    const afterMorningRows = await db.select().from(listings).where(eq(listings.huntId, hunt.id));
    for (const id of [s1.id, s2.id, s3.id, p1.id, p2.id]) {
      expect(afterMorningRows.find((r) => r.id === id)?.notifiedAt).not.toBeNull();
    }
    for (const id of [p3.id, p4.id]) {
      expect(afterMorningRows.find((r) => r.id === id)?.notifiedAt).toBeNull();
    }

    const [huntAfterMorning] = await db.select().from(houseHunts).where(eq(houseHunts.id, hunt.id));
    expect(huntAfterMorning?.lastDigestSentLocalDate).toBe('2027-03-13');

    // 3. Same-day repeat sweep (09:05 EST) -> skippedAlreadySent
    sentMessages.length = 0;
    const sameDayRepeat = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-03-13T14:05:00.000Z'),
    });
    expect(sameDayRepeat.skippedAlreadySent).toBe(1);
    expect(sentMessages).toHaveLength(0);

    // 4. EST -> EDT Spring Forward day (2027-03-14):
    // 11:30Z = 07:30 EDT (too early)
    const dstEarly = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-03-14T11:30:00.000Z'),
    });
    expect(dstEarly.skippedOutsideWindow).toBe(1);
    expect(sentMessages).toHaveLength(0);

    // 12:05Z = 08:05 EDT -> sends overflow (p3, p4) once
    const dstOnTime = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-03-14T12:05:00.000Z'),
    });
    expect(dstOnTime.sent).toBe(1);
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[0]?.html).toContain('Possible Overflow One');
    expect(sentMessages[0]?.html).toContain('Possible Overflow Two');

    const [huntAfterDst] = await db.select().from(houseHunts).where(eq(houseHunts.id, hunt.id));
    expect(huntAfterDst?.lastDigestSentLocalDate).toBe('2027-03-14');

    // 13:05Z = 09:05 EDT (old 08:05 EST) -> must NOT duplicate-send
    sentMessages.length = 0;
    const dstDuplicateCheck = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-03-14T13:05:00.000Z'),
    });
    expect(dstDuplicateCheck.skippedAlreadySent).toBe(1);
    expect(sentMessages).toHaveLength(0);
  });

  it('handles partial recipient failure cleanly and leaves state untouched when all recipients fail', async () => {
    const { hunt, editorId, addListing } = await seedDigestHunt({
      name: 'M7 Failure Handling Hunt',
      digestTimeLocal: '08:00',
    });
    const listing = await addListing({ title: 'Resilience Test Home', tier: 'strong', score: 85 });

    // All fail -> status 'failed', notifiedAt remains null, lastDigestSentLocalDate remains null
    const allFail = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender: {
        async send() {
          throw new Error('550 5.1.1 <member@example.com> user unknown');
        },
      },
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-01-15T13:05:00.000Z'),
    });
    expect(allFail.failed).toBe(1);
    expect(allFail.sent).toBe(0);
    expect(JSON.stringify(allFail)).toContain('550 5.1.1 <[email]> user unknown');
    expect(JSON.stringify(allFail)).not.toContain('member@example.com');
    const captured = vi.mocked(Sentry.captureException).mock.lastCall?.[0] as Error;
    expect(`${captured.message} ${captured.stack}`).not.toContain('member@example.com');

    const [listingAfterAllFail] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listing.id));
    expect(listingAfterAllFail?.notifiedAt).toBeNull();
    const [huntAfterAllFail] = await db.select().from(houseHunts).where(eq(houseHunts.id, hunt.id));
    expect(huntAfterAllFail?.lastDigestSentLocalDate).toBeNull();

    // Partial failure (editor fails, owner & viewer succeed) -> still marks sent and updates date
    const sentTo: string[] = [];
    const partial = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender: {
        async send(msg) {
          const to = String(msg.to);
          if (to.includes(editorId)) {
            throw new Error('Single recipient bounced');
          }
          sentTo.push(to);
          return { messageId: `ok-${sentTo.length}` };
        },
      },
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-01-15T13:05:00.000Z'),
    });
    expect(partial.sent).toBe(1);
    expect(sentTo).toHaveLength(2);
    expect(partial.results[0]).toMatchObject({
      status: 'sent',
      recipientsSent: 2,
      recipientsFailed: 1,
    });

    const [listingAfterPartial] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listing.id));
    expect(listingAfterPartial?.notifiedAt).not.toBeNull();
  });

  it('omits listings past their deadline and reuses idempotency keys when a sweep is retried', async () => {
    const { hunt, addListing } = await seedDigestHunt({ name: 'M7 Deadline & Retry Hunt' });
    await addListing({ title: 'Still Open Home', tier: 'strong', score: 80 });
    const closed = await addListing({
      title: 'Closed Yesterday Home',
      tier: 'strong',
      score: 95,
      applicationDeadline: new Date('2027-01-15T04:59:59.000Z'),
    });

    const sent: EmailMessage[] = [];
    const sweep = (iso: string) =>
      runDigestWorker(db, {
        huntId: hunt.id,
        emailSender: {
          async send(msg) {
            sent.push(msg);
            return {};
          },
        },
        appBaseUrl,
        emailActionSecret: digestSecret,
        now: () => new Date(iso),
      });

    // The first sweep sends, then its state update fails.
    const txSpy = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('DB timeout'));
    expect((await sweep('2027-01-15T13:05:00.000Z')).failed).toBe(1);
    txSpy.mockRestore();
    const firstKeys = sent.map((m) => m.idempotencyKey);
    expect(new Set(firstKeys).size).toBe(3);
    expect(sent[0]?.html).toContain('Still Open Home');
    expect(sent[0]?.html).not.toContain('Closed Yesterday Home');
    expect(sent[0]?.html).not.toContain('waiting in your feed');

    // The retry an hour later uses the same per-recipient keys, so the provider drops repeats.
    sent.length = 0;
    expect((await sweep('2027-01-15T14:05:00.000Z')).sent).toBe(1);
    expect(sent.map((m) => m.idempotencyKey).sort()).toEqual([...firstKeys].sort());

    const [closedAfter] = await db.select().from(listings).where(eq(listings.id, closed.id));
    expect(closedAfter?.notifiedAt).toBeNull();
  });

  it('skips concurrent digest sweep when hunt advisory lock is already held', async () => {
    const { hunt, addListing } = await seedDigestHunt({
      name: 'M7 Locked Digest Hunt',
      digestTimeLocal: '08:00',
    });
    await addListing({ title: 'Locked Home', tier: 'strong', score: 85 });

    let sendCalls = 0;
    const outcome = await withHuntAdvisoryLock(db, hunt.id, async () => {
      return runDigestWorker(db, {
        huntId: hunt.id,
        emailSender: {
          async send() {
            sendCalls += 1;
            return { messageId: 'should-not-send' };
          },
        },
        appBaseUrl,
        emailActionSecret: digestSecret,
        now: () => new Date('2027-01-15T13:05:00.000Z'),
      });
    });

    expect(outcome.acquired).toBe(true);
    if (outcome.acquired) {
      expect(outcome.result.skippedLocked).toBe(1);
      expect(outcome.result.sent).toBe(0);
    }
    expect(sendCalls).toBe(0);
  });

  it('delivers rendered React Email digest with RFC 8058 header to Mailpit', async () => {
    const mailpitApiUrl = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
    const smtpHost = process.env.SMTP_HOST ?? 'localhost';
    const smtpPort = Number(process.env.SMTP_PORT ?? 1025);

    const probe = await fetch(`${mailpitApiUrl}/api/v1/messages`).catch(() => null);
    if (!probe?.ok) {
      // Skip only when local Mailpit isn't running outside CI.
      return;
    }

    const { hunt, ownerId, addListing } = await seedDigestHunt({
      name: 'M7 Mailpit Smoke Hunt',
      digestTimeLocal: '08:00',
    });
    await addListing({ title: 'Mailpit Verified Apartment', tier: 'strong', score: 90 });

    const sender = new SmtpMailpitEmailSender({ host: smtpHost, port: smtpPort });
    const summary = await runDigestWorker(db, {
      huntId: hunt.id,
      emailSender: sender,
      appBaseUrl,
      emailActionSecret: digestSecret,
      now: () => new Date('2027-01-15T13:05:00.000Z'),
    });
    expect(summary.sent).toBe(1);

    const listRes = await fetch(
      `${mailpitApiUrl}/api/v1/search?query=${encodeURIComponent(`${ownerId}@example.com`)}`,
    );
    expect(listRes.ok).toBe(true);
    const listJson = (await listRes.json()) as {
      messages?: Array<{ ID: string; Subject: string }>;
    };
    const matched = listJson.messages?.[0];
    expect(matched?.Subject).toContain('M7 Mailpit Smoke Hunt');

    if (matched) {
      const [msgRes, headersRes] = await Promise.all([
        fetch(`${mailpitApiUrl}/api/v1/message/${matched.ID}`),
        fetch(`${mailpitApiUrl}/api/v1/message/${matched.ID}/headers`),
      ]);
      expect(msgRes.ok).toBe(true);
      expect(headersRes.ok).toBe(true);
      const msgJson = (await msgRes.json()) as { HTML?: string };
      const headersJson = (await headersRes.json()) as Record<string, string[]>;
      expect(msgJson.HTML).toContain('Mailpit Verified Apartment');
      expect(headersJson['List-Unsubscribe-Post']?.[0]).toBe('List-Unsubscribe=One-Click');
      expect(headersJson['List-Unsubscribe']?.[0]).toMatch(
        /^<https:\/\/housingscout\.test\/api\/email-actions\/unsubscribe\?token=/,
      );
    }
  });
});
