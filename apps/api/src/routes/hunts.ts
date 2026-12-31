import {
  asc,
  type Database,
  desc,
  eq,
  houseHuntAllowedEmails,
  houseHuntMembers,
  houseHunts,
  ingestionSources,
  listings,
  sql,
  users,
} from '@housing-scout/db';
import {
  synthesizePreferences as defaultSynthesizePreferences,
  hasMaJurisdiction,
  resolveNycBoroughIdsFromCriteria,
  type SynthesizePreferencesFn,
} from '@housing-scout/pipeline';
import {
  ApiErrorEnvelopeSchema,
  CreateHuntRequestSchema,
  compileRenderedPrompt,
  DEFAULT_DIGEST_TIME_LOCAL,
  DEFAULT_TIMEZONE,
  type HuntDetailResponse,
  HuntDetailResponseSchema,
  HuntIdParamsSchema,
  type HuntMatchCounts,
  type HuntRecordDto,
  type HuntRole,
  ListHuntsResponseSchema,
  PreviewPreferencesRequestSchema,
  PreviewPreferencesResponseSchema,
  serializeStructuredCriteriaForRole,
  UpdateHuntCriteriaRequestSchema,
  UpdateHuntCriteriaResponseSchema,
  UpdateHuntPreferencesRequestSchema,
  UpdateHuntPreferencesResponseSchema,
} from '@housing-scout/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { sendApiError } from '../http/errors.js';
import type { createRequireAuth } from '../middleware/auth.js';
import { createRequireHuntRole } from '../middleware/auth.js';

export interface RegisterHuntRoutesOptions {
  db: Database;
  requireAuth: ReturnType<typeof createRequireAuth>;
  synthesizePreferences?: SynthesizePreferencesFn;
}

const EMPTY_MATCH_COUNTS: HuntMatchCounts = {
  total: 0,
  needsReview: 0,
  strong: 0,
  possible: 0,
};

function toHuntRecordDto(row: typeof houseHunts.$inferSelect, role: HuntRole): HuntRecordDto {
  return {
    id: row.id,
    ownerId: row.ownerId,
    name: row.name,
    role,
    structuredCriteria: serializeStructuredCriteriaForRole(row.structuredCriteria, role),
    preferencesDoc: row.preferencesDoc,
    renderedPrompt: row.renderedPrompt,
    timezone: row.timezone,
    digestTimeLocal: row.digestTimeLocal,
    lastDigestSentLocalDate: row.lastDigestSentLocalDate,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function loadHuntDetail(
  db: Database,
  huntId: string,
  callerRole: HuntRole,
): Promise<HuntDetailResponse | null> {
  const [huntRow] = await db.select().from(houseHunts).where(eq(houseHunts.id, huntId)).limit(1);
  if (!huntRow) {
    return null;
  }

  const memberRows = await db
    .select({
      id: houseHuntMembers.id,
      userId: houseHuntMembers.userId,
      name: users.name,
      email: users.email,
      role: houseHuntMembers.role,
      digestSubscribed: houseHuntMembers.digestSubscribed,
      joinedAt: houseHuntMembers.joinedAt,
    })
    .from(houseHuntMembers)
    .innerJoin(users, eq(houseHuntMembers.userId, users.id))
    .where(eq(houseHuntMembers.huntId, huntId))
    .orderBy(asc(houseHuntMembers.joinedAt));

  const sourceRows = await db
    .select({
      id: ingestionSources.id,
      adapterType: ingestionSources.adapterType,
      label: ingestionSources.label,
      enabled: ingestionSources.enabled,
      lastRunAt: ingestionSources.lastRunAt,
      lastStatus: ingestionSources.lastStatus,
      createdAt: ingestionSources.createdAt,
    })
    .from(ingestionSources)
    .where(eq(ingestionSources.huntId, huntId))
    .orderBy(asc(ingestionSources.createdAt));

  const detail: HuntDetailResponse = {
    hunt: toHuntRecordDto(huntRow, callerRole),
    members: memberRows.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.name,
      email: m.email,
      role: m.role,
      digestSubscribed: m.digestSubscribed,
      joinedAt: m.joinedAt.toISOString(),
    })),
    sources: sourceRows.map((s) => ({
      id: s.id,
      adapterType: s.adapterType,
      label: s.label,
      enabled: s.enabled,
      lastRunAt: s.lastRunAt ? s.lastRunAt.toISOString() : null,
      lastStatus: s.lastStatus,
      createdAt: s.createdAt.toISOString(),
    })),
  };

  if (callerRole === 'owner') {
    const allowedRows = await db
      .select()
      .from(houseHuntAllowedEmails)
      .where(eq(houseHuntAllowedEmails.huntId, huntId))
      .orderBy(asc(houseHuntAllowedEmails.createdAt));

    detail.allowedEmails = allowedRows.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      digestSubscribed: row.digestSubscribed,
      invitedByUserId: row.invitedByUserId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  return detail;
}

