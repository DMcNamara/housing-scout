import type { ExtractedFeatures } from '@housing-scout/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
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
  seedHudFy2026,
  seenListings,
  users,
} from '../index.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';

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

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof record.code === 'string') return record.code;
  if (record.cause && typeof record.cause.code === 'string') return record.cause.code;
  return undefined;
}

describe('PostgreSQL 18 schema, HUD seed & D7 FK policy', () => {
  const pool = createPool(DATABASE_URL);
  const db: Database = createDb(pool);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const ownerId = `test-owner-${suffix}`;
  const collaboratorId = `test-collab-${suffix}`;

  beforeAll(async () => {
    await migrateDatabase(db);
  });

  afterAll(async () => {
    await db.delete(houseHunts).where(eq(houseHunts.ownerId, ownerId));
    await db.delete(users).where(eq(users.id, ownerId));
    await db.delete(users).where(eq(users.id, collaboratorId));
    await pool.end();
  });

  it('seeds 48 FY 2026 HUD rows idempotently and resolves statutory caps', async () => {
    const firstCount = await seedHudFy2026(db);
    const secondCount = await seedHudFy2026(db);
    expect(firstCount).toBe(48);
    expect(secondCount).toBe(48);

    const [{ total }] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(hudIncomeLimits)
      .where(eq(hudIncomeLimits.fiscalYear, 2026));
    expect(total).toBe(48);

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

    const queens1 = await lookupHudIncomeLimit(db, {
      state: 'NY',
      jurisdiction: 'Queens',
      program: 'section_8',
      householdSize: 1,
    });
    expect(queens1?.medianFamilyIncomeUsd).toBe(104_300);
    expect(queens1?.limitsByAmiPercent['30']).toBe(35_650);
    expect(queens1?.limitsByAmiPercent['50']).toBe(59_400);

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
  });

  it('generates native PostgreSQL 18 uuidv7 keys, enforces CHECKs, allowlist uniqueness, and D7 FK rules', async () => {
    await db.insert(users).values([
      { id: ownerId, name: 'Test Owner', email: `owner-${suffix}@example.com` },
      { id: collaboratorId, name: 'Test Collab', email: `collab-${suffix}@example.com` },
    ]);

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId,
        name: 'Integration Test Hunt',
        structuredCriteria: sampleCriteria,
        preferencesDoc: { narrativeSummary: 'Quiet ground-floor apartment near LIRR.', rules: [] },
        renderedPrompt: '## Renter Summary\nQuiet ground-floor apartment near LIRR.',
      })
      .returning();
    expect(hunt).toBeDefined();
    if (!hunt) return;
    expect(hunt.id).toMatch(UUID_V7_RE);

    // Invalid digest_time_local violates CHECK constraint (23514)
    await expect(
      db.insert(houseHunts).values({
        ownerId,
        name: 'Bad Time Hunt',
        structuredCriteria: sampleCriteria,
        preferencesDoc: { narrativeSummary: 'Test', rules: [] },
        renderedPrompt: 'Test',
        digestTimeLocal: '25:99',
      }),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');

    // Invalid member role violates CHECK constraint (23514)
    await expect(
      db.insert(houseHuntMembers).values({
        huntId: hunt.id,
        userId: collaboratorId,
        role: 'superadmin' as 'editor',
      }),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');

    await db.insert(houseHuntMembers).values([
      { huntId: hunt.id, userId: ownerId, role: 'owner' },
      { huntId: hunt.id, userId: collaboratorId, role: 'editor' },
    ]);

    // Email allowlist uniqueness
    const allowedEmail = `friend-${suffix}@example.com`;
    const [allowed] = await db
      .insert(houseHuntAllowedEmails)
      .values({
        huntId: hunt.id,
        email: allowedEmail,
        role: 'viewer',
        invitedByUserId: collaboratorId,
      })
      .returning();
    expect(allowed?.email).toBe(allowedEmail);

    await expect(
      db.insert(houseHuntAllowedEmails).values({
        huntId: hunt.id,
        email: allowedEmail,
        role: 'editor',
      }),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23505');

    // Source -> seen_listing -> listing -> feedback
    const [source] = await db
      .insert(ingestionSources)
      .values({
        huntId: hunt.id,
        adapterType: 'lihp',
        label: 'LIHP Nassau/Suffolk',
      })
      .returning();
    if (!source) return;

    // Rejects removed craigslist adapter_type via CHECK (23514)
    await expect(
      db.insert(ingestionSources).values({
        huntId: hunt.id,
        adapterType: 'craigslist' as 'lihp',
        label: 'Craigslist',
      }),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');

    const [seen] = await db
      .insert(seenListings)
      .values({
        huntId: hunt.id,
        sourceId: source.id,
        externalId: `lihp-${suffix}`,
        contentHash: 'abc123',
        disposition: 'matched',
      })
      .returning();
    if (!seen) return;

    // Out-of-range judge_score fails CHECK (23514)
    await expect(
      db.insert(listings).values({
        huntId: hunt.id,
        seenListingId: seen.id,
        sourceType: 'lihp',
        title: 'Bad Score Listing',
        rawText: 'Sample text',
        extractedFeatures: sampleExtractedFeatures,
        judgeScore: 150,
        judgeTier: 'strong',
        judgeSummary: 'Summary',
        judgePros: [],
        judgeCons: [],
        verifyWithLandlord: [],
      }),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');

    const [listing] = await db
      .insert(listings)
      .values({
        huntId: hunt.id,
        seenListingId: seen.id,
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
        applicationStatus: 'interested',
      })
      .returning();
    if (!listing) return;
    expect(listing.postalCode).toBe('11501');
    expect(listing.applicationStatus).toBe('interested');

    const [feedback] = await db
      .insert(listingFeedback)
      .values({
        huntId: hunt.id,
        listingId: listing.id,
        userId: collaboratorId,
        rating: 'interested',
        commentText: 'Elevator and near LIRR looks great!',
        source: 'web',
      })
      .returning();
    if (!feedback) return;

    // Listing-gone report with null rating is permitted
    const [flagFeedback] = await db
      .insert(listingFeedback)
      .values({
        huntId: hunt.id,
        listingId: listing.id,
        userId: collaboratorId,
        rating: null,
        reportFlag: 'listing_gone',
        commentText: null,
        source: 'web',
      })
      .returning();
    expect(flagFeedback?.rating).toBeNull();
    expect(flagFeedback?.reportFlag).toBe('listing_gone');

    // Neither rating nor reportFlag violates CHECK constraint (23514)
    await expect(
      db.insert(listingFeedback).values({
        huntId: hunt.id,
        listingId: listing.id,
        userId: collaboratorId,
        rating: null,
        reportFlag: null,
        commentText: 'No rating or flag',
        source: 'web',
      }),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23514');

    // NO ACTION blocks direct sibling deletes when referenced (23503)
    await expect(
      db.delete(ingestionSources).where(eq(ingestionSources.id, source.id)),
    ).rejects.toSatisfy((err) => getPgErrorCode(err) === '23503');
    await expect(db.delete(seenListings).where(eq(seenListings.id, seen.id))).rejects.toSatisfy(
      (err) => getPgErrorCode(err) === '23503',
    );

    // RESTRICT blocks deleting owner while they still own a hunt (PG 23001 restrict_violation)
    await expect(db.delete(users).where(eq(users.id, ownerId))).rejects.toSatisfy(
      (err) => getPgErrorCode(err) === '23001',
    );

    // Deleting collaborator SET NULLs attribution while preserving feedback & allowlist rows
    await db.delete(users).where(eq(users.id, collaboratorId));

    const [survivingFeedback] = await db
      .select()
      .from(listingFeedback)
      .where(eq(listingFeedback.id, feedback.id));
    expect(survivingFeedback?.userId).toBeNull();
    expect(survivingFeedback?.commentText).toBe('Elevator and near LIRR looks great!');

    const [survivingAllowed] = await db
      .select()
      .from(houseHuntAllowedEmails)
      .where(eq(houseHuntAllowedEmails.id, allowed?.id ?? ''));
    expect(survivingAllowed?.invitedByUserId).toBeNull();

    // Diamond-cascade safe: DELETE FROM house_hunts succeeds cleanly end-to-end!
    await db.delete(houseHunts).where(eq(houseHunts.id, hunt.id));

    const [goneListing] = await db.select().from(listings).where(eq(listings.id, listing.id));
    const [goneSource] = await db
      .select()
      .from(ingestionSources)
      .where(eq(ingestionSources.id, source.id));
    const [goneAllowed] = await db
      .select()
      .from(houseHuntAllowedEmails)
      .where(eq(houseHuntAllowedEmails.id, allowed?.id ?? ''));
    expect(goneListing).toBeUndefined();
    expect(goneSource).toBeUndefined();
    expect(goneAllowed).toBeUndefined();
  });
});
