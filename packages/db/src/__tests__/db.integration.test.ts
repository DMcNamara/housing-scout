import { randomUUID } from 'node:crypto';
import type { ExtractedFeatures } from '@housing-scout/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accounts,
  createDb,
  createPool,
  type Database,
  houseHuntAllowedEmails,
  houseHuntMembers,
  houseHunts,
  hudIncomeLimits,
  ingestionSources,
  listingFeedback,
  listings,
  lookupHudIncomeLimit,
  migrateDatabase,
  pipelineRuns,
  seedHudFy2026,
  seenListings,
  sessions,
  users,
} from '../index.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const sampleCriteria = {
  jurisdictions: [{ state: 'NY' as const, countyOrBorough: 'Nassau' }],
  maxMonthlyRent: 1600,
  minBedrooms: 1,
  pets: { required: false },
  accessibility: {
    stepFreeEntranceRequired: true,
    elevatorOrGroundFloorRequired: true,
    adaBathroomRequired: false,
  },
  amenities: {
    laundry: 'in_building' as const,
    parkingRequired: false,
    centralAcPreferred: true,
    nearTransitPreferred: true,
  },
  eligibility: {
    householdSize: 1,
    ageTier: '65_plus' as const,
    vouchers: ['section_8' as const],
    includeWaitlistsAndLotteries: true,
  },
};

const sampleMemoryDoc = {
  narrativeSummary: 'Quiet ground-floor apartment near LIRR.',
  rules: [],
};

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };
const sampleExtractedFeatures: ExtractedFeatures = {
  unitOfferings: [],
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
    type: unknownField,
    availableDate: unknownField,
    applicationDeadline: unknownField,
  },
  contactPhone: unknownField,
  scamOrDuplicateRedFlags: [],
};

function assertPresent<T>(value: T | null | undefined, label: string): T {
  expect(value, `Expected ${label} to be present`).toBeDefined();
  expect(value, `Expected ${label} not to be null`).not.toBeNull();
  return value as T;
}

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof record.code === 'string') return record.code;
  if (record.cause && typeof record.cause.code === 'string') return record.cause.code;
  return undefined;
}

function uniqueTag(): string {
  return `${Date.now()}-${randomUUID().slice(0, 8)}`;
}

