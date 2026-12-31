import { createHmac, randomBytes } from 'node:crypto';
import {
  and,
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntMembers,
  houseHunts,
  inboundEmails,
  ingestionSources,
  listings,
  migrateDatabase,
  sessions,
  users,
} from '@housing-scout/db';
import {
  type EmailMessage,
  type EmailSender,
  type evaluateCandidate,
  InboundEmailAdapter,
  type IngestionAdapter,
  pruneOldInboundEmailBodies,
  runHuntIngestion,
  type SplitInboundEmailResult,
} from '@housing-scout/pipeline';
import {
  type AdapterType,
  compileRenderedPrompt,
  generateInboundAlias,
  type HouseHuntMemoryDoc,
  type ListSourcesResponse,
  type StructuredCriteria,
} from '@housing-scout/shared';
import { makeSignature } from 'better-auth/crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { createAuth, parseBootstrapAdminEmails } from '../auth.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const AUTH_SECRET = 'inbound-webhook-auth-secret-32-chars-min';
const CF_SECRET = 'cf-webhook-shared-secret-32-bytes';
const RESEND_KEY_BYTES = randomBytes(24);
const RESEND_SECRET = `whsec_${RESEND_KEY_BYTES.toString('base64')}`;

const sampleCriteria: StructuredCriteria = {
  jurisdictions: [{ state: 'NY', countyOrBorough: 'Queens' }],
  maxMonthlyRent: 2400,
  minBedrooms: 1,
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
    annualGrossIncomeUsd: 48_000,
    vouchers: [],
    includeWaitlistsAndLotteries: true,
  },
};

const samplePrefs: HouseHuntMemoryDoc = {
  narrativeSummary: 'Quiet 1BR in Queens.',
  rules: [],
};

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

function signCloudflare(body: string, ts: number, secret: string = CF_SECRET) {
  const sig = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
  return {
    'content-type': 'application/json',
    'x-webhook-timestamp': String(ts),
    'x-webhook-signature': `v1=${sig}`,
  };
}

function signResend(body: string, svixId: string, ts: number) {
  const sig = createHmac('sha256', RESEND_KEY_BYTES)
    .update(`${svixId}.${ts}.${body}`)
    .digest('base64');
  return {
    'content-type': 'application/json',
    'svix-id': svixId,
    'svix-timestamp': String(ts),
    'svix-signature': `v1,${sig}`,
  };
}

