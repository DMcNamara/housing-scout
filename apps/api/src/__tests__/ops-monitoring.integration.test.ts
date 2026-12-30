import { randomBytes } from 'node:crypto';
import {
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntMembers,
  houseHunts,
  inArray,
  ingestionSources,
  listingFeedback,
  listings,
  migrateDatabase,
  pipelineRuns,
  seenListings,
  sessions,
  users,
} from '@housing-scout/db';
import {
  type ExtractedFeatures,
  type ListRunsResponse,
  type ListSeenListingsResponse,
  type OpsSummaryResponse,
  type StructuredCriteria,
  startOfRecentLocalDays,
} from '@housing-scout/shared';
import { makeSignature } from 'better-auth/crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createAuth, parseBootstrapAdminEmails } from '../auth.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const AUTH_SECRET = 'm8-monitoring-integration-secret-32-chars';
const INCOME = 73_219;
const TIMEZONE = 'America/New_York';

const criteria: StructuredCriteria = {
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
    annualGrossIncomeUsd: INCOME,
    vouchers: [],
    includeWaitlistsAndLotteries: true,
  },
};

const unknown = { value: null, confidence: 'unknown' as const, quote: null };
const features: ExtractedFeatures = {
  unitOfferings: [],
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
  eligibility: { isIncomeRestricted: unknown, ageRestrictedMin: unknown, acceptsVouchers: unknown },
  availability: { type: unknown, availableDate: unknown, applicationDeadline: unknown },
  contactPhone: unknown,
  scamOrDuplicateRedFlags: [],
};

const oldStats = {
  fetched: 10,
  skippedSeen: 6,
  extracted: 4,
  rejectedHardFilter: 2,
  judged: 2,
  persistedStrong: 1,
  persistedPossible: 0,
};
const newStats = {
  ...oldStats,
  rejectedJudge: 1,
  persistedWeak: 1,
  rejectionsByCode: { OVER_MAX_RENT: 2, JUDGE_REJECTED: 1 },
  adapterTypes: ['lihp'],
};