describe('PostgreSQL 18 schema, constraints, indexes, FK policy & HUD seed', () => {
  const testDatabaseUrl = resolveTestDatabaseUrl();
  const pool = createPool(testDatabaseUrl);
  const db: Database = createDb(pool);

  const createdUserIds: string[] = [];
  const createdHuntIds: string[] = [];

  async function createUser(prefix: string) {
    const tag = uniqueTag();
    const id = `test-${prefix}-${tag}`;
    const [row] = await db
      .insert(users)
      .values({ id, name: `Test ${prefix}`, email: `${prefix}-${tag}@example.com` })
      .returning();
    const user = assertPresent(row, `user ${prefix}`);
    createdUserIds.push(user.id);
    return user;
  }

  async function createHunt(
    ownerId: string,
    overrides: Partial<typeof houseHunts.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(houseHunts)
      .values({
        ownerId,
        name: `Test Hunt ${uniqueTag()}`,
        structuredCriteria: sampleCriteria,
        preferencesDoc: sampleMemoryDoc,
        renderedPrompt: '## Renter Summary\nQuiet ground-floor apartment near LIRR.',
        ...overrides,
      })
      .returning();
    const hunt = assertPresent(row, 'house_hunt');
    createdHuntIds.push(hunt.id);
    return hunt;
  }

  async function createSource(
    huntId: string,
    overrides: Partial<typeof ingestionSources.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(ingestionSources)
      .values({
        huntId,
        adapterType: 'lihp',
        label: 'LIHP Nassau/Suffolk',
        ...overrides,
      })
      .returning();
    return assertPresent(row, 'ingestion_source');
  }

  async function createSeenListing(
    huntId: string,
    sourceId: string,
    overrides: Partial<typeof seenListings.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(seenListings)
      .values({
        huntId,
        sourceId,
        externalId: `ext-${uniqueTag()}`,
        contentHash: `hash-${uniqueTag()}`,
        disposition: 'matched',
        ...overrides,
      })
      .returning();
    return assertPresent(row, 'seen_listing');
  }

  async function createListing(
    huntId: string,
    seenListingId: string,
    overrides: Partial<typeof listings.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(listings)
      .values({
        huntId,
        seenListingId,
        sourceType: 'lihp',
        title: 'Senior Elevator 1BR',
        postalCode: '11501',
        rawText: 'Ground floor accessible 1BR in Mineola.',
        extractedFeatures: sampleExtractedFeatures,
        judgeScore: 88,
        judgeTier: 'strong',
        judgeSummary: 'Quiet elevator building near LIRR.',
        judgePros: ['Elevator'],
        judgeCons: [],
        verifyWithLandlord: ['Confirm utility costs'],
        ...overrides,
      })
      .returning();
    return assertPresent(row, 'listing');
  }

  beforeAll(async () => {
    await ensureTestDatabase(testDatabaseUrl);
    await migrateDatabase(db);
    await seedHudFy2026(db);
  });

  afterAll(async () => {
    if (createdHuntIds.length > 0) {
      await db.delete(houseHunts).where(inArray(houseHunts.id, createdHuntIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await pool.end();
  });

  describe('HUD FY 2026 seed & lookup', () => {
    it('seeds 88 FY 2026 HUD rows idempotently', async () => {
      const firstCount = await seedHudFy2026(db);
      const secondCount = await seedHudFy2026(db);
      expect(firstCount).toBe(88);
      expect(secondCount).toBe(88);

      const [countRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(hudIncomeLimits)
        .where(eq(hudIncomeLimits.fiscalYear, 2026));
      expect(assertPresent(countRow, 'HUD FY 2026 count row').total).toBe(88);

      const nassau1 = await lookupHudIncomeLimit(db, {
        state: 'NY',
        jurisdiction: 'Nassau County',
        program: 'section_8',
        householdSize: 1,
      });
      expect(nassau1?.medianFamilyIncomeUsd).toBe(164_300);
      expect(nassau1?.limitsByAmiPercent['30']).toBe(34_550);
      expect(nassau1?.limitsByAmiPercent['50']).toBe(57_550);
      expect(nassau1?.limitsByAmiPercent['80']).toBe(89_700);

      const nassauMtsp1 = await lookupHudIncomeLimit(db, {
        state: 'NY',
        jurisdiction: 'Nassau County',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(nassauMtsp1?.limitsByAmiPercent['30']).toBe(34_530);
      expect(nassauMtsp1?.limitsByAmiPercent['50']).toBe(57_550);
      expect(nassauMtsp1?.limitsByAmiPercent['60']).toBe(69_060);
      expect(nassauMtsp1?.limitsByAmiPercent['80']).toBe(92_080);

      const queens1 = await lookupHudIncomeLimit(db, {
        state: 'NY',
        jurisdiction: 'Queens',
        program: 'section_8',
        householdSize: 1,
      });
      expect(queens1?.medianFamilyIncomeUsd).toBe(104_300);
      expect(queens1?.limitsByAmiPercent['30']).toBe(35_650);
      expect(queens1?.limitsByAmiPercent['50']).toBe(59_400);

      const queensMtsp1 = await lookupHudIncomeLimit(db, {
        state: 'NY',
        jurisdiction: 'Queens',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(queensMtsp1?.limitsByAmiPercent['60']).toBe(71_280);

      const boston1 = await lookupHudIncomeLimit(db, {
        state: 'MA',
        jurisdiction: 'Boston',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(boston1?.medianFamilyIncomeUsd).toBe(164_600);
      expect(boston1?.limitsByAmiPercent['40']).toBe(48_000);
      expect(boston1?.limitsByAmiPercent['60']).toBe(72_000);
      expect(boston1?.limitsByAmiPercent['70']).toBe(84_000);
      expect(boston1?.limitsByAmiPercent['100']).toBe(120_000);
      expect(boston1?.limitsByAmiPercent['120']).toBe(144_000);
      expect(boston1?.limitsByAmiPercent['130']).toBe(156_000);

      const boston2 = await lookupHudIncomeLimit(db, {
        state: 'MA',
        jurisdiction: 'Boston',
        program: 'mtsp_lihtc',
        householdSize: 2,
      });
      expect(boston2?.limitsByAmiPercent['60']).toBe(82_320);

      const brockton1 = await lookupHudIncomeLimit(db, {
        state: 'MA',
        jurisdiction: 'Brockton',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(brockton1?.hudAreaEntityId).toBe('METRO14460MM1200');
      expect(brockton1?.limitsByAmiPercent['50']).toBe(47_150);

      const lowell1 = await lookupHudIncomeLimit(db, {
        state: 'MA',
        jurisdiction: 'Lowell',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(lowell1?.hudAreaEntityId).toBe('METRO14460MM4560');
      expect(lowell1?.limitsByAmiPercent['50']).toBe(50_050);

      const lawrence1 = await lookupHudIncomeLimit(db, {
        state: 'MA',
        jurisdiction: 'Lawrence',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(lawrence1?.hudAreaEntityId).toBe('METRO14460MM4160');
      expect(lawrence1?.limitsByAmiPercent['50']).toBe(48_100);

      const westchester1 = await lookupHudIncomeLimit(db, {
        state: 'NY',
        jurisdiction: 'Westchester County',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(westchester1?.hudAreaEntityId).toBe('METRO48325M48325');
      expect(westchester1?.limitsByAmiPercent['60']).toBe(71_280);

      const rockland1 = await lookupHudIncomeLimit(db, {
        state: 'NY',
        jurisdiction: 'Rockland County',
        program: 'mtsp_lihtc',
        householdSize: 1,
      });
      expect(rockland1?.hudAreaEntityId).toBe('METRO40525M40525');
      expect(rockland1?.limitsByAmiPercent['60']).toBe(71_280);
    });

    it.each([
      { state: 'NY', jurisdiction: 'nassau', expectedArea: 'METRO35620MM5380' },
      { state: 'NY', jurisdiction: 'Nassau County', expectedArea: 'METRO35620MM5380' },
      { state: 'NY', jurisdiction: 'suffolk', expectedArea: 'METRO35620MM5380' },
      { state: 'NY', jurisdiction: 'Suffolk County', expectedArea: 'METRO35620MM5380' },
      { state: 'NY', jurisdiction: 'long island', expectedArea: 'METRO35620MM5380' },
      { state: 'NY', jurisdiction: 'queens', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'brooklyn', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'kings', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'manhattan', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'new york', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'bronx', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'staten island', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'richmond', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'putnam', expectedArea: 'METRO35620MM5600' },
      { state: 'NY', jurisdiction: 'nyc', expectedArea: 'METRO35620MM5600' },
      { state: 'MA', jurisdiction: 'suffolk', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'Suffolk County', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'middlesex', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'norfolk', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'essex', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'plymouth', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'boston', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'cambridge', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'quincy', expectedArea: 'METRO14460MM1120' },
      { state: 'MA', jurisdiction: 'greater boston', expectedArea: 'METRO14460MM1120' },
    ])(
      'resolves HUD alias "$jurisdiction" ($state) to $expectedArea',
      async ({ state, jurisdiction, expectedArea }) => {
        const row = assertPresent(
          await lookupHudIncomeLimit(db, {
            state,
            jurisdiction,
            program: 'section_8',
            householdSize: 1,
          }),
          `HUD lookup for ${jurisdiction}, ${state}`,
        );
        expect(row.hudAreaEntityId).toBe(expectedArea);
        expect(row.state).toBe(state);
      },
    );

    it('returns null for unknown jurisdiction or mismatched state', async () => {
      expect(
        await lookupHudIncomeLimit(db, {
          state: 'MA',
          jurisdiction: 'Brooklyn',
          program: 'section_8',
          householdSize: 1,
        }),
      ).toBeNull();
      expect(
        await lookupHudIncomeLimit(db, {
          state: 'NY',
          jurisdiction: 'Nonexistent County',
          program: 'section_8',
          householdSize: 1,
        }),
      ).toBeNull();
    });

    it('distinguishes rows by state (Suffolk NY vs Suffolk MA), program, and household size', async () => {
      const suffolkNy = assertPresent(
        await lookupHudIncomeLimit(db, {
          state: 'NY',
          jurisdiction: 'Suffolk',
          program: 'section_8',
          householdSize: 1,
        }),
        'Suffolk NY',
      );
      const suffolkMa = assertPresent(
        await lookupHudIncomeLimit(db, {
          state: 'MA',
          jurisdiction: 'Suffolk',
          program: 'section_8',
          householdSize: 1,
        }),
        'Suffolk MA',
      );
      expect(suffolkNy.id).not.toBe(suffolkMa.id);
      expect(suffolkNy.hudAreaEntityId).toBe('METRO35620MM5380');
      expect(suffolkMa.hudAreaEntityId).toBe('METRO14460MM1120');

      const section8 = assertPresent(
        await lookupHudIncomeLimit(db, {
          state: 'NY',
          jurisdiction: 'Nassau',
          program: 'section_8',
          householdSize: 1,
        }),
        'Nassau section_8',
      );
      const mtsp = assertPresent(
        await lookupHudIncomeLimit(db, {
          state: 'NY',
          jurisdiction: 'Nassau',
          program: 'mtsp_lihtc',
          householdSize: 1,
        }),
        'Nassau mtsp_lihtc',
      );
      expect(section8.id).not.toBe(mtsp.id);
      expect(section8.program).toBe('section_8');
      expect(mtsp.program).toBe('mtsp_lihtc');
      expect(
        Object.keys(section8.limitsByAmiPercent).sort((a, b) => Number(a) - Number(b)),
      ).toEqual(['30', '50', '80']);
      expect(Object.keys(mtsp.limitsByAmiPercent).sort((a, b) => Number(a) - Number(b))).toEqual([
        '30',
        '40',
        '50',
        '60',
        '70',
        '80',
        '100',
        '120',
        '130',
      ]);

      const sizeIds = new Set<string>();
      for (let size = 1; size <= 8; size += 1) {
        const row = assertPresent(
          await lookupHudIncomeLimit(db, {
            state: 'NY',
            jurisdiction: 'Nassau',
            program: 'section_8',
            householdSize: size,
          }),
          `Nassau size ${size}`,
        );
        expect(row.householdSize).toBe(size);
        sizeIds.add(row.id);
      }
      expect(sizeIds.size).toBe(8);
    });

    it('restores corrupted HUD row values on re-seed (onConflictDoUpdate)', async () => {
      const [original] = await db
        .select()
        .from(hudIncomeLimits)
        .where(
          and(
            eq(hudIncomeLimits.hudAreaEntityId, 'METRO35620MM5380'),
            eq(hudIncomeLimits.fiscalYear, 2026),
            eq(hudIncomeLimits.program, 'section_8'),
            eq(hudIncomeLimits.householdSize, 1),
          ),
        );
      const snapshot = assertPresent(original, 'original HUD row');

      await db
        .update(hudIncomeLimits)
        .set({
          areaName: 'CORRUPTED AREA',
          medianFamilyIncomeUsd: 1,
          countiesOrMunicipalities: ['corrupted'],
          limitsByAmiPercent: { '30': 1 },
        })
        .where(eq(hudIncomeLimits.id, snapshot.id));

      const [mutated] = await db
        .select()
        .from(hudIncomeLimits)
        .where(eq(hudIncomeLimits.id, snapshot.id));
      expect(mutated?.areaName).toBe('CORRUPTED AREA');
      expect(mutated?.medianFamilyIncomeUsd).toBe(1);

      await seedHudFy2026(db);

      const [restored] = await db
        .select()
        .from(hudIncomeLimits)
        .where(eq(hudIncomeLimits.id, snapshot.id));
      expect(restored?.areaName).toBe(snapshot.areaName);
      expect(restored?.medianFamilyIncomeUsd).toBe(snapshot.medianFamilyIncomeUsd);
      expect(restored?.countiesOrMunicipalities).toEqual(snapshot.countiesOrMunicipalities);
      expect(restored?.limitsByAmiPercent).toEqual(snapshot.limitsByAmiPercent);
    });
  });

  describe('defaults, uuidv7 primary keys, indexes & column types', () => {
    it('applies column defaults and generates native PostgreSQL 18 uuidv7 keys', async () => {
      const owner = await createUser('defaults-owner');
      const hunt = await createHunt(owner.id);
      expect(hunt.id).toMatch(UUID_V7_RE);
      expect(hunt.timezone).toBe('America/New_York');
      expect(hunt.digestTimeLocal).toBe('08:00');
      expect(hunt.isActive).toBe(true);

      const source = await createSource(hunt.id);
      const seen = await createSeenListing(hunt.id, source.id);
      const listing = await createListing(hunt.id, seen.id);
      expect(listing.id).toMatch(UUID_V7_RE);
      expect(listing.applicationStatus).toBe('new');
      expect(listing.postalCode).toBe('11501');
    });

    it('creates feed and partial unnotified indexes and stores application_deadline as timestamptz', async () => {
      const indexRows = await db.execute<{ indexname: string; indexdef: string }>(sql`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'listings'
      `);
      const byName = new Map(indexRows.rows.map((r) => [r.indexname, r.indexdef]));

      const feedIdx = assertPresent(byName.get('listings_feed_idx'), 'listings_feed_idx');
      expect(feedIdx).toContain('hunt_id');
      expect(feedIdx).toContain('application_status');
      expect(feedIdx).toContain('judge_score DESC');
      expect(feedIdx).toContain('id DESC');

      const partialIdx = assertPresent(
        byName.get('listings_unnotified_tier_idx'),
        'listings_unnotified_tier_idx',
      );
      expect(partialIdx).toContain('hunt_id');
      expect(partialIdx).toContain('judge_tier');
      expect(partialIdx).toMatch(/WHERE\s*\(\s*notified_at IS NULL\s*\)/i);

      const columnRows = await db.execute<{ data_type: string }>(sql`
        SELECT data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'listings'
          AND column_name = 'application_deadline'
      `);
      expect(columnRows.rows[0]?.data_type).toBe('timestamp with time zone');
    });
  });

  describe('CHECK constraints (PG 23514)', () => {
    let ownerId = '';
    let huntId = '';
    let sourceId = '';
    let seenId = '';
    let listingId = '';

    beforeAll(async () => {
      const owner = await createUser('checks-owner');
      ownerId = owner.id;
      const hunt = await createHunt(ownerId);
      huntId = hunt.id;
      const source = await createSource(huntId);
      sourceId = source.id;
      const seen = await createSeenListing(huntId, sourceId);
      seenId = seen.id;
      const listing = await createListing(huntId, seenId);
      listingId = listing.id;
    });

    it.each(['25:99', '24:00', '8:00'])(
      'rejects invalid house_hunts.digest_time_local "%s"',
      async (badTime) => {
        await expect(createHunt(ownerId, { digestTimeLocal: badTime })).rejects.toSatisfy(
          (err) => getPgErrorCode(err) === '23514',
        );
      },
    );

    it('rejects invalid house_hunt_members.role', async () => {
      const member = await createUser('bad-member-role');
      await expect(
        db.insert(houseHuntMembers).values({
          huntId,
          userId: member.id,
          role: 'superadmin' as 'editor',
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
    });

    it.each(['owner', 'superadmin'])(
      'rejects invalid house_hunt_allowed_emails.role "%s"',
      async (badRole) => {
        await expect(
          db.insert(houseHuntAllowedEmails).values({
            huntId,
            email: `bad-role-${uniqueTag()}@example.com`,
            role: badRole as 'viewer',
          }),
        ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
      },
    );

    it('rejects invalid ingestion_sources.adapter_type and last_status', async () => {
      await expect(createSource(huntId, { adapterType: 'craigslist' as 'lihp' })).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23514',
      );
      await expect(createSource(huntId, { lastStatus: 'unknown' as 'ok' })).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23514',
      );
    });

    it('rejects invalid seen_listings.disposition', async () => {
      await expect(
        createSeenListing(huntId, sourceId, { disposition: 'ignored' as 'matched' }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
    });

    it.each([
      { label: 'judge_score below 0 (-1)', override: { judgeScore: -1 } },
      { label: 'judge_score above 100 (101)', override: { judgeScore: 101 } },
      { label: 'invalid judge_tier', override: { judgeTier: 'excellent' as 'strong' } },
      {
        label: 'invalid application_status',
        override: { applicationStatus: 'archived' as 'new' },
      },
      { label: 'invalid source_type', override: { sourceType: 'craigslist' as 'lihp' } },
    ])('rejects listings violation: $label', async ({ override }) => {
      const freshSeen = await createSeenListing(huntId, sourceId);
      await expect(createListing(huntId, freshSeen.id, override)).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23514',
      );
    });

    it('accepts judge_score boundary values 0 and 100', async () => {
      const seen0 = await createSeenListing(huntId, sourceId);
      const seen100 = await createSeenListing(huntId, sourceId);
      const minListing = await createListing(huntId, seen0.id, {
        judgeScore: 0,
        judgeTier: 'weak',
      });
      const maxListing = await createListing(huntId, seen100.id, {
        judgeScore: 100,
        judgeTier: 'strong',
      });
      expect(minListing.judgeScore).toBe(0);
      expect(maxListing.judgeScore).toBe(100);
    });

    it.each([
      {
        label: 'neither rating nor reportFlag',
        override: { rating: null, reportFlag: null, source: 'web' as const },
      },
      {
        label: 'invalid rating',
        override: {
          rating: 'love_it' as 'interested',
          reportFlag: null,
          source: 'web' as const,
        },
      },
      {
        label: 'invalid report_flag',
        override: {
          rating: null,
          reportFlag: 'spam' as 'bad_data',
          source: 'web' as const,
        },
      },
      {
        label: 'invalid source (email_reply)',
        override: {
          rating: 'interested' as const,
          reportFlag: null,
          source: 'email_reply' as 'web',
        },
      },
    ])('rejects listing_feedback violation: $label', async ({ override }) => {
      await expect(
        db.insert(listingFeedback).values({
          huntId,
          listingId,
          userId: ownerId,
          commentText: 'test',
          ...override,
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
    });

    it('allows listing_feedback with null rating when reportFlag is set', async () => {
      const [row] = await db
        .insert(listingFeedback)
        .values({
          huntId,
          listingId,
          userId: ownerId,
          rating: null,
          reportFlag: 'listing_gone',
          commentText: null,
          source: 'web',
        })
        .returning();
      const feedback = assertPresent(row, 'report-flag feedback');
      expect(feedback.rating).toBeNull();
      expect(feedback.reportFlag).toBe('listing_gone');
    });

    it('rejects invalid pipeline_runs.trigger', async () => {
      await expect(
        db.insert(pipelineRuns).values({
          huntId,
          trigger: 'webhook' as 'manual',
          stats: {},
          tokenUsage: {},
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
    });

    it.each([0, 9])('rejects out-of-range hud_income_limits.household_size %i', async (size) => {
      await expect(
        db.insert(hudIncomeLimits).values({
          hudAreaEntityId: `TEST-${uniqueTag()}`,
          areaName: 'Test Area',
          state: 'NY',
          countiesOrMunicipalities: ['test'],
          fiscalYear: 2026,
          program: 'section_8',
          householdSize: size,
          medianFamilyIncomeUsd: 100_000,
          limitsByAmiPercent: { '30': 30_000 },
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
    });

    it('rejects invalid hud_income_limits.program', async () => {
      await expect(
        db.insert(hudIncomeLimits).values({
          hudAreaEntityId: `TEST-${uniqueTag()}`,
          areaName: 'Test Area',
          state: 'NY',
          countiesOrMunicipalities: ['test'],
          fiscalYear: 2026,
          program: 'fmr' as 'section_8',
          householdSize: 1,
          medianFamilyIncomeUsd: 100_000,
          limitsByAmiPercent: { '30': 30_000 },
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');
    });
  });

  describe('UNIQUE constraints (PG 23505)', () => {
    it('enforces uniqueness on users.email, members, allowlist, seen_listings, and listings', async () => {
      const owner = await createUser('uniq-owner');
      const member = await createUser('uniq-member');
      const hunt = await createHunt(owner.id);

      // users.email
      await expect(
        db.insert(users).values({
          id: `dup-email-${uniqueTag()}`,
          name: 'Dup Email',
          email: owner.email,
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23505');

      // sessions.token
      const token = `tok-${uniqueTag()}`;
      await db.insert(sessions).values({
        id: `sess-1-${uniqueTag()}`,
        userId: owner.id,
        token,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await expect(
        db.insert(sessions).values({
          id: `sess-2-${uniqueTag()}`,
          userId: owner.id,
          token,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23505');

      // house_hunt_members (hunt_id, user_id)
      await db.insert(houseHuntMembers).values({
        huntId: hunt.id,
        userId: member.id,
        role: 'editor',
      });
      await expect(
        db.insert(houseHuntMembers).values({
          huntId: hunt.id,
          userId: member.id,
          role: 'viewer',
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23505');

      // house_hunt_allowed_emails (hunt_id, email)
      const allowedEmail = `allowed-${uniqueTag()}@example.com`;
      await db.insert(houseHuntAllowedEmails).values({
        huntId: hunt.id,
        email: allowedEmail,
        role: 'viewer',
      });
      await expect(
        db.insert(houseHuntAllowedEmails).values({
          huntId: hunt.id,
          email: allowedEmail,
          role: 'editor',
        }),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23505');

      // seen_listings (hunt_id, source_id, external_id)
      const source = await createSource(hunt.id);
      const externalId = `ext-dup-${uniqueTag()}`;
      const seen = await createSeenListing(hunt.id, source.id, { externalId });
      await expect(createSeenListing(hunt.id, source.id, { externalId })).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23505',
      );

      // listings (hunt_id, seen_listing_id)
      await createListing(hunt.id, seen.id);
      await expect(createListing(hunt.id, seen.id)).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23505',
      );
    });
  });

  describe('FK delete policy (D7: diamond-cascade safe)', () => {
    it('cascades sessions, accounts, and memberships when deleting a user', async () => {
      const owner = await createUser('fk-user-owner');
      const member = await createUser('fk-user-member');
      const hunt = await createHunt(owner.id);

      const sessionId = `sess-del-${uniqueTag()}`;
      await db.insert(sessions).values({
        id: sessionId,
        userId: member.id,
        token: `tok-del-${uniqueTag()}`,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const accountId = `acct-del-${uniqueTag()}`;
      await db.insert(accounts).values({
        id: accountId,
        userId: member.id,
        accountId: `google-${uniqueTag()}`,
        providerId: 'google',
      });

      const [membershipRow] = await db
        .insert(houseHuntMembers)
        .values({ huntId: hunt.id, userId: member.id, role: 'editor' })
        .returning();
      const membership = assertPresent(membershipRow, 'membership');

      await db.delete(users).where(eq(users.id, member.id));

      expect(await db.select().from(sessions).where(eq(sessions.id, sessionId))).toHaveLength(0);
      expect(await db.select().from(accounts).where(eq(accounts.id, accountId))).toHaveLength(0);
      expect(
        await db.select().from(houseHuntMembers).where(eq(houseHuntMembers.id, membership.id)),
      ).toHaveLength(0);
    });

    it('cascades listing_feedback when deleting a listing', async () => {
      const owner = await createUser('fk-listing-owner');
      const hunt = await createHunt(owner.id);
      const source = await createSource(hunt.id);
      const seen = await createSeenListing(hunt.id, source.id);
      const listing = await createListing(hunt.id, seen.id);

      const [feedbackRow] = await db
        .insert(listingFeedback)
        .values({
          huntId: hunt.id,
          listingId: listing.id,
          userId: owner.id,
          rating: 'interested',
          source: 'web',
        })
        .returning();
      const feedback = assertPresent(feedbackRow, 'feedback');

      await db.delete(listings).where(eq(listings.id, listing.id));

      expect(
        await db.select().from(listingFeedback).where(eq(listingFeedback.id, feedback.id)),
      ).toHaveLength(0);
    });

    it('blocks deleting ingestion_sources with an unlinked seen_listings row (NO ACTION)', async () => {
      const owner = await createUser('fk-src-owner');
      const hunt = await createHunt(owner.id);
      const source = await createSource(hunt.id);
      // Intentionally NO listings row referencing this seen_listings row:
      // changing seen_listings.source_id to CASCADE would let this delete succeed.
      await createSeenListing(hunt.id, source.id, { disposition: 'rejected_hard_filter' });

      await expect(
        db.delete(ingestionSources).where(eq(ingestionSources.id, source.id)),
      ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23503');
    });

    it('blocks deleting seen_listings referenced by a listing (NO ACTION)', async () => {
      const owner = await createUser('fk-seen-owner');
      const hunt = await createHunt(owner.id);
      const source = await createSource(hunt.id);
      const seen = await createSeenListing(hunt.id, source.id);
      await createListing(hunt.id, seen.id);

      await expect(db.delete(seenListings).where(eq(seenListings.id, seen.id))).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23503',
      );
    });

    it('blocks deleting a user who owns a hunt (RESTRICT) and SET NULLs collaborator attribution', async () => {
      const owner = await createUser('fk-owner');
      const collaborator = await createUser('fk-collab');
      const hunt = await createHunt(owner.id);
      const source = await createSource(hunt.id);
      const seen = await createSeenListing(hunt.id, source.id);
      const listing = await createListing(hunt.id, seen.id);

      const [allowedRow] = await db
        .insert(houseHuntAllowedEmails)
        .values({
          huntId: hunt.id,
          email: `invited-${uniqueTag()}@example.com`,
          role: 'viewer',
          invitedByUserId: collaborator.id,
        })
        .returning();
      const allowed = assertPresent(allowedRow, 'allowed email');

      const [feedbackRow] = await db
        .insert(listingFeedback)
        .values({
          huntId: hunt.id,
          listingId: listing.id,
          userId: collaborator.id,
          rating: 'interested',
          commentText: 'Elevator and near LIRR looks great!',
          source: 'web',
        })
        .returning();
      const feedback = assertPresent(feedbackRow, 'feedback');

      await expect(db.delete(users).where(eq(users.id, owner.id))).rejects.toSatisfy(
        (err) => getPgErrorCode(err) === '23001',
      );

      await db.delete(users).where(eq(users.id, collaborator.id));

      const [survivingFeedback] = await db
        .select()
        .from(listingFeedback)
        .where(eq(listingFeedback.id, feedback.id));
      expect(survivingFeedback?.userId).toBeNull();
      expect(survivingFeedback?.commentText).toBe('Elevator and near LIRR looks great!');

      const [survivingAllowed] = await db
        .select()
        .from(houseHuntAllowedEmails)
        .where(eq(houseHuntAllowedEmails.id, allowed.id));
      expect(survivingAllowed?.invitedByUserId).toBeNull();
    });

    it('diamond-cascades cleanly when deleting house_hunts, including pipeline_runs', async () => {
      const owner = await createUser('fk-cascade-owner');
      const hunt = await createHunt(owner.id);
      const source = await createSource(hunt.id);
      const seen = await createSeenListing(hunt.id, source.id);
      const listing = await createListing(hunt.id, seen.id);
      const [allowedRow] = await db
        .insert(houseHuntAllowedEmails)
        .values({
          huntId: hunt.id,
          email: `cascade-${uniqueTag()}@example.com`,
          role: 'viewer',
        })
        .returning();
      const allowed = assertPresent(allowedRow, 'allowed email');

      const [runRow] = await db
        .insert(pipelineRuns)
        .values({
          huntId: hunt.id,
          trigger: 'scheduled',
          stats: { fetched: 1 },
          tokenUsage: { promptTokens: 10 },
        })
        .returning();
      const run = assertPresent(runRow, 'pipeline_run');

      await db.delete(houseHunts).where(eq(houseHunts.id, hunt.id));

      expect(await db.select().from(listings).where(eq(listings.id, listing.id))).toHaveLength(0);
      expect(await db.select().from(seenListings).where(eq(seenListings.id, seen.id))).toHaveLength(
        0,
      );
      expect(
        await db.select().from(ingestionSources).where(eq(ingestionSources.id, source.id)),
      ).toHaveLength(0);
      expect(
        await db
          .select()
          .from(houseHuntAllowedEmails)
          .where(eq(houseHuntAllowedEmails.id, allowed.id)),
      ).toHaveLength(0);
      expect(await db.select().from(pipelineRuns).where(eq(pipelineRuns.id, run.id))).toHaveLength(
        0,
      );
    });
  });
});
