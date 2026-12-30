import {
  and,
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntMembers,
  houseHunts,
  ingestionSources,
  listingFeedback,
  listings,
  migrateDatabase,
  seenListings,
  users,
} from '@housing-scout/db';
import { signEmailUnsubscribeToken, signEmailVoteToken } from '@housing-scout/pipeline';
import {
  compileRenderedPrompt,
  type ExtractedFeatures,
  type HouseHuntMemoryDoc,
  type StructuredCriteria,
} from '@housing-scout/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const testDbUrl = resolveTestDatabaseUrl();
const SECRET = 'integration-test-email-action-secret-32-bytes-min';
const APP_BASE_URL = 'https://housingscout.test';

const sampleCriteria: StructuredCriteria = {
  jurisdictions: [{ state: 'NY', countyOrBorough: 'Suffolk' }],
  maxMonthlyRent: 2200,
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
    annualGrossIncomeUsd: 52000,
    vouchers: [],
    includeWaitlistsAndLotteries: true,
  },
};

const samplePreferencesDoc: HouseHuntMemoryDoc = {
  narrativeSummary: '70-year-old renter looking in Suffolk County.',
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
    type: { value: 'open_waitlist', confidence: 'high', quote: 'open waitlist' },
    availableDate: unknownField,
    applicationDeadline: unknownField,
  },
  contactPhone: unknownField,
  scamOrDuplicateRedFlags: [],
};

