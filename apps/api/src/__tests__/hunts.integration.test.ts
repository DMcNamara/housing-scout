import { randomBytes } from 'node:crypto';
import {
  createDb,
  createPool,
  type Database,
  eq,
  houseHuntAllowedEmails,
  houseHuntMembers,
  houseHunts,
  inArray,
  migrateDatabase,
  sessions,
  users,
} from '@housing-scout/db';
import type { SynthesizePreferencesFn } from '@housing-scout/pipeline';
import {
  compileRenderedPrompt,
  type HouseHuntMemoryDoc,
  type HuntDetailResponse,
  type StructuredCriteria,
} from '@housing-scout/shared';
import { makeSignature } from 'better-auth/crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createAuth, parseBootstrapAdminEmails, promoteAllowedEmailsForUser } from '../auth.js';
import type { EmailMessage, EmailSender } from '../email/sender.js';
import { ensureTestDatabase, resolveTestDatabaseUrl } from './test-db.js';

const testDbUrl = resolveTestDatabaseUrl();
const AUTH_SECRET = 'integration-test-secret-at-least-32-chars';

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

const stubPreferencesDoc: HouseHuntMemoryDoc = {
  narrativeSummary: '70-year-old renter seeking a quiet, step-free 1BR in Nassau County.',
  rules: [
    {
      ruleId: 'hard-elevator',
      category: 'hard_constraint',
      statement: 'Must have an elevator or ground-floor unit.',
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
    {
      ruleId: 'pref-heat-included',
      category: 'strong_preference',
      statement: 'Heat and hot water included in rent.',
      updatedAt: '2026-12-29T12:00:00.000Z',
    },
  ],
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

describe('M3 hunts, RBAC, income redaction & collaborator allowlist integration', () => {
  const pool = createPool(testDbUrl);
  const db: Database = createDb(pool);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const ownerUser = {
    id: `m3-owner-${suffix}`,
    name: 'Alice Owner',
    email: `m3-owner-${suffix}@example.com`,
  };
  const editorUser = {
    id: `m3-editor-${suffix}`,
    name: 'Bob Editor',
    email: `m3-editor-${suffix}@example.com`,
  };
  const viewerUser = {
    id: `m3-viewer-${suffix}`,
    name: 'Carol Viewer',
    email: `m3-viewer-${suffix}@example.com`,
  };
  const outsiderUser = {
    id: `m3-outsider-${suffix}`,
    name: 'Dan Outsider',
    email: `m3-outsider-${suffix}@example.com`,
  };
  const existingHelperUser = {
    id: `m3-existing-${suffix}`,
    name: 'Eve Existing',
    email: `m3-existing-${suffix}@example.com`,
  };
  const pendingGoogleEmail = `m3-pending-${suffix}@example.com`;
  const pendingPromotedUserId = `m3-pending-user-${suffix}`;

  const sentEmails: EmailMessage[] = [];
  const spyEmailSender: EmailSender = {
    async send(message) {
      sentEmails.push(message);
      return { messageId: `msg-${sentEmails.length}` };
    },
  };

  let synthCallCount = 0;
  let lastSynthInput: { structuredCriteria: StructuredCriteria; freeFormGoals: string } | null =
    null;
  const stubSynthesize: SynthesizePreferencesFn = async (input) => {
    synthCallCount += 1;
    lastSynthInput = input;
    return {
      preferencesDoc: stubPreferencesDoc,
      renderedPrompt: compileRenderedPrompt(stubPreferencesDoc),
    };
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

  beforeAll(async () => {
    await ensureTestDatabase(testDbUrl);
    await migrateDatabase(db);
    ownerCookie = await createSessionCookie(db, ownerUser);
    editorCookie = await createSessionCookie(db, editorUser);
    viewerCookie = await createSessionCookie(db, viewerUser);
    outsiderCookie = await createSessionCookie(db, outsiderUser);
    await db
      .insert(users)
      .values({
        id: existingHelperUser.id,
        name: existingHelperUser.name,
        email: existingHelperUser.email,
        emailVerified: true,
      })
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(houseHunts).where(eq(houseHunts.ownerId, ownerUser.id));
    await db
      .delete(users)
      .where(
        inArray(users.id, [
          ownerUser.id,
          editorUser.id,
          viewerUser.id,
          outsiderUser.id,
          existingHelperUser.id,
          pendingPromotedUserId,
        ]),
      );
    await pool.end();
  });

  it('covers preview, create (with lihp+manual sources), RBAC matrix, income redaction, allowlist & digest toggle', async () => {
    const app = await buildApp({
      checkHealth: async () => true,
      auth,
      db,
      emailSender: spyEmailSender,
      synthesizePreferences: stubSynthesize,
      appBaseUrl: 'http://localhost:5173',
    });

    try {
      // 1. Unauthenticated access returns 401
      const unauthList = await app.inject({ method: 'GET', url: '/api/hunts' });
      expect(unauthList.statusCode).toBe(401);
      expect(unauthList.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });

      // 2. Preview preferences calls synthesizer
      const previewRes = await app.inject({
        method: 'POST',
        url: '/api/hunts/preview-preferences',
        headers: { cookie: ownerCookie },
        payload: {
          structuredCriteria: sampleCriteria,
          freeFormGoals: 'Quiet block near LIRR.',
        },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(synthCallCount).toBe(1);
      expect(lastSynthInput?.freeFormGoals).toBe('Quiet block near LIRR.');
      expect(previewRes.json()).toMatchObject({
        preferencesDoc: stubPreferencesDoc,
        renderedPrompt: compileRenderedPrompt(stubPreferencesDoc),
      });

      // 3. Create hunt with preferencesOverride skips redundant LLM call and auto-provisions lihp + manual sources
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/hunts',
        headers: { cookie: ownerCookie },
        payload: {
          name: "Mom's Long Island Search",
          timezone: 'America/New_York',
          digestTimeLocal: '08:30',
          structuredCriteria: sampleCriteria,
          freeFormGoals: 'Quiet block near LIRR.',
          preferencesOverride: stubPreferencesDoc,
        },
      });
      expect(createRes.statusCode).toBe(201);
      expect(synthCallCount).toBe(1);

      const created = createRes.json() as HuntDetailResponse;
      const huntId = created.hunt.id;
      expect(created.hunt.role).toBe('owner');
      expect(created.hunt.structuredCriteria.eligibility.annualGrossIncomeUsd).toBe(42750);
      expect(created.sources.map((s) => s.adapterType).sort()).toEqual(['lihp', 'manual']);
      expect(created.allowedEmails).toEqual([]);
      const ownerMemberId = created.members[0]?.id;
      expect(ownerMemberId).toBeTruthy();

      // 4. Add existing editor & viewer users (joins house_hunt_members immediately)
      const addEditorRes = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: { email: editorUser.email.toUpperCase(), role: 'editor', digestSubscribed: true },
      });
      expect(addEditorRes.statusCode).toBe(201);
      expect(addEditorRes.json()).toMatchObject({
        status: 'added_member',
        member: { email: editorUser.email, role: 'editor', digestSubscribed: true },
      });
      const editorMemberId = addEditorRes.json().member.id as string;

      // Repeat add returns 200 existing_member
      const repeatEditorRes = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: { email: editorUser.email, role: 'viewer' },
      });
      expect(repeatEditorRes.statusCode).toBe(200);
      expect(repeatEditorRes.json()).toMatchObject({ status: 'existing_member' });

      // Add owner email returns 409
      const addOwnerAgain = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: { email: ownerUser.email, role: 'editor' },
      });
      expect(addOwnerAgain.statusCode).toBe(409);

      const addViewerRes = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: { email: viewerUser.email, role: 'viewer', digestSubscribed: true },
      });
      expect(addViewerRes.statusCode).toBe(201);
      const viewerMemberId = addViewerRes.json().member.id as string;

      // 5. Add new Google email -> stored in house_hunt_allowed_emails (upsert on repeat)
      const allowlistRes = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: { email: `  ${pendingGoogleEmail.toUpperCase()}  `, role: 'viewer' },
      });
      expect(allowlistRes.statusCode).toBe(201);
      expect(allowlistRes.json()).toMatchObject({
        status: 'allowlisted',
        allowedEmail: { email: pendingGoogleEmail, role: 'viewer', digestSubscribed: true },
      });
      const pendingAllowlistId = allowlistRes.json().allowedEmail.id as string;

      const upsertAllowlistRes = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: { email: pendingGoogleEmail, role: 'editor', digestSubscribed: false },
      });
      expect(upsertAllowlistRes.statusCode).toBe(201);
      expect(upsertAllowlistRes.json()).toMatchObject({
        status: 'allowlisted',
        allowedEmail: {
          id: pendingAllowlistId,
          email: pendingGoogleEmail,
          role: 'editor',
          digestSubscribed: false,
        },
      });

      // 6. GET /api/hunts lists only hunts the caller belongs to
      const ownerHunts = await app.inject({
        method: 'GET',
        url: '/api/hunts',
        headers: { cookie: ownerCookie },
      });
      expect(ownerHunts.statusCode).toBe(200);
      expect(ownerHunts.json().hunts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: huntId,
            role: 'owner',
            matchCounts: { total: 0, needsReview: 0, strong: 0, possible: 0 },
          }),
        ]),
      );

      const outsiderHunts = await app.inject({
        method: 'GET',
        url: '/api/hunts',
        headers: { cookie: outsiderCookie },
      });
      expect(outsiderHunts.json().hunts).toEqual([]);

      // 7. RBAC & income redaction on GET /api/hunts/:huntId
      const outsiderGet = await app.inject({
        method: 'GET',
        url: `/api/hunts/${huntId}`,
        headers: { cookie: outsiderCookie },
      });
      expect(outsiderGet.statusCode).toBe(404);
      expect(outsiderGet.json()).toMatchObject({ error: { code: 'HUNT_NOT_FOUND' } });

      for (const cookie of [editorCookie, viewerCookie]) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/hunts/${huntId}`,
          headers: { cookie },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as HuntDetailResponse;
        expect('annualGrossIncomeUsd' in body.hunt.structuredCriteria.eligibility).toBe(false);
        expect(res.body).not.toContain('42750');
        expect(body.allowedEmails).toBeUndefined();
      }

      const ownerGet = await app.inject({
        method: 'GET',
        url: `/api/hunts/${huntId}`,
        headers: { cookie: ownerCookie },
      });
      expect(ownerGet.statusCode).toBe(200);
      const ownerBody = ownerGet.json() as HuntDetailResponse;
      expect(ownerBody.hunt.structuredCriteria.eligibility.annualGrossIncomeUsd).toBe(42750);
      expect(ownerBody.allowedEmails).toHaveLength(1);

      // 8. Editor & viewer blocked from owner-only mutations
      for (const cookie of [editorCookie, viewerCookie]) {
        const criteriaPatch = await app.inject({
          method: 'PATCH',
          url: `/api/hunts/${huntId}/criteria`,
          headers: { cookie },
          payload: { name: 'Hacked' },
        });
        expect(criteriaPatch.statusCode).toBe(403);

        const prefsPatch = await app.inject({
          method: 'PATCH',
          url: `/api/hunts/${huntId}/preferences`,
          headers: { cookie },
          payload: stubPreferencesDoc,
        });
        expect(prefsPatch.statusCode).toBe(403);

        const memberPost = await app.inject({
          method: 'POST',
          url: `/api/hunts/${huntId}/members`,
          headers: { cookie },
          payload: { email: 'someone@example.com', role: 'viewer' },
        });
        expect(memberPost.statusCode).toBe(403);

        const memberDel = await app.inject({
          method: 'DELETE',
          url: `/api/hunts/${huntId}/members/${editorMemberId}`,
          headers: { cookie },
        });
        expect(memberDel.statusCode).toBe(403);
      }

      // 9. Self-service digestSubscribed toggle works for viewer & editor; role/other member denied
      const viewerToggleSelf = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/members/${viewerMemberId}`,
        headers: { cookie: viewerCookie },
        payload: { digestSubscribed: false },
      });
      expect(viewerToggleSelf.statusCode).toBe(200);
      expect(viewerToggleSelf.json()).toMatchObject({
        kind: 'member',
        member: { id: viewerMemberId, digestSubscribed: false },
      });

      const viewerPromoteSelf = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/members/${viewerMemberId}`,
        headers: { cookie: viewerCookie },
        payload: { role: 'editor' },
      });
      expect(viewerPromoteSelf.statusCode).toBe(403);

      const viewerToggleOther = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/members/${editorMemberId}`,
        headers: { cookie: viewerCookie },
        payload: { digestSubscribed: false },
      });
      expect(viewerToggleOther.statusCode).toBe(403);

      // 10. Owner updates criteria, preferences (rejecting >40 rules & duplicate ruleIds), and member role
      const updatedCriteriaRes = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/criteria`,
        headers: { cookie: ownerCookie },
        payload: { digestTimeLocal: '09:15' },
      });
      expect(updatedCriteriaRes.statusCode).toBe(200);
      expect(updatedCriteriaRes.json().hunt.digestTimeLocal).toBe('09:15');

      const badPrefsRes = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/preferences`,
        headers: { cookie: ownerCookie },
        payload: {
          narrativeSummary: 'Too many rules',
          rules: Array.from({ length: 41 }, (_, i) => ({
            ruleId: `r-${i}`,
            category: 'soft_signal',
            statement: `Rule ${i}`,
            updatedAt: '2026-12-29T12:00:00.000Z',
          })),
        },
      });
      expect(badPrefsRes.statusCode).toBe(400);
      expect(badPrefsRes.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

      const updatedDoc: HouseHuntMemoryDoc = {
        narrativeSummary: 'Updated summary for senior 1BR search.',
        rules: [
          ...stubPreferencesDoc.rules,
          {
            ruleId: 'soft-natural-light',
            category: 'soft_signal',
            statement: 'Bright apartment with good natural light.',
            updatedAt: '2026-12-29T13:00:00.000Z',
          },
        ],
      };
      const prefsRes = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/preferences`,
        headers: { cookie: ownerCookie },
        payload: updatedDoc,
      });
      expect(prefsRes.statusCode).toBe(200);
      expect(prefsRes.json().renderedPrompt).toBe(compileRenderedPrompt(updatedDoc));

      // Owner cannot remove or change owner role
      const ownerDemote = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/members/${ownerMemberId}`,
        headers: { cookie: ownerCookie },
        payload: { role: 'editor' },
      });
      expect(ownerDemote.statusCode).toBe(400);

      const ownerDeleteSelf = await app.inject({
        method: 'DELETE',
        url: `/api/hunts/${huntId}/members/${ownerMemberId}`,
        headers: { cookie: ownerCookie },
      });
      expect(ownerDeleteSelf.statusCode).toBe(400);

      // Owner can update & remove editor member
      const ownerDemoteEditor = await app.inject({
        method: 'PATCH',
        url: `/api/hunts/${huntId}/members/${editorMemberId}`,
        headers: { cookie: ownerCookie },
        payload: { role: 'viewer' },
      });
      expect(ownerDemoteEditor.statusCode).toBe(200);
      expect(ownerDemoteEditor.json().member.role).toBe('viewer');

      const ownerDeleteEditor = await app.inject({
        method: 'DELETE',
        url: `/api/hunts/${huntId}/members/${editorMemberId}`,
        headers: { cookie: ownerCookie },
      });
      expect(ownerDeleteEditor.statusCode).toBe(200);
      expect(ownerDeleteEditor.json()).toEqual({
        deleted: true,
        id: editorMemberId,
        kind: 'member',
      });

      // Promoting the pending allowlist row moves them into house_hunt_members
      await db.insert(users).values({
        id: pendingPromotedUserId,
        name: 'Frank Pending',
        email: pendingGoogleEmail,
        emailVerified: true,
      });
      const promotedCount = await promoteAllowedEmailsForUser(
        db,
        pendingPromotedUserId,
        pendingGoogleEmail,
      );
      expect(promotedCount).toBe(1);

      const [promotedMember] = await db
        .select()
        .from(houseHuntMembers)
        .where(eq(houseHuntMembers.userId, pendingPromotedUserId));
      expect(promotedMember?.huntId).toBe(huntId);
      expect(promotedMember?.role).toBe('editor');
      expect(promotedMember?.digestSubscribed).toBe(false);

      const remainingAllowlist = await db
        .select()
        .from(houseHuntAllowedEmails)
        .where(eq(houseHuntAllowedEmails.huntId, huntId));
      expect(remainingAllowlist).toHaveLength(0);

      // Owner can delete a pending allowlist entry too
      const addTempAllow = await app.inject({
        method: 'POST',
        url: `/api/hunts/${huntId}/members`,
        headers: { cookie: ownerCookie },
        payload: {
          email: `temp-${suffix}@example.com`,
          role: 'viewer',
          sendNotificationEmail: false,
        },
      });
      expect(addTempAllow.statusCode).toBe(201);
      const tempAllowId = addTempAllow.json().allowedEmail.id as string;

      const deleteTempAllow = await app.inject({
        method: 'DELETE',
        url: `/api/hunts/${huntId}/members/${tempAllowId}`,
        headers: { cookie: ownerCookie },
      });
      expect(deleteTempAllow.statusCode).toBe(200);
      expect(deleteTempAllow.json()).toEqual({
        deleted: true,
        id: tempAllowId,
        kind: 'allowed_email',
      });

      // Creating a Queens hunt auto-provisions nyc_housing_connect alongside lihp and manual.
      const nycCreateRes = await app.inject({
        method: 'POST',
        url: '/api/hunts',
        headers: { cookie: ownerCookie },
        payload: {
          name: "Mom's Queens & Brooklyn Search",
          timezone: 'America/New_York',
          digestTimeLocal: '08:30',
          structuredCriteria: {
            ...sampleCriteria,
            jurisdictions: [{ state: 'NY', countyOrBorough: 'Queens' }],
          },
          freeFormGoals: 'Near subway with elevator.',
          preferencesOverride: stubPreferencesDoc,
        },
      });
      expect(nycCreateRes.statusCode).toBe(201);
      const nycCreated = nycCreateRes.json() as HuntDetailResponse;
      expect(nycCreated.sources.map((s) => s.adapterType).sort()).toEqual([
        'lihp',
        'manual',
        'nyc_housing_connect',
      ]);
      await db.delete(houseHunts).where(eq(houseHunts.id, nycCreated.hunt.id));

      // Creating a Boston / MA hunt auto-provisions housing_navigator_ma alongside lihp and manual.
      const maCreateRes = await app.inject({
        method: 'POST',
        url: '/api/hunts',
        headers: { cookie: ownerCookie },
        payload: {
          name: "Mom's Greater Boston Search",
          timezone: 'America/New_York',
          digestTimeLocal: '08:30',
          structuredCriteria: {
            ...sampleCriteria,
            jurisdictions: [{ state: 'MA', countyOrBorough: 'Greater Boston' }],
          },
          freeFormGoals: 'Near T station with elevator.',
          preferencesOverride: stubPreferencesDoc,
        },
      });
      expect(maCreateRes.statusCode).toBe(201);
      const maCreated = maCreateRes.json() as HuntDetailResponse;
      expect(maCreated.sources.map((s) => s.adapterType).sort()).toEqual([
        'housing_navigator_ma',
        'lihp',
        'manual',
      ]);
      await db.delete(houseHunts).where(eq(houseHunts.id, maCreated.hunt.id));
    } finally {
      await app.close();
    }
  });
});
