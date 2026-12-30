import {
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntAllowedEmails,
  houseHuntMembers,
  houseHunts,
  migrateDatabase,
  users,
} from '@housing-scout/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import {
  checkEmailAllowed,
  createAuth,
  parseBootstrapAdminEmails,
  promoteAllowedEmailsForUser,
} from '../auth.js';
import { SmtpMailpitEmailSender } from '../email/sender.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const testDbUrl = resolveTestDatabaseUrl();
const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8025';
const SMTP_HOST = process.env.SMTP_HOST ?? 'localhost';
const SMTP_PORT = Number(process.env.SMTP_PORT ?? 1025);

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

describe('M2 auth allowlist, /api/me & Mailpit EmailSender', () => {
  const pool = createPool(testDbUrl);
  const db: Database = createDb(pool);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const ownerEmail = `owner-${suffix}@example.com`;
  const strangerEmail = `stranger-${suffix}@example.com`;
  const allowedEmail = `helper-${suffix}@example.com`;
  const bootstrapAdmins = parseBootstrapAdminEmails(ownerEmail.toUpperCase());

  const auth = createAuth({
    db,
    baseURL: 'http://localhost:3000',
    secret: 'integration-test-secret-at-least-32-chars',
    googleClientId: 'test-client-id',
    googleClientSecret: 'test-client-secret',
    bootstrapAdminEmails: bootstrapAdmins,
  });

  beforeAll(async () => {
    await ensureTestDatabase(testDbUrl);
    await migrateDatabase(db);
  });

  afterAll(async () => {
    await db.delete(houseHunts).where(eq(houseHunts.ownerId, `owner-id-${suffix}`));
    await db.delete(users).where(eq(users.id, `owner-id-${suffix}`));
    await db.delete(users).where(eq(users.id, `helper-id-${suffix}`));
    await db.delete(users).where(eq(users.email, strangerEmail));
    await pool.end();
  });

  it('enforces closed allowlist via Better Auth databaseHooks and promotes allowlisted emails', async () => {
    // 1. Unlisted stranger is denied
    expect(await checkEmailAllowed(db, bootstrapAdmins, strangerEmail)).toBe(false);

    // 2. Better Auth databaseHooks.user.create.before blocks unlisted user creation with INVITE_REQUIRED
    const beforeHook = auth.options.databaseHooks?.user?.create?.before;
    expect(beforeHook).toBeDefined();
    await expect(
      beforeHook?.({
        id: `stranger-id-${suffix}`,
        name: 'Stranger',
        email: strangerEmail,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      body: { code: 'INVITE_REQUIRED' },
    });

    const [strangerRow] = await db.select().from(users).where(eq(users.email, strangerEmail));
    expect(strangerRow).toBeUndefined();

    // 3. BOOTSTRAP_ADMIN_EMAILS allows owner creation (case-insensitive normalization)
    expect(await checkEmailAllowed(db, bootstrapAdmins, `  ${ownerEmail.toUpperCase()}  `)).toBe(
      true,
    );

    const ownerUserId = `owner-id-${suffix}`;
    await db.insert(users).values({
      id: ownerUserId,
      name: 'Owner',
      email: ownerEmail,
      emailVerified: true,
    });

    const [hunt] = await db
      .insert(houseHunts)
      .values({
        ownerId: ownerUserId,
        name: 'M2 Allowlist Test Hunt',
        structuredCriteria: sampleCriteria,
        preferencesDoc: { narrativeSummary: 'Quiet 1BR', rules: [] },
        renderedPrompt: '## Renter Summary\nQuiet 1BR',
      })
      .returning();
    expect(hunt).toBeDefined();
    if (!hunt) {
      throw new Error('Expected hunt row to be returned');
    }

    await db.insert(houseHuntAllowedEmails).values({
      huntId: hunt.id,
      email: allowedEmail.toUpperCase(),
      role: 'editor',
      digestSubscribed: true,
      invitedByUserId: ownerUserId,
    });

    // 4. Allowlisted email passes admission and is promoted to house_hunt_members
    expect(await checkEmailAllowed(db, bootstrapAdmins, allowedEmail)).toBe(true);

    const helperUserId = `helper-id-${suffix}`;
    await db.insert(users).values({
      id: helperUserId,
      name: 'Helper',
      email: allowedEmail,
      emailVerified: true,
    });

    const promoted = await promoteAllowedEmailsForUser(db, helperUserId, allowedEmail);
    expect(promoted).toBe(1);

    const [member] = await db
      .select()
      .from(houseHuntMembers)
      .where(eq(houseHuntMembers.userId, helperUserId));
    expect(member?.huntId).toBe(hunt.id);
    expect(member?.role).toBe('editor');

    const remainingAllowlist = await db
      .select()
      .from(houseHuntAllowedEmails)
      .where(eq(houseHuntAllowedEmails.huntId, hunt.id));
    expect(remainingAllowlist).toHaveLength(0);

    // 5. /api/me returns 401 when unauthenticated
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
    });
    try {
      const meRes = await app.inject({ method: 'GET', url: '/api/me' });
      expect(meRes.statusCode).toBe(401);
      expect(meRes.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    } finally {
      await app.close();
    }
  });

  it('delivers outbound email via SmtpMailpitEmailSender and verifies receipt in Mailpit', async () => {
    const sender = new SmtpMailpitEmailSender({ host: SMTP_HOST, port: SMTP_PORT });
    const subject = `Housing Scout M2 Smoke Test ${suffix}`;
    const result = await sender.send({
      to: `senior-${suffix}@example.com`,
      subject,
      html: '<p>Your daily matches are ready.</p>',
      text: 'Your daily matches are ready.',
    });
    expect(result.messageId).toBeTruthy();

    const apiRes = await fetch(`${MAILPIT_API_URL}/api/v1/messages`);
    expect(apiRes.ok).toBe(true);
    const data = (await apiRes.json()) as {
      messages: Array<{ Subject: string }>;
    };
    expect(data.messages.some((m) => m.Subject === subject)).toBe(true);
  });
});
