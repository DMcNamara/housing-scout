import {
  and,
  count,
  type Database,
  desc,
  eq,
  gte,
  houseHuntMembers,
  houseHunts,
  ingestionSources,
  isNull,
  listingFeedback,
  listings,
  lt,
  ne,
  or,
  pipelineRuns,
  type SQL,
  seenListings,
  sql,
  users,
} from '@housing-scout/db';
import {
  ApiErrorEnvelopeSchema,
  ExtractedFeaturesSchema,
  HuntIdParamsSchema,
  ListSeenListingsQuerySchema,
  ListSeenListingsResponseSchema,
  MERGED_CROSS_SOURCE_REASON,
  OPS_RECENT_FEEDBACK_LIMIT,
  OpsSummaryQuerySchema,
  type OpsSummaryResponse,
  OpsSummaryResponseSchema,
  type SeenDisposition,
  type SeenListingOutcome,
  startOfRecentLocalDays,
} from '@housing-scout/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { sendApiError } from '../http/errors.js';
import { type createRequireAuth, createRequireHuntRole } from '../middleware/auth.js';
import { computeTabCounts } from './listings.js';
import { normalizeStats } from './ops.js';

const SUMMARY_WINDOW_DAYS = 30;

export interface RegisterOpsMonitoringRoutesOptions {
  db: Database;
  requireAuth: ReturnType<typeof createRequireAuth>;
}

const notMerged = or(
  isNull(seenListings.rejectReason),
  ne(seenListings.rejectReason, MERGED_CROSS_SOURCE_REASON),
);

function toOutcome(disposition: SeenDisposition, rejectReason: string | null): SeenListingOutcome {
  if (rejectReason === MERGED_CROSS_SOURCE_REASON) return 'merged';
  return disposition === 'matched' ? 'saved' : disposition;
}

async function summarizeRuns(
  db: Database,
  huntId: string,
  since: Date | null,
): Promise<OpsSummaryResponse['runs']> {
  const rows = await db
    .select({
      trigger: pipelineRuns.trigger,
      startedAt: pipelineRuns.startedAt,
      stats: pipelineRuns.stats,
      errorCount: sql<number>`jsonb_array_length(${pipelineRuns.errors})`,
    })
    .from(pipelineRuns)
    .where(
      and(eq(pipelineRuns.huntId, huntId), since ? gte(pipelineRuns.startedAt, since) : undefined),
    )
    .orderBy(desc(pipelineRuns.startedAt));

  const totals = {
    total: rows.length,
    scheduled: 0,
    manual: 0,
    withErrors: 0,
    lastStartedAt: rows[0]?.startedAt.toISOString() ?? null,
    fetched: 0,
    skippedSeen: 0,
    extracted: 0,
    rejectedHardFilter: 0,
    rejectedJudge: 0,
    saved: 0,
    withoutBreakdown: 0,
  };
  const byCode = new Map<string, number>();

  for (const row of rows) {
    const stats = normalizeStats(row.stats);
    totals[row.trigger] += 1;
    if (row.errorCount > 0) totals.withErrors += 1;
    totals.fetched += stats.fetched;
    totals.skippedSeen += stats.skippedSeen;
    totals.extracted += stats.extracted;
    totals.rejectedHardFilter += stats.rejectedHardFilter;
    totals.rejectedJudge += stats.rejectedJudge ?? 0;
    totals.saved += stats.persistedStrong + stats.persistedPossible + (stats.persistedWeak ?? 0);
    if (!stats.rejectionsByCode) {
      totals.withoutBreakdown += 1;
      continue;
    }
    for (const [code, value] of Object.entries(stats.rejectionsByCode)) {
      byCode.set(code, (byCode.get(code) ?? 0) + value);
    }
  }

  return {
    ...totals,
    rejectionsByCode: [...byCode]
      .map(([code, value]) => ({ code, count: value }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)),
  };
}

async function summarizeFeedback(
  db: Database,
  huntId: string,
  since: Date | null,
): Promise<OpsSummaryResponse['feedback']> {
  const where = and(
    eq(listingFeedback.huntId, huntId),
    since ? gte(listingFeedback.createdAt, since) : undefined,
  );
  const countWhere = (condition: SQL) => sql<number>`count(*) filter (where ${condition})::int`;

  const [[totals], recent] = await Promise.all([
    db
      .select({
        total: count(),
        web: countWhere(eq(listingFeedback.source, 'web')),
        emailLink: countWhere(eq(listingFeedback.source, 'email_link')),
        interested: countWhere(eq(listingFeedback.rating, 'interested')),
        maybe: countWhere(eq(listingFeedback.rating, 'maybe')),
        notAFit: countWhere(eq(listingFeedback.rating, 'not_a_fit')),
        listingGone: countWhere(eq(listingFeedback.reportFlag, 'listing_gone')),
        badData: countWhere(eq(listingFeedback.reportFlag, 'bad_data')),
        scamSuspected: countWhere(eq(listingFeedback.reportFlag, 'scam_suspected')),
      })
      .from(listingFeedback)
      .where(where),
    db
      .select({
        id: listingFeedback.id,
        createdAt: listingFeedback.createdAt,
        userName: users.name,
        source: listingFeedback.source,
        listingId: listingFeedback.listingId,
        listingTitle: listings.title,
        rating: listingFeedback.rating,
        reportFlag: listingFeedback.reportFlag,
        commentText: listingFeedback.commentText,
      })
      .from(listingFeedback)
      .innerJoin(listings, eq(listingFeedback.listingId, listings.id))
      .leftJoin(users, eq(listingFeedback.userId, users.id))
      .where(where)
      .orderBy(desc(listingFeedback.createdAt), desc(listingFeedback.id))
      .limit(OPS_RECENT_FEEDBACK_LIMIT),
  ]);

  return {
    total: totals?.total ?? 0,
    bySource: { web: totals?.web ?? 0, email_link: totals?.emailLink ?? 0 },
    byRating: {
      interested: totals?.interested ?? 0,
      maybe: totals?.maybe ?? 0,
      not_a_fit: totals?.notAFit ?? 0,
    },
    byReportFlag: {
      listing_gone: totals?.listingGone ?? 0,
      bad_data: totals?.badData ?? 0,
      scam_suspected: totals?.scamSuspected ?? 0,
    },
    recent: recent.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
  };
}