describe('Hunt monitoring API (integration)', () => {
  let pool: ReturnType<typeof createPool>;
  let db: Database;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const userIds: string[] = [];
  const huntIds: string[] = [];

  async function seedUser(label: string) {
    const id = `mon-${label}-${randomBytes(4).toString('hex')}`;
    userIds.push(id);
    await db
      .insert(users)
      .values({ id, name: `User ${label}`, email: `${id}@example.com`, emailVerified: true });
    const token = randomBytes(24).toString('base64url');
    await db.insert(sessions).values({
      id: `sess-${id}`,
      userId: id,
      token,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const signature = await makeSignature(token, AUTH_SECRET);
    return {
      id,
      cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
    };
  }

  async function seedHunt() {
    const owner = await seedUser('owner');
    const editor = await seedUser('editor');
    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId: owner.id,
        name: 'Monitoring Hunt',
        structuredCriteria: criteria,
        preferencesDoc: { narrativeSummary: '', rules: [] },
        renderedPrompt: '',
        timezone: TIMEZONE,
        lastDigestSentLocalDate: '2026-12-29',
      })
      .returning();
    if (!hunt) throw new Error('Failed to seed hunt.');
    huntIds.push(hunt.id);
    await db.insert(houseHuntMembers).values([
      { huntId: hunt.id, userId: owner.id, role: 'owner', digestSubscribed: true },
      { huntId: hunt.id, userId: editor.id, role: 'editor', digestSubscribed: false },
    ]);
    const [source] = await db
      .insert(ingestionSources)
      .values({ huntId: hunt.id, adapterType: 'lihp', label: 'LIHP', config: {} })
      .returning();
    if (!source) throw new Error('Failed to seed source.');
    return { owner, editor, huntId: hunt.id, sourceId: source.id };
  }

  async function seedSeen(
    huntId: string,
    sourceId: string,
    externalId: string,
    overrides: Partial<typeof seenListings.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(seenListings)
      .values({
        huntId,
        sourceId,
        externalId,
        contentHash: externalId,
        disposition: 'matched',
        title: externalId,
        extractedFeatures: features,
        ...overrides,
      })
      .returning();
    if (!row) throw new Error('Failed to seed seen listing.');
    return row.id;
  }

  async function seedListing(huntId: string, seenListingId: string, title: string) {
    const [row] = await db
      .insert(listings)
      .values({
        huntId,
        seenListingId,
        sourceType: 'lihp',
        title,
        rawText: 'text',
        extractedFeatures: features,
        judgeScore: 80,
        judgeTier: 'strong',
        judgeSummary: 'Good fit',
        judgePros: [],
        judgeCons: [],
        verifyWithLandlord: [],
      })
      .returning();
    if (!row) throw new Error('Failed to seed listing.');
    return row.id;
  }

  const get = (huntId: string, path: string, cookie: string) =>
    app.inject({ method: 'GET', url: `/api/hunts/${huntId}/${path}`, headers: { cookie } });

  beforeAll(async () => {
    const url = resolveTestDatabaseUrl();
    await ensureTestDatabase(url);
    pool = createPool(url);
    db = createDb(pool);
    await migrateDatabase(db);
    app = await buildApp({
      checkHealth: async () => true,
      db,
      auth: createAuth({
        db,
        baseURL: 'http://localhost:3000',
        secret: AUTH_SECRET,
        bootstrapAdminEmails: parseBootstrapAdminEmails(''),
      }),
    });
  });

  afterAll(async () => {
    await app?.close();
    if (huntIds.length) await db.delete(houseHunts).where(inArray(houseHunts.id, huntIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
    await pool?.end();
  });

  it('is owner-only and hides the hunt from non-members', async () => {
    const { owner, editor, huntId } = await seedHunt();
    const viewer = await seedUser('viewer');
    const outsider = await seedUser('outsider');
    await db.insert(houseHuntMembers).values({ huntId, userId: viewer.id, role: 'viewer' });

    for (const path of ['ops/summary', 'ops/seen-listings']) {
      expect((await get(huntId, path, owner.cookie)).statusCode).toBe(200);
      expect((await get(huntId, path, editor.cookie)).statusCode).toBe(403);
      expect((await get(huntId, path, viewer.cookie)).statusCode).toBe(403);
      expect((await get(huntId, path, outsider.cookie)).statusCode).toBe(404);
      expect((await get(huntId, path, '')).statusCode).toBe(401);
    }
  });

  it('summarizes runs by window, keeping older runs without a breakdown distinct', async () => {
    const { owner, huntId } = await seedHunt();
    const boundary = startOfRecentLocalDays(30, TIMEZONE).getTime();
    const run = (startedAt: number, stats: Record<string, unknown>, extra = {}) => ({
      huntId,
      trigger: 'scheduled' as const,
      startedAt: new Date(startedAt),
      completedAt: new Date(startedAt + 1000),
      stats,
      tokenUsage: {},
      ...extra,
    });
    await db.insert(pipelineRuns).values([
      run(boundary - 1, newStats),
      run(boundary, oldStats),
      run(boundary + 60_000, newStats, {
        trigger: 'manual',
        errors: [{ stage: 'fetch', code: 'FETCH_FAILED', message: 'x' }],
      }),
    ]);

    const recent = (await get(huntId, 'ops/summary', owner.cookie)).json<OpsSummaryResponse>();
    expect(recent.window).toBe('30d');
    expect(recent.runs).toEqual({
      total: 2,
      scheduled: 1,
      manual: 1,
      withErrors: 1,
      lastStartedAt: new Date(boundary + 60_000).toISOString(),
      fetched: 20,
      skippedSeen: 12,
      extracted: 8,
      rejectedHardFilter: 4,
      rejectedJudge: 1,
      saved: 3,
      rejectionsByCode: [
        { code: 'OVER_MAX_RENT', count: 2 },
        { code: 'JUDGE_REJECTED', count: 1 },
      ],
      withoutBreakdown: 1,
    });
    const all = (
      await get(huntId, 'ops/summary?window=all', owner.cookie)
    ).json<OpsSummaryResponse>();
    expect(all.runs.total).toBe(3);
    expect(all.runs.rejectionsByCode[0]).toEqual({ code: 'OVER_MAX_RENT', count: 4 });

    const { runs } = (await get(huntId, 'runs', owner.cookie)).json<ListRunsResponse>();
    expect(runs[0]?.stats).toEqual(newStats);
    expect(runs[1]?.stats).toEqual(oldStats);
  });

  it('summarizes homes, digest and feedback for this hunt only', async () => {
    const { owner, editor, huntId, sourceId } = await seedHunt();
    const other = await seedHunt();
    const formerMember = await seedUser('former');
    const listingId = await seedListing(
      huntId,
      await seedSeen(huntId, sourceId, 'a'),
      'Oak Terrace',
    );
    await seedSeen(huntId, sourceId, 'dup', { rejectReason: 'MERGED_CROSS_SOURCE' });
    const otherListing = await seedListing(
      other.huntId,
      await seedSeen(other.huntId, other.sourceId, 'b'),
      'Elsewhere',
    );
    await db.insert(listingFeedback).values([
      { huntId, listingId, userId: editor.id, rating: 'interested', source: 'email_link' },
      { huntId, listingId, userId: formerMember.id, rating: 'not_a_fit', source: 'web' },
      { huntId, listingId, userId: owner.id, reportFlag: 'bad_data', source: 'web' },
      { huntId: other.huntId, listingId: otherListing, rating: 'maybe', source: 'web' },
    ]);
    await db.delete(users).where(eq(users.id, formerMember.id));

    const body = (await get(huntId, 'ops/summary', owner.cookie)).json<OpsSummaryResponse>();
    expect(body.listings.tracked).toBe(1);
    expect(body.listings.tabCounts.needsReview).toBe(1);
    expect(body.digest).toEqual({ lastSentLocalDate: '2026-12-29', subscriberCount: 1 });
    expect(body.feedback).toMatchObject({
      total: 3,
      bySource: { web: 2, email_link: 1 },
      byRating: { interested: 1, maybe: 0, not_a_fit: 1 },
      byReportFlag: { listing_gone: 0, bad_data: 1, scam_suspected: 0 },
    });
    expect(body.feedback.recent).toHaveLength(3);
    expect(body.feedback.recent.every((item) => item.listingTitle === 'Oak Terrace')).toBe(true);
    expect(body.feedback.recent.find((item) => item.rating === 'not_a_fit')?.userName).toBeNull();
  });

  it('caps recent feedback at 100 while counting everything', async () => {
    const { owner, huntId, sourceId } = await seedHunt();
    const listingId = await seedListing(huntId, await seedSeen(huntId, sourceId, 'a'), 'Oak');
    await db.insert(listingFeedback).values(
      Array.from({ length: 101 }, () => ({
        huntId,
        listingId,
        rating: 'maybe' as const,
        source: 'web' as const,
      })),
    );
    const { feedback } = (
      await get(huntId, 'ops/summary', owner.cookie)
    ).json<OpsSummaryResponse>();
    expect(feedback.total).toBe(101);
    expect(feedback.recent).toHaveLength(100);
  });

  it('filters evaluated listings and tolerates snapshots from another schema', async () => {
    const { owner, huntId, sourceId } = await seedHunt();
    const other = await seedHunt();
    await seedSeen(other.huntId, other.sourceId, 'other-hunt');
    await seedSeen(huntId, sourceId, 'saved', { judgeScore: 80, judgeSummary: 'Good fit' });
    const rejectedLater = await seedSeen(huntId, sourceId, 'rule', {
      disposition: 'rejected_hard_filter',
      rejectReason: 'OVER_MAX_RENT: Too much.',
    });
    const listingId = await seedListing(huntId, rejectedLater, 'rule');
    await seedSeen(huntId, sourceId, 'judge', {
      disposition: 'rejected_judge',
      rejectReason: 'JUDGE_SCORE_42',
      judgeScore: 42,
      extractedFeatures: { legacy: true } as never,
    });
    await seedSeen(huntId, sourceId, 'dup', {
      rejectReason: 'MERGED_CROSS_SOURCE',
      extractedFeatures: null,
    });

    const list = async (query: string) => {
      const res = await get(huntId, `ops/seen-listings${query}`, owner.cookie);
      expect(res.statusCode).toBe(200);
      return res.json<ListSeenListingsResponse>().items;
    };
    const all = await list('');
    expect(all.map((item) => [item.title, item.outcome])).toEqual([
      ['dup', 'merged'],
      ['judge', 'rejected_judge'],
      ['rule', 'rejected_hard_filter'],
      ['saved', 'saved'],
    ]);
    expect(all[1]?.extractedFeatures).toBeNull();
    expect(all[2]).toMatchObject({ listingId, applicationStatus: 'new' });
    expect(all[3]?.extractedFeatures).toEqual(features);

    for (const [outcome, title] of [
      ['saved', 'saved'],
      ['rejected_hard_filter', 'rule'],
      ['rejected_judge', 'judge'],
      ['merged', 'dup'],
    ]) {
      expect((await list(`?outcome=${outcome}`)).map((item) => item.title)).toEqual([title]);
    }
    expect(await list(`?sourceId=${sourceId}`)).toHaveLength(4);
    expect(await list(`?sourceId=${other.sourceId}`)).toEqual([]);
    expect((await get(huntId, 'ops/seen-listings?cursor=nope', owner.cookie)).statusCode).toBe(400);
  });

  it('paginates without gaps or repeats while a run updates last_seen_at', async () => {
    const { owner, huntId, sourceId } = await seedHunt();
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await seedSeen(huntId, sourceId, `s${i}`));

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(
        huntId,
        `ops/seen-listings?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        owner.cookie,
      );
      const page = res.json<ListSeenListingsResponse>();
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      await db
        .update(seenListings)
        .set({ lastSeenAt: new Date() })
        .where(eq(seenListings.id, ids[0] as string));
    } while (cursor);
    expect(seen).toEqual([...ids].reverse());
  });

  it('never returns household income', async () => {
    const { owner, huntId, sourceId } = await seedHunt();
    await seedSeen(huntId, sourceId, 'a');
    for (const path of ['ops/summary', 'ops/seen-listings']) {
      const { body } = await get(huntId, path, owner.cookie);
      expect(body).not.toContain(String(INCOME));
      expect(body).not.toContain('annualGrossIncomeUsd');
    }
  });
});