describe('M7 zero-login scanner-safe email action routes (integration)', () => {
  const pool = createPool(testDbUrl);
  const db: Database = createDb(pool);
  const fixedNow = new Date('2027-01-15T13:00:00.000Z');
  const createdUserIds: string[] = [];
  const createdHuntIds: string[] = [];

  async function seedFixture(overrides?: { huntName?: string; listingTitle?: string }) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const ownerId = `ea-owner-${suffix}`;
    const editorId = `ea-editor-${suffix}`;
    const viewerId = `ea-viewer-${suffix}`;
    createdUserIds.push(ownerId, editorId, viewerId);

    await db.insert(users).values([
      { id: ownerId, name: 'Owner', email: `${ownerId}@example.com`, emailVerified: true },
      { id: editorId, name: 'Editor', email: `${editorId}@example.com`, emailVerified: true },
      { id: viewerId, name: 'Viewer', email: `${viewerId}@example.com`, emailVerified: true },
    ]);

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId,
        name: overrides?.huntName ?? "Mom's Suffolk Search",
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePreferencesDoc,
        renderedPrompt: compileRenderedPrompt(samplePreferencesDoc),
      })
      .returning();
    if (!hunt) throw new Error('Failed to create hunt.');
    createdHuntIds.push(hunt.id);

    await db.insert(houseHuntMembers).values([
      { huntId: hunt.id, userId: ownerId, role: 'owner', digestSubscribed: true },
      { huntId: hunt.id, userId: editorId, role: 'editor', digestSubscribed: true },
      { huntId: hunt.id, userId: viewerId, role: 'viewer', digestSubscribed: true },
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
    if (!source) throw new Error('Failed to create source.');

    const [seen] = await db
      .insert(seenListings)
      .values({
        huntId: hunt.id,
        sourceId: source.id,
        externalId: `lihp:${suffix}`,
        contentHash: `hash-${suffix}`,
        disposition: 'matched',
      })
      .returning();
    if (!seen) throw new Error('Failed to create seen listing.');

    const [listing] = await db
      .insert(listings)
      .values({
        huntId: hunt.id,
        seenListingId: seen.id,
        sourceType: 'lihp',
        title: overrides?.listingTitle ?? 'Pinewood Senior Residences',
        municipality: 'Bay Shore',
        state: 'NY',
        rawText: 'Open waitlist for 1BR senior apartment.',
        extractedFeatures: sampleExtractedFeatures,
        judgeScore: 86,
        judgeTier: 'strong',
        judgeSummary: 'Quiet elevator building.',
        judgePros: ['Elevator'],
        judgeCons: ['Waitlist'],
        verifyWithLandlord: ['Ask about pets'],
        applicationStatus: 'new',
      })
      .returning();
    if (!listing) throw new Error('Failed to create listing.');

    return { hunt, listing, ownerId, editorId, viewerId };
  }

  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await ensureTestDatabase(testDbUrl);
    await migrateDatabase(db);
    app = await buildApp({
      checkHealth: async () => true,
      db,
      emailActionSecret: SECRET,
      appBaseUrl: APP_BASE_URL,
      now: () => fixedNow,
    });
  });

  afterAll(async () => {
    await app.close();
    for (const huntId of createdHuntIds) {
      await db.delete(houseHunts).where(eq(houseHunts.id, huntId));
    }
    for (const userId of createdUserIds) {
      await db.delete(users).where(eq(users.id, userId));
    }
    await pool.end();
  });

  it('performs ZERO DB writes on repeated GET /vote and GET /unsubscribe (scanner-safe)', async () => {
    const { hunt, listing, editorId } = await seedFixture();
    const voteToken = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'interested' },
      SECRET,
      fixedNow,
    );
    const unsubToken = signEmailUnsubscribeToken(
      { huntId: hunt.id, userId: editorId },
      SECRET,
      fixedNow,
    );

    for (let i = 0; i < 5; i += 1) {
      const voteRes = await app.inject({
        method: 'GET',
        url: `/api/email-actions/vote?token=${encodeURIComponent(voteToken)}`,
      });
      expect(voteRes.statusCode).toBe(200);
      expect(voteRes.headers['cache-control']).toBe('no-store');
      expect(voteRes.headers['referrer-policy']).toBe('no-referrer');
      expect(voteRes.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(voteRes.body).toContain('<html lang="en">');
      expect(voteRes.body).toContain('<main>');
      expect(voteRes.body).toContain('<h1>Confirm your rating</h1>');
      expect(voteRes.body).toContain('<label for="commentText">');
      expect(voteRes.body).toContain('font-size: 18px');
      expect(voteRes.body).toContain('min-height: 52px');
      expect(voteRes.body).toContain('Confirm Rating');
      expect(voteRes.body).not.toContain('annualGrossIncomeUsd');

      const unsubRes = await app.inject({
        method: 'GET',
        url: `/api/email-actions/unsubscribe?token=${encodeURIComponent(unsubToken)}`,
      });
      expect(unsubRes.statusCode).toBe(200);
      expect(unsubRes.headers['cache-control']).toBe('no-store');
      expect(unsubRes.headers['referrer-policy']).toBe('no-referrer');
      expect(unsubRes.body).toContain('<main>');
      expect(unsubRes.body).toContain('Pause Daily Emails');
    }

    const fbRows = await db
      .select()
      .from(listingFeedback)
      .where(eq(listingFeedback.listingId, listing.id));
    expect(fbRows).toHaveLength(0);

    const [listingAfter] = await db.select().from(listings).where(eq(listings.id, listing.id));
    expect(listingAfter?.applicationStatus).toBe('new');

    const [memberAfter] = await db
      .select()
      .from(houseHuntMembers)
      .where(and(eq(houseHuntMembers.huntId, hunt.id), eq(houseHuntMembers.userId, editorId)));
    expect(memberAfter?.digestSubscribed).toBe(true);
  });

  it('persists vote for active editor/owner, ignores unsigned rating param, and preserves applied status', async () => {
    const { hunt, listing, ownerId, editorId } = await seedFixture();
    const editorVoteToken = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'interested' },
      SECRET,
      fixedNow,
    );

    const formBody = new URLSearchParams({
      token: editorVoteToken,
      // Attempted tamper: unsigned rating field MUST be ignored
      rating: 'not_a_fit',
      commentText: 'Love the elevator and quiet street!',
    }).toString();

    const postRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: formBody,
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body).toContain('Saved as: Interested');
    expect(postRes.body).toContain('Love the elevator and quiet street!');

    const [fb] = await db
      .select()
      .from(listingFeedback)
      .where(eq(listingFeedback.listingId, listing.id));
    expect(fb?.rating).toBe('interested');
    expect(fb?.source).toBe('email_link');
    expect(fb?.userId).toBe(editorId);
    expect(fb?.commentText).toBe('Love the elevator and quiet street!');

    const [listingAfterEditor] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, listing.id));
    expect(listingAfterEditor?.applicationStatus).toBe('interested');

    // Mark listing 'applied'; owner's 'maybe' vote must preserve 'applied'
    await db
      .update(listings)
      .set({ applicationStatus: 'applied' })
      .where(eq(listings.id, listing.id));

    const ownerVoteToken = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: ownerId, rating: 'maybe' },
      SECRET,
      fixedNow,
    );
    const ownerRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: ownerVoteToken }).toString(),
    });
    expect(ownerRes.statusCode).toBe(200);

    const [listingAfterOwner] = await db.select().from(listings).where(eq(listings.id, listing.id));
    expect(listingAfterOwner?.applicationStatus).toBe('applied');
  });

  it('returns 403 immediately after demotion to viewer or member revocation', async () => {
    const { hunt, listing, editorId } = await seedFixture();
    const voteToken = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'interested' },
      SECRET,
      fixedNow,
    );

    // Demote editor -> viewer
    await db
      .update(houseHuntMembers)
      .set({ role: 'viewer' })
      .where(and(eq(houseHuntMembers.huntId, hunt.id), eq(houseHuntMembers.userId, editorId)));

    const demotedGet = await app.inject({
      method: 'GET',
      url: `/api/email-actions/vote?token=${encodeURIComponent(voteToken)}`,
    });
    expect(demotedGet.statusCode).toBe(403);

    const demotedPost = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: voteToken }).toString(),
    });
    expect(demotedPost.statusCode).toBe(403);

    // Revoke membership completely
    await db
      .delete(houseHuntMembers)
      .where(and(eq(houseHuntMembers.huntId, hunt.id), eq(houseHuntMembers.userId, editorId)));

    const revokedPost = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: voteToken }).toString(),
    });
    expect(revokedPost.statusCode).toBe(403);

    const fbRows = await db
      .select()
      .from(listingFeedback)
      .where(eq(listingFeedback.listingId, listing.id));
    expect(fbRows).toHaveLength(0);
  });

  it('returns 410 for expired tokens and 400 for invalid or cross-action tokens', async () => {
    const { hunt, listing, editorId } = await seedFixture();
    const eightDaysAgo = new Date(fixedNow.getTime() - 8 * 86_400_000);
    const expiredVote = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'interested' },
      SECRET,
      eightDaysAgo,
    );
    const expiredUnsub = signEmailUnsubscribeToken(
      { huntId: hunt.id, userId: editorId },
      SECRET,
      eightDaysAgo,
    );

    const expVoteRes = await app.inject({
      method: 'GET',
      url: `/api/email-actions/vote?token=${encodeURIComponent(expiredVote)}`,
    });
    expect(expVoteRes.statusCode).toBe(410);
    expect(expVoteRes.body).toContain('Sign in with Google');

    const expUnsubRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/unsubscribe',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: expiredUnsub }).toString(),
    });
    expect(expUnsubRes.statusCode).toBe(410);

    // Cross-action token replay
    const validUnsub = signEmailUnsubscribeToken(
      { huntId: hunt.id, userId: editorId },
      SECRET,
      fixedNow,
    );
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: validUnsub }).toString(),
    });
    expect(replayRes.statusCode).toBe(400);

    const badRes = await app.inject({
      method: 'GET',
      url: '/api/email-actions/vote?token=tampered.signature',
    });
    expect(badRes.statusCode).toBe(400);
  });

  it('supports both form POST and RFC 8058 One-Click POST on /api/email-actions/unsubscribe', async () => {
    const { hunt, editorId, viewerId } = await seedFixture();
    const formToken = signEmailUnsubscribeToken(
      { huntId: hunt.id, userId: editorId },
      SECRET,
      fixedNow,
    );
    const oneClickToken = signEmailUnsubscribeToken(
      { huntId: hunt.id, userId: viewerId },
      SECRET,
      fixedNow,
    );

    // Standard form POST
    const formRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/unsubscribe',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: formToken }).toString(),
    });
    expect(formRes.statusCode).toBe(200);
    expect(formRes.body).toContain('Daily emails paused');

    // RFC 8058 One-Click POST (token in query, List-Unsubscribe=One-Click in body)
    const oneClickRes = await app.inject({
      method: 'POST',
      url: `/api/email-actions/unsubscribe?token=${encodeURIComponent(oneClickToken)}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'List-Unsubscribe=One-Click',
    });
    expect(oneClickRes.statusCode).toBe(200);
    expect(oneClickRes.body).toContain('Daily emails paused');

    const members = await db
      .select()
      .from(houseHuntMembers)
      .where(eq(houseHuntMembers.huntId, hunt.id));
    expect(members.find((m) => m.userId === editorId)?.digestSubscribed).toBe(false);
    expect(members.find((m) => m.userId === viewerId)?.digestSubscribed).toBe(false);
  });

  it('accepts RFC 8058 One-Click POST as multipart/form-data', async () => {
    const { hunt, editorId } = await seedFixture();
    const token = signEmailUnsubscribeToken(
      { huntId: hunt.id, userId: editorId },
      SECRET,
      fixedNow,
    );
    const res = await app.inject({
      method: 'POST',
      url: `/api/email-actions/unsubscribe?token=${encodeURIComponent(token)}`,
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload:
        '--b\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--b--\r\n',
    });
    expect(res.statusCode).toBe(200);

    const [member] = await db
      .select()
      .from(houseHuntMembers)
      .where(and(eq(houseHuntMembers.huntId, hunt.id), eq(houseHuntMembers.userId, editorId)));
    expect(member?.digestSubscribed).toBe(false);
  });

  it('keeps unavailable listings unavailable on late votes and says so on both pages', async () => {
    const { hunt, listing, editorId } = await seedFixture();
    await db
      .update(listings)
      .set({ applicationStatus: 'unavailable' })
      .where(eq(listings.id, listing.id));
    const token = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'interested' },
      SECRET,
      fixedNow,
    );

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/email-actions/vote?token=${encodeURIComponent(token)}`,
    });
    expect(getRes.body).toContain('Current status: No longer available');

    const postRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token }).toString(),
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body).toContain('still marked as no longer available');

    const [after] = await db.select().from(listings).where(eq(listings.id, listing.id));
    expect(after?.applicationStatus).toBe('unavailable');
    const feedback = await db
      .select()
      .from(listingFeedback)
      .where(eq(listingFeedback.listingId, listing.id));
    expect(feedback).toHaveLength(1);
  });

  it('waits for a concurrent status change instead of overwriting it', async () => {
    const { hunt, listing, editorId } = await seedFixture();
    const token = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'interested' },
      SECRET,
      fixedNow,
    );

    let votePromise: Promise<{ statusCode: number }> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(listings)
        .set({ applicationStatus: 'applied' })
        .where(eq(listings.id, listing.id));
      votePromise = app
        .inject({
          method: 'POST',
          url: '/api/email-actions/vote',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: new URLSearchParams({ token }).toString(),
        })
        .then((res) => ({ statusCode: res.statusCode }));
      // Give the vote time to reach the locked row before this transaction commits.
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect((await votePromise)?.statusCode).toBe(200);

    const [after] = await db.select().from(listings).where(eq(listings.id, listing.id));
    expect(after?.applicationStatus).toBe('applied');
  });

  it('HTML-escapes hunt names, listing titles, and comments to prevent XSS', async () => {
    const { hunt, listing, editorId } = await seedFixture({
      huntName: '<script>alert("hunt")</script>',
      listingTitle: '<img src=x onerror=alert("title")>',
    });
    const voteToken = signEmailVoteToken(
      { huntId: hunt.id, listingId: listing.id, userId: editorId, rating: 'maybe' },
      SECRET,
      fixedNow,
    );

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/email-actions/vote?token=${encodeURIComponent(voteToken)}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).not.toContain('<script>alert("hunt")</script>');
    expect(getRes.body).not.toContain('<img src=x onerror=alert("title")>');
    expect(getRes.body).toContain('&lt;script&gt;alert(&quot;hunt&quot;)&lt;/script&gt;');

    const postRes = await app.inject({
      method: 'POST',
      url: '/api/email-actions/vote',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        token: voteToken,
        commentText: '<script>alert("comment")</script>',
      }).toString(),
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body).not.toContain('<script>alert("comment")</script>');
    expect(postRes.body).toContain('&lt;script&gt;alert(&quot;comment&quot;)&lt;/script&gt;');
  });
});