/** Read-only, owner-only monitoring endpoints (specs/11). */
export function registerOpsMonitoringRoutes(
  app: FastifyInstance,
  options: RegisterOpsMonitoringRoutesOptions,
): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { db, requireAuth } = options;
  const requireOwner = createRequireHuntRole(db, 'owner');

  typedApp.route({
    method: 'GET',
    url: '/api/hunts/:huntId/ops/summary',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      querystring: OpsSummaryQuerySchema,
      response: {
        200: OpsSummaryResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId } = request.params;
      const { window } = request.query;

      const [hunt] = await db
        .select({
          timezone: houseHunts.timezone,
          lastDigestSentLocalDate: houseHunts.lastDigestSentLocalDate,
        })
        .from(houseHunts)
        .where(eq(houseHunts.id, huntId))
        .limit(1);
      if (!hunt) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      const since =
        window === '30d' ? startOfRecentLocalDays(SUMMARY_WINDOW_DAYS, hunt.timezone) : null;

      const [runs, feedback, tabCounts, [tracked], [subscribers]] = await Promise.all([
        summarizeRuns(db, huntId, since),
        summarizeFeedback(db, huntId, since),
        computeTabCounts(db, huntId),
        db
          .select({ value: count() })
          .from(seenListings)
          .where(and(eq(seenListings.huntId, huntId), notMerged)),
        db
          .select({ value: count() })
          .from(houseHuntMembers)
          .where(
            and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.digestSubscribed, true)),
          ),
      ]);

      return reply.code(200).send({
        window,
        runs,
        listings: { tracked: tracked?.value ?? 0, tabCounts },
        digest: {
          lastSentLocalDate: hunt.lastDigestSentLocalDate,
          subscriberCount: subscribers?.value ?? 0,
        },
        feedback,
      });
    },
  });

  typedApp.route({
    method: 'GET',
    url: '/api/hunts/:huntId/ops/seen-listings',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      querystring: ListSeenListingsQuerySchema,
      response: {
        200: ListSeenListingsResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId } = request.params;
      const { outcome, sourceId, cursor, limit } = request.query;

      const conditions = [eq(seenListings.huntId, huntId)];
      if (sourceId) conditions.push(eq(seenListings.sourceId, sourceId));
      // Order by the immutable uuidv7 id: last_seen_at moves on every run and would shift pages.
      if (cursor) conditions.push(lt(seenListings.id, cursor));

      const rows = await db
        .select({
          id: seenListings.id,
          sourceId: seenListings.sourceId,
          sourceLabel: ingestionSources.label,
          title: seenListings.title,
          url: seenListings.url,
          disposition: seenListings.disposition,
          rejectReason: seenListings.rejectReason,
          judgeScore: seenListings.judgeScore,
          judgeSummary: seenListings.judgeSummary,
          extractedFeatures: seenListings.extractedFeatures,
          listingId: listings.id,
          applicationStatus: listings.applicationStatus,
          firstSeenAt: seenListings.firstSeenAt,
          lastSeenAt: seenListings.lastSeenAt,
        })
        .from(seenListings)
        .innerJoin(ingestionSources, eq(seenListings.sourceId, ingestionSources.id))
        .leftJoin(listings, eq(listings.seenListingId, seenListings.id))
        .where(and(...conditions, outcomeCondition(outcome)))
        .orderBy(desc(seenListings.id))
        .limit(limit + 1);

      const pageRows = rows.slice(0, limit);
      return reply.code(200).send({
        items: pageRows.map(({ disposition, ...row }) => {
          const features = ExtractedFeaturesSchema.safeParse(row.extractedFeatures);
          return {
            ...row,
            outcome: toOutcome(disposition, row.rejectReason),
            // One snapshot written under an older schema must not fail the whole page.
            extractedFeatures: features.success ? features.data : null,
            firstSeenAt: row.firstSeenAt.toISOString(),
            lastSeenAt: row.lastSeenAt.toISOString(),
          };
        }),
        nextCursor: rows.length > limit ? (pageRows.at(-1)?.id ?? null) : null,
      });
    },
  });
}

function outcomeCondition(
  outcome: 'saved' | 'rejected_hard_filter' | 'rejected_judge' | 'merged' | undefined,
): SQL | undefined {
  switch (outcome) {
    case undefined:
      return undefined;
    case 'merged':
      return eq(seenListings.rejectReason, MERGED_CROSS_SOURCE_REASON);
    case 'saved':
      return and(eq(seenListings.disposition, 'matched'), notMerged);
    default:
      return eq(seenListings.disposition, outcome);
  }
}