export function registerHuntRoutes(app: FastifyInstance, options: RegisterHuntRoutesOptions): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { db, requireAuth } = options;
  const runSynthesize =
    options.synthesizePreferences ?? ((input) => defaultSynthesizePreferences(input));

  const requireViewer = createRequireHuntRole(db, 'viewer');
  const requireOwner = createRequireHuntRole(db, 'owner');

  typedApp.route({
    method: 'POST',
    url: '/api/hunts/preview-preferences',
    preValidation: [requireAuth],
    schema: {
      body: PreviewPreferencesRequestSchema,
      response: {
        200: PreviewPreferencesResponseSchema,
        401: ApiErrorEnvelopeSchema,
        503: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      try {
        const result = await runSynthesize({
          structuredCriteria: request.body.structuredCriteria,
          freeFormGoals: request.body.freeFormGoals,
        });
        return reply.code(200).send(result);
      } catch (err) {
        request.log.error({ err }, 'Preferences preview synthesis failed');
        return sendApiError(
          reply,
          503,
          'LLM_UNAVAILABLE',
          'We could not generate your preferences right now. Please try again in a moment.',
          request.id,
        );
      }
    },
  });

  typedApp.route({
    method: 'POST',
    url: '/api/hunts',
    preValidation: [requireAuth],
    schema: {
      body: CreateHuntRequestSchema,
      response: {
        201: HuntDetailResponseSchema,
        401: ApiErrorEnvelopeSchema,
        503: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const user = request.authUser;
      if (!user) {
        return sendApiError(reply, 401, 'UNAUTHORIZED', 'Sign in required.', request.id);
      }

      let preferencesDoc = request.body.preferencesOverride;
      let renderedPrompt: string;

      if (preferencesDoc) {
        renderedPrompt = compileRenderedPrompt(preferencesDoc);
      } else {
        try {
          const synthesized = await runSynthesize({
            structuredCriteria: request.body.structuredCriteria,
            freeFormGoals: request.body.freeFormGoals,
          });
          preferencesDoc = synthesized.preferencesDoc;
          renderedPrompt = synthesized.renderedPrompt;
        } catch (err) {
          request.log.error({ err }, 'Hunt creation preference synthesis failed');
          return sendApiError(
            reply,
            503,
            'LLM_UNAVAILABLE',
            'We could not generate your preferences right now. Please try again in a moment.',
            request.id,
          );
        }
      }

      const finalPreferencesDoc = preferencesDoc;
      const huntId = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(houseHunts)
          .values({
            ownerId: user.id,
            name: request.body.name,
            structuredCriteria: request.body.structuredCriteria,
            preferencesDoc: finalPreferencesDoc,
            renderedPrompt,
            timezone: request.body.timezone ?? DEFAULT_TIMEZONE,
            digestTimeLocal: request.body.digestTimeLocal ?? DEFAULT_DIGEST_TIME_LOCAL,
          })
          .returning({ id: houseHunts.id });

        if (!created) {
          throw new Error('Failed to create house hunt row.');
        }

        await tx.insert(houseHuntMembers).values({
          huntId: created.id,
          userId: user.id,
          role: 'owner',
          digestSubscribed: true,
        });

        const includeNycHousingConnect =
          resolveNycBoroughIdsFromCriteria(request.body.structuredCriteria).length > 0;
        const includeHousingNavigatorMa = hasMaJurisdiction(request.body.structuredCriteria);

        await tx.insert(ingestionSources).values([
          {
            huntId: created.id,
            adapterType: 'lihp',
            label: 'Long Island Housing Partnership (LIHP)',
            config: {},
            enabled: true,
          },
          ...(includeNycHousingConnect
            ? [
                {
                  huntId: created.id,
                  adapterType: 'nyc_housing_connect' as const,
                  label: 'NYC Housing Connect',
                  config: {},
                  enabled: true,
                },
              ]
            : []),
          ...(includeHousingNavigatorMa
            ? [
                {
                  huntId: created.id,
                  adapterType: 'housing_navigator_ma' as const,
                  label: 'Housing Navigator MA',
                  config: {},
                  enabled: true,
                },
              ]
            : []),
          {
            huntId: created.id,
            adapterType: 'manual',
            label: 'Manual Paste & URL Submissions',
            config: {},
            enabled: true,
          },
        ]);

        return created.id;
      });

      const detail = await loadHuntDetail(db, huntId, 'owner');
      if (!detail) {
        throw new Error('Created hunt could not be reloaded.');
      }
      return reply.code(201).send(detail);
    },
  });

  typedApp.route({
    method: 'GET',
    url: '/api/hunts',
    preValidation: [requireAuth],
    schema: {
      response: {
        200: ListHuntsResponseSchema,
        401: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const user = request.authUser;
      if (!user) {
        return sendApiError(reply, 401, 'UNAUTHORIZED', 'Sign in required.', request.id);
      }

      const rows = await db
        .select({
          id: houseHunts.id,
          name: houseHunts.name,
          role: houseHuntMembers.role,
          timezone: houseHunts.timezone,
          digestTimeLocal: houseHunts.digestTimeLocal,
          isActive: houseHunts.isActive,
          createdAt: houseHunts.createdAt,
          updatedAt: houseHunts.updatedAt,
        })
        .from(houseHuntMembers)
        .innerJoin(houseHunts, eq(houseHuntMembers.huntId, houseHunts.id))
        .where(eq(houseHuntMembers.userId, user.id))
        .orderBy(desc(houseHunts.createdAt));

      const countRows = await db
        .select({
          huntId: listings.huntId,
          total: sql<number>`count(*)::int`,
          needsReview: sql<number>`count(*) filter (where ${listings.applicationStatus} = 'new')::int`,
          strong: sql<number>`count(*) filter (where ${listings.judgeTier} = 'strong')::int`,
          possible: sql<number>`count(*) filter (where ${listings.judgeTier} = 'possible')::int`,
        })
        .from(listings)
        .groupBy(listings.huntId);

      const countsByHunt = new Map<string, HuntMatchCounts>();
      for (const row of countRows) {
        countsByHunt.set(row.huntId, {
          total: row.total,
          needsReview: row.needsReview,
          strong: row.strong,
          possible: row.possible,
        });
      }

      return reply.code(200).send({
        hunts: rows.map((row) => ({
          id: row.id,
          name: row.name,
          role: row.role,
          timezone: row.timezone,
          digestTimeLocal: row.digestTimeLocal,
          isActive: row.isActive,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          matchCounts: countsByHunt.get(row.id) ?? EMPTY_MATCH_COUNTS,
        })),
      });
    },
  });

  typedApp.route({
    method: 'GET',
    url: '/api/hunts/:huntId',
    preValidation: [requireAuth],
    preHandler: [requireViewer],
    schema: {
      params: HuntIdParamsSchema,
      response: {
        200: HuntDetailResponseSchema,
        401: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const membership = request.huntMembership;
      if (!membership) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      const detail = await loadHuntDetail(db, request.params.huntId, membership.role);
      if (!detail) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }
      return reply.code(200).send(detail);
    },
  });

  typedApp.route({
    method: 'PATCH',
    url: '/api/hunts/:huntId/criteria',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      body: UpdateHuntCriteriaRequestSchema,
      response: {
        200: UpdateHuntCriteriaResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const [updated] = await db
        .update(houseHunts)
        .set({
          ...(request.body.name !== undefined ? { name: request.body.name } : {}),
          ...(request.body.structuredCriteria !== undefined
            ? { structuredCriteria: request.body.structuredCriteria }
            : {}),
          ...(request.body.timezone !== undefined ? { timezone: request.body.timezone } : {}),
          ...(request.body.digestTimeLocal !== undefined
            ? { digestTimeLocal: request.body.digestTimeLocal }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(houseHunts.id, request.params.huntId))
        .returning();

      if (!updated) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      return reply.code(200).send({
        hunt: toHuntRecordDto(updated, 'owner'),
      });
    },
  });

  typedApp.route({
    method: 'PATCH',
    url: '/api/hunts/:huntId/preferences',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      body: UpdateHuntPreferencesRequestSchema,
      response: {
        200: UpdateHuntPreferencesResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const renderedPrompt = compileRenderedPrompt(request.body);
      const updatedAt = new Date();
      const [updated] = await db
        .update(houseHunts)
        .set({
          preferencesDoc: request.body,
          renderedPrompt,
          updatedAt,
        })
        .where(eq(houseHunts.id, request.params.huntId))
        .returning({ id: houseHunts.id });

      if (!updated) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      return reply.code(200).send({
        preferencesDoc: request.body,
        renderedPrompt,
        updatedAt: updatedAt.toISOString(),
      });
    },
  });
}