describe('Inbound email webhook, Gmail relay, cross-source dedup & pruning (integration)', () => {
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

  async function seedOwnerAndHunt() {
    const ownerId = `inb-owner-${randomBytes(4).toString('hex')}`;
    const ownerEmail = `${ownerId}@example.com`;
    createdUserIds.push(ownerId);
    await db.insert(users).values({
      id: ownerId,
      name: 'Hunt Owner',
      email: ownerEmail,
      emailVerified: true,
    });

    const token = randomBytes(24).toString('base64url');
    await db.insert(sessions).values({
      id: `sess-${randomBytes(6).toString('hex')}`,
      userId: ownerId,
      token,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const sig = await makeSignature(token, AUTH_SECRET);
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;

    const alias = generateInboundAlias();
    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId,
        name: 'Queens Inbound Hunt',
        structuredCriteria: sampleCriteria,
        preferencesDoc: samplePrefs,
        renderedPrompt: compileRenderedPrompt(samplePrefs),
        timezone: 'America/New_York',
        inboundAlias: alias,
      })
      .returning();
    if (!hunt) throw new Error('Failed to create hunt.');
    createdHuntIds.push(hunt.id);

    await db.insert(houseHuntMembers).values({
      huntId: hunt.id,
      userId: ownerId,
      role: 'owner',
      digestSubscribed: true,
    });

    const [source] = await db
      .insert(ingestionSources)
      .values({
        huntId: hunt.id,
        adapterType: 'inbound_email',
        label: 'Forwarded Email Alerts',
        config: {},
        enabled: true,
      })
      .returning();
    if (!source) throw new Error('Failed to create source.');

    return { ownerId, ownerEmail, cookie, hunt, alias, source };
  }

  function makeTestApp(opts: {
    now?: () => Date;
    cfSecret?: string;
    resendSecret?: string;
    dailyLimit?: number;
    emailSender?: EmailSender;
  }) {
    const auth = createAuth({
      db,
      baseURL: 'http://localhost:3000',
      secret: AUTH_SECRET,
      bootstrapAdminEmails: parseBootstrapAdminEmails(''),
    });
    return buildApp({
      checkHealth: async () => true,
      auth,
      db,
      emailSender: opts.emailSender,
      inboundEmailWebhookSecret: opts.cfSecret,
      resendWebhookSecret: opts.resendSecret,
      inboundEmailDomain: 'inbound.example.com',
      inboundEmailDailyLimit: opts.dailyLimit ?? 50,
      now: opts.now,
    });
  }

  it('fails closed when unconfigured (503), rejects bad/stale signatures (401), oversized bodies (413), and unknown aliases (404)', async () => {
    const fixedNow = new Date('2026-12-31T15:00:00.000Z');
    const unconfiguredApp = await makeTestApp({ now: () => fixedNow });
    const uncfgRes = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(uncfgRes.statusCode).toBe(503);
    await unconfiguredApp.close();

    const app = await makeTestApp({
      cfSecret: CF_SECRET,
      resendSecret: RESEND_SECRET,
      now: () => fixedNow,
    });
    const ts = Math.floor(fixedNow.getTime() / 1000);

    const payload = JSON.stringify({
      providerMessageId: 'msg-bad',
      from: 'alerts@zillow.com',
      to: 'hunt-0000000000@inbound.example.com',
      subject: 'Test',
      textBody: 'Body',
    });

    // Bad HMAC signature
    const badSigRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(payload, ts, 'wrong-secret'),
      payload,
    });
    expect(badSigRes.statusCode).toBe(401);

    // Stale timestamp (> 5 min)
    const staleRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(payload, ts - 600),
      payload,
    });
    expect(staleRes.statusCode).toBe(401);

    // Unknown alias
    const missingAliasRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(payload, ts),
      payload,
    });
    expect(missingAliasRes.statusCode).toBe(404);

    // Oversized body (> 2 MB)
    const hugeBody = JSON.stringify({
      providerMessageId: 'msg-huge',
      from: 'alerts@zillow.com',
      to: 'hunt-0000000000@inbound.example.com',
      subject: 'Huge',
      textBody: 'x'.repeat(2 * 1024 * 1024 + 500),
    });
    const hugeRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(hugeBody, ts),
      payload: hugeBody,
    });
    expect(hugeRes.statusCode).toBe(413);

    await app.close();
  });

  it('supports Cloudflare HMAC, Resend Svix, retry dedup, Gmail confirmation relay, daily cap, and owner Ops info', async () => {
    const fixedNow = new Date('2026-12-31T15:00:00.000Z');
    const ts = Math.floor(fixedNow.getTime() / 1000);
    const sentEmails: EmailMessage[] = [];
    const emailSender: EmailSender = {
      async send(msg) {
        sentEmails.push(msg);
        return { messageId: 'relay-1' };
      },
    };

    const { ownerEmail, cookie, hunt, alias } = await seedOwnerAndHunt();
    const app = await makeTestApp({
      cfSecret: CF_SECRET,
      resendSecret: RESEND_SECRET,
      dailyLimit: 2,
      emailSender,
      now: () => fixedNow,
    });

    // 1. Gmail forwarding confirmation relayed without counting against daily cap.
    const gmailBody = JSON.stringify({
      providerMessageId: 'gmail-confirm-1',
      from: 'Gmail Team <forwarding-noreply@google.com>',
      to: `${alias}@inbound.example.com`,
      subject: 'Gmail Forwarding Confirmation',
      textBody:
        'Confirmation code: 98765432\nClick https://mail-settings.google.com/mail/vf-abc123 to verify.',
    });
    const gmailRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(gmailBody, ts),
      payload: gmailBody,
    });
    expect(gmailRes.statusCode).toBe(202);
    expect(gmailRes.json().status).toBe('forwarding_confirmation_relayed');
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.to).toBe(ownerEmail);
    expect(sentEmails[0]?.text).toContain('98765432');

    // 2. First alert via Cloudflare HMAC.
    const cfBody = JSON.stringify({
      providerMessageId: 'cf-msg-1',
      from: 'alerts@zillow.com',
      to: `${alias}@inbound.example.com`,
      subject: 'Zillow Alert 1',
      textBody: '1BR Astoria $1900',
    });
    const cfRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(cfBody, ts),
      payload: cfBody,
    });
    expect(cfRes.statusCode).toBe(202);
    expect(cfRes.json().status).toBe('accepted');

    // Duplicate retry returns 202 duplicate with no extra row.
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(cfBody, ts),
      payload: cfBody,
    });
    expect(dupRes.statusCode).toBe(202);
    expect(dupRes.json().status).toBe('duplicate');

    // 3. Second alert via Resend Svix fills dailyLimit (2).
    const resendBody = JSON.stringify({
      type: 'email.received',
      data: {
        email_id: 'resend-msg-2',
        from: 'alerts@realtor.com',
        to: [`Hunt <${alias}@inbound.example.com>`],
        subject: 'Realtor Alert 2',
        text: '1BR Astoria $1900',
      },
    });
    const resendRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signResend(resendBody, 'svix_1', ts),
      payload: resendBody,
    });
    expect(resendRes.statusCode).toBe(202);
    expect(resendRes.json().status).toBe('accepted');

    // 4. Third alert exceeds dailyLimit -> 429 DAILY_CAP_EXCEEDED.
    const overBody = JSON.stringify({
      providerMessageId: 'cf-msg-3',
      from: 'alerts@craigslist.org',
      to: `${alias}@inbound.example.com`,
      subject: 'Over cap',
      textBody: '1BR',
    });
    const overRes = await app.inject({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      headers: signCloudflare(overBody, ts),
      payload: overBody,
    });
    expect(overRes.statusCode).toBe(429);
    expect(overRes.json().error.code).toBe('DAILY_CAP_EXCEEDED');

    // 5. GET /sources exposes owner-only inboundEmail setup & confirmation banner.
    const sourcesRes = await app.inject({
      method: 'GET',
      url: `/api/hunts/${hunt.id}/sources`,
      headers: { cookie },
    });
    expect(sourcesRes.statusCode).toBe(200);
    const body = sourcesRes.json<ListSourcesResponse>();
    expect(body.inboundEmail).toMatchObject({
      alias,
      address: `${alias}@inbound.example.com`,
      dailyLimit: 2,
      receivedToday: 2,
      pendingCount: 2,
      latestForwardingConfirmation: {
        confirmationCode: '98765432',
        confirmationUrl: 'https://mail-settings.google.com/mail/vf-abc123',
      },
    });

    await app.close();
  });

  it('splits Zillow + Realtor alerts, merges same address+unit into alternate_urls, records emailSplit tokens, acks processed, and prunes after 30 days', async () => {
    const { hunt, source } = await seedOwnerAndHunt();
    const baseTime = new Date('2026-12-01T14:00:00.000Z');

    await db.insert(inboundEmails).values([
      {
        huntId: hunt.id,
        provider: 'cloudflare',
        providerMessageId: 'dedup-zillow-1',
        fromAddress: 'alerts@zillow.com',
        toAddress: `${hunt.inboundAlias}@inbound.example.com`,
        subject: 'Zillow Alert',
        textBody: '123 Main St Apt 4B, Astoria NY 11102',
        htmlBody: '<p>123 Main St Apt 4B</p>',
        status: 'pending',
        receivedLocalDate: '2026-12-01',
        receivedAt: baseTime,
      },
      {
        huntId: hunt.id,
        provider: 'cloudflare',
        providerMessageId: 'dedup-realtor-2',
        fromAddress: 'alerts@realtor.com',
        toAddress: `${hunt.inboundAlias}@inbound.example.com`,
        subject: 'Realtor Alert',
        textBody: '123 Main Street #4B, Astoria NY 11102',
        htmlBody: '<p>123 Main Street #4B</p>',
        status: 'pending',
        receivedLocalDate: '2026-12-01',
        receivedAt: new Date(baseTime.getTime() + 1000),
      },
    ]);

    const mockSplit = vi.fn(async (input): Promise<SplitInboundEmailResult> => {
      const isZillow = input.from.includes('zillow');
      return {
        candidates: [
          {
            title: isZillow ? '123 Main St #4B (Zillow)' : '123 Main Street Apt 4B (Realtor)',
            url: isZillow
              ? 'https://www.zillow.com/homedetails/123-main-4b'
              : 'https://www.realtor.com/rentals/123-main-4b',
            address: isZillow ? '123 Main St' : '123 Main Street',
            unitNumber: isZillow ? '4B' : 'Apt 4B',
            municipality: 'Astoria',
            state: 'NY',
            postalCode: '11102',
            listedRentHint: 1950,
            rawText: '1BR apartment in Astoria, NY 11102. $1,950/month.',
          },
        ],
        tokenUsage: {
          modelId: 'gemini-3.5-flash-lite',
          inputTokens: 500,
          outputTokens: 100,
          estimatedCostUsd: 0.0001,
        },
      };
    });

    const mockEval = vi.fn<typeof evaluateCandidate>(async () => ({
      disposition: 'matched',
      extractedFeatures: {
        unitOfferings: [
          {
            label: '1BR',
            bedrooms: { value: 1, confidence: 'high', quote: '1BR' },
            monthlyRent: { value: 1950, confidence: 'high', quote: '$1,950' },
            rentIsIncomeBased: { value: false, confidence: 'high', quote: '$1,950' },
            amiTiers: unknownField,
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
          type: { value: 'immediate', confidence: 'high', quote: '1BR' },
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
        score: 82,
        tier: 'strong',
        plainEnglishSummary: 'Strong 1BR match in Astoria.',
        pros: ['Within budget'],
        cons: [],
        verifyWithLandlord: [],
      },
      tokenTotals: {
        promptTokens: 300,
        completionTokens: 80,
        estimatedCostUsd: 0.001,
        byStage: {},
      },
    }));

    const adapter = new InboundEmailAdapter({
      db,
      splitEmail: mockSplit,
      now: () => baseTime,
    });

    const outcome = await runHuntIngestion(db, {
      huntId: hunt.id,
      trigger: 'scheduled',
      sourceIds: [source.id],
      adapters: new Map<AdapterType, IngestionAdapter>([['inbound_email', adapter]]),
      evaluateCandidate: mockEval,
      now: () => baseTime,
    });

    expect(outcome.status).toBe('completed');
    if (outcome.status !== 'completed') return;

    expect(outcome.run.stats.fetched).toBe(2);
    expect(outcome.run.stats.skippedSeen).toBe(1);
    expect(outcome.run.stats.persistedStrong).toBe(1);
    expect(outcome.run.tokenUsage.byStage.emailSplit?.inputTokens).toBe(1000);
    expect(mockEval).toHaveBeenCalledTimes(1);

    // One triage card with Realtor.com URL merged into alternateUrls.
    const savedListings = await db.select().from(listings).where(eq(listings.huntId, hunt.id));
    expect(savedListings).toHaveLength(1);
    expect(savedListings[0]?.url).toBe('https://www.zillow.com/homedetails/123-main-4b');
    expect(savedListings[0]?.alternateUrls).toEqual([
      'https://www.realtor.com/rentals/123-main-4b',
    ]);

    // Both inbound emails marked processed.
    const emailRows = await db
      .select()
      .from(inboundEmails)
      .where(and(eq(inboundEmails.huntId, hunt.id)));
    expect(emailRows.every((r) => r.status === 'processed' && r.candidatesExtracted === 1)).toBe(
      true,
    );

    // Prune after 31 days -> clears bodies and sets status='pruned'.
    const prunedCount = await pruneOldInboundEmailBodies(db, {
      now: new Date(baseTime.getTime() + 31 * 24 * 60 * 60 * 1000),
    });
    expect(prunedCount).toBe(2);

    const afterPrune = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.huntId, hunt.id));
    expect(
      afterPrune.every(
        (r) =>
          r.status === 'pruned' &&
          r.textBody === null &&
          r.htmlBody === null &&
          r.prunedAt !== null,
      ),
    ).toBe(true);
  });
});
