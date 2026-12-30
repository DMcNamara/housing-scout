import { createHash } from 'node:crypto';
import {
  and,
  asc,
  type Database,
  desc,
  eq,
  houseHunts,
  inArray,
  ingestionSources,
  listingFeedback,
  listings,
  pipelineRuns,
  seenListings,
  sql,
  users,
} from '@housing-scout/db';
import {
  CandidateEvaluationError,
  checkMonthlyLlmBudget,
  evaluateCandidate as defaultEvaluateCandidate,
  fetchSafeListingUrl as defaultFetchSafeListingUrl,
  detectListingLocation,
  LlmBudgetExceededError,
  loadHudLimitsForLocation,
  ManualFetchError,
  SsrfBlockedError,
  truncateUtf8Bytes,
  validateManualFetchUrl,
} from '@housing-scout/pipeline';
import {
  APPLICATION_STATUSES,
  ApiErrorEnvelopeSchema,
  type ApplicationStatus,
  CreateListingFeedbackRequestSchema,
  CreateListingFeedbackResponseSchema,
  HuntIdParamsSchema,
  HuntListingParamsSchema,
  isValidCalendarDate,
  JUDGE_REJECTED_CODE,
  type ListingCardDto,
  type ListingFeedbackDto,
  type ListingTabCounts,
  type ListingTriageTab,
  ListListingsQuerySchema,
  ListListingsResponseSchema,
  localDeadlineToUtcDate,
  ManualListingRequestSchema,
  ManualListingResponseSchema,
  type PipelineRunStatsDto,
  UpdateListingStatusRequestSchema,
  UpdateListingStatusResponseSchema,
} from '@housing-scout/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendApiError } from '../http/errors.js';
import { type createRequireAuth, createRequireHuntRole } from '../middleware/auth.js';
import { resolveNextStatusFromFeedback } from './listing-status.js';

export interface RegisterListingRoutesOptions {
  db: Database;
  requireAuth: ReturnType<typeof createRequireAuth>;
  evaluateCandidate?: typeof defaultEvaluateCandidate;
  fetchListingUrl?: typeof defaultFetchSafeListingUrl;
}

const TAB_TO_STATUSES: Record<ListingTriageTab, readonly ApplicationStatus[]> = {
  needs_review: ['new'],
  interested: ['interested', 'reviewing'],
  applied_waitlisted: ['applied', 'waitlisted'],
  passed: ['passed', 'unavailable'],
};

const ADAPTER_LABEL_FALLBACK: Record<string, string> = {
  manual: 'Manual Paste & URL Submissions',
  lihp: 'Long Island Housing Partnership (LIHP)',
  inbound_email: 'Forwarded Email Alerts',
  nys_housing: 'NY Housing Search',
  nyc_housing_connect: 'NYC Housing Connect',
  housing_navigator_ma: 'Housing Navigator MA',
};

const ScoreCursorSchema = z.object({
  v: z.literal(1),
  mode: z.literal('score'),
  score: z.number().int().min(0).max(100),
  id: z.string().uuid(),
});

const AppliedCursorSchema = z.object({
  v: z.literal(1),
  mode: z.literal('applied'),
  nowIso: z.string().datetime(),
  upcoming: z.boolean(),
  deadlineIso: z.string().datetime().nullable(),
  score: z.number().int().min(0).max(100),
  id: z.string().uuid(),
});

const ListingCursorSchema = z.discriminatedUnion('mode', [ScoreCursorSchema, AppliedCursorSchema]);
type ListingCursor = z.infer<typeof ListingCursorSchema>;

function encodeCursor(cursor: ListingCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ListingCursor | null {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = ListingCursorSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function canonicalizeUrlForDedup(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = '';
  const keysToDelete: string[] = [];
  url.searchParams.forEach((_val, key) => {
    if (key.toLowerCase().startsWith('utm_')) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.toString();
}

function normalizeTextForHash(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function deriveTitleFromRawText(rawText: string): string {
  const firstLine = rawText
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return 'Manual Listing Submission';
  return firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}…` : firstLine;
}

function mergeForcePersistCons(
  existingCons: string[],
  failures: Array<{ ruleCode: string; reason: string }>,
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const item of [
    ...failures.map((f) => `Warning (${f.ruleCode}): ${f.reason}`),
    ...existingCons,
  ]) {
    const cleaned = item.trim();
    const key = cleaned.toLowerCase();
    if (cleaned && !seen.has(key)) {
      seen.add(key);
      merged.push(cleaned);
    }
    if (merged.length >= 5) break;
  }
  return merged;
}

export async function computeTabCounts(db: Database, huntId: string): Promise<ListingTabCounts> {
  const [row] = await db
    .select({
      needsReview: sql<number>`count(*) filter (where ${listings.applicationStatus} = 'new')::int`,
      interested: sql<number>`count(*) filter (where ${listings.applicationStatus} in ('interested', 'reviewing'))::int`,
      appliedWaitlisted: sql<number>`count(*) filter (where ${listings.applicationStatus} in ('applied', 'waitlisted'))::int`,
      passed: sql<number>`count(*) filter (where ${listings.applicationStatus} in ('passed', 'unavailable'))::int`,
    })
    .from(listings)
    .where(eq(listings.huntId, huntId));

  return {
    needsReview: row?.needsReview ?? 0,
    interested: row?.interested ?? 0,
    appliedWaitlisted: row?.appliedWaitlisted ?? 0,
    passed: row?.passed ?? 0,
  };
}

type ListingRowWithSource = typeof listings.$inferSelect & {
  sourceLabel: string | null;
};

async function hydrateListingCards(
  db: Database,
  huntId: string,
  rows: ListingRowWithSource[],
): Promise<ListingCardDto[]> {
  if (rows.length === 0) {
    return [];
  }

  const listingIds = rows.map((r) => r.id);
  const feedbackRows = await db
    .select({
      id: listingFeedback.id,
      listingId: listingFeedback.listingId,
      userId: listingFeedback.userId,
      userName: users.name,
      rating: listingFeedback.rating,
      reportFlag: listingFeedback.reportFlag,
      commentText: listingFeedback.commentText,
      source: listingFeedback.source,
      createdAt: listingFeedback.createdAt,
    })
    .from(listingFeedback)
    .leftJoin(users, eq(listingFeedback.userId, users.id))
    .where(and(eq(listingFeedback.huntId, huntId), inArray(listingFeedback.listingId, listingIds)))
    .orderBy(desc(listingFeedback.createdAt), desc(listingFeedback.id));

  const feedbackByListing = new Map<string, ListingFeedbackDto[]>();
  for (const fb of feedbackRows) {
    const list = feedbackByListing.get(fb.listingId) ?? [];
    list.push({
      id: fb.id,
      userId: fb.userId,
      userName: fb.userName ?? 'Former Member',
      rating: fb.rating,
      reportFlag: fb.reportFlag,
      commentText: fb.commentText,
      source: fb.source,
      createdAt: fb.createdAt.toISOString(),
    });
    feedbackByListing.set(fb.listingId, list);
  }

  return rows.map((row) => ({
    id: row.id,
    huntId: row.huntId,
    seenListingId: row.seenListingId,
    sourceType: row.sourceType,
    sourceLabel: row.sourceLabel ?? ADAPTER_LABEL_FALLBACK[row.sourceType] ?? row.sourceType,
    url: row.url,
    alternateUrls: row.alternateUrls,
    title: row.title,
    address: row.address,
    municipality: row.municipality,
    state: row.state,
    postalCode: row.postalCode,
    extractedFeatures: row.extractedFeatures,
    judgeScore: row.judgeScore,
    judgeTier: row.judgeTier,
    judgeSummary: row.judgeSummary,
    judgePros: row.judgePros,
    judgeCons: row.judgeCons,
    verifyWithLandlord: row.verifyWithLandlord,
    applicationStatus: row.applicationStatus,
    applicationDeadline: row.applicationDeadline ? row.applicationDeadline.toISOString() : null,
    notifiedAt: row.notifiedAt ? row.notifiedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    feedback: feedbackByListing.get(row.id) ?? [],
  }));
}

async function loadSingleListingCard(
  db: Database,
  huntId: string,
  listingId: string,
): Promise<ListingCardDto | null> {
  const [row] = await db
    .select({
      id: listings.id,
      huntId: listings.huntId,
      seenListingId: listings.seenListingId,
      sourceType: listings.sourceType,
      sourceLabel: ingestionSources.label,
      url: listings.url,
      alternateUrls: listings.alternateUrls,
      title: listings.title,
      address: listings.address,
      municipality: listings.municipality,
      state: listings.state,
      postalCode: listings.postalCode,
      rawText: listings.rawText,
      extractedFeatures: listings.extractedFeatures,
      judgeScore: listings.judgeScore,
      judgeTier: listings.judgeTier,
      judgeSummary: listings.judgeSummary,
      judgePros: listings.judgePros,
      judgeCons: listings.judgeCons,
      verifyWithLandlord: listings.verifyWithLandlord,
      applicationStatus: listings.applicationStatus,
      applicationDeadline: listings.applicationDeadline,
      notifiedAt: listings.notifiedAt,
      createdAt: listings.createdAt,
      updatedAt: listings.updatedAt,
    })
    .from(listings)
    .leftJoin(seenListings, eq(listings.seenListingId, seenListings.id))
    .leftJoin(ingestionSources, eq(seenListings.sourceId, ingestionSources.id))
    .where(and(eq(listings.huntId, huntId), eq(listings.id, listingId)))
    .limit(1);

  if (!row) {
    return null;
  }

  const [card] = await hydrateListingCards(db, huntId, [row]);
  return card ?? null;
}

export function registerListingRoutes(
  app: FastifyInstance,
  options: RegisterListingRoutesOptions,
): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { db, requireAuth } = options;
  const runEvaluate = options.evaluateCandidate ?? defaultEvaluateCandidate;
  const runFetchUrl = options.fetchListingUrl ?? defaultFetchSafeListingUrl;

  const requireViewer = createRequireHuntRole(db, 'viewer');
  const requireEditor = createRequireHuntRole(db, 'editor');

  typedApp.route({
    method: 'GET',
    url: '/api/hunts/:huntId/listings',
    preValidation: [requireAuth],
    preHandler: [requireViewer],
    schema: {
      params: HuntIdParamsSchema,
      querystring: ListListingsQuerySchema,
      response: {
        200: ListListingsResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId } = request.params;
      const { tab, status, tier, cursor: rawCursor, limit } = request.query;

      const conditions = [eq(listings.huntId, huntId)];

      if (tab) {
        conditions.push(inArray(listings.applicationStatus, [...TAB_TO_STATUSES[tab]]));
      } else if (status) {
        const requestedStatuses = status
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        const validSet = new Set<string>(APPLICATION_STATUSES);
        const invalid = requestedStatuses.find((s) => !validSet.has(s));
        if (requestedStatuses.length === 0 || invalid) {
          return sendApiError(
            reply,
            400,
            'VALIDATION_ERROR',
            `Invalid status filter: ${invalid ?? status}.`,
            request.id,
          );
        }
        conditions.push(
          inArray(listings.applicationStatus, requestedStatuses as ApplicationStatus[]),
        );
      }

      if (tier) {
        conditions.push(eq(listings.judgeTier, tier));
      }

      const isAppliedTab = tab === 'applied_waitlisted';
      let cursor: ListingCursor | null = null;
      if (rawCursor) {
        cursor = decodeCursor(rawCursor);
        if (
          !cursor ||
          (isAppliedTab && cursor.mode !== 'applied') ||
          (!isAppliedTab && cursor.mode !== 'score')
        ) {
          return sendApiError(
            reply,
            400,
            'INVALID_CURSOR',
            'Pagination cursor is invalid or expired.',
            request.id,
          );
        }
      }

      const nowIso =
        isAppliedTab && cursor?.mode === 'applied' ? cursor.nowIso : new Date().toISOString();

      if (isAppliedTab && cursor?.mode === 'applied') {
        if (cursor.upcoming && cursor.deadlineIso) {
          conditions.push(
            sql`(
              (
                ${listings.applicationDeadline} IS NOT NULL
                AND ${listings.applicationDeadline} >= ${nowIso}::timestamptz
                AND (
                  ${listings.applicationDeadline} > ${cursor.deadlineIso}::timestamptz
                  OR (
                    ${listings.applicationDeadline} = ${cursor.deadlineIso}::timestamptz
                    AND (${listings.judgeScore} < ${cursor.score} OR (${listings.judgeScore} = ${cursor.score} AND ${listings.id} < ${cursor.id}::uuid))
                  )
                )
              )
              OR (
                ${listings.applicationDeadline} IS NULL
                OR ${listings.applicationDeadline} < ${nowIso}::timestamptz
              )
            )`,
          );
        } else {
          conditions.push(
            sql`(
              (${listings.applicationDeadline} IS NULL OR ${listings.applicationDeadline} < ${nowIso}::timestamptz)
              AND (${listings.judgeScore} < ${cursor.score} OR (${listings.judgeScore} = ${cursor.score} AND ${listings.id} < ${cursor.id}::uuid))
            )`,
          );
        }
      } else if (!isAppliedTab && cursor?.mode === 'score') {
        conditions.push(
          sql`(${listings.judgeScore} < ${cursor.score} OR (${listings.judgeScore} = ${cursor.score} AND ${listings.id} < ${cursor.id}::uuid))`,
        );
      }

      const orderClauses = isAppliedTab
        ? [
            sql`CASE WHEN ${listings.applicationDeadline} IS NOT NULL AND ${listings.applicationDeadline} >= ${nowIso}::timestamptz THEN 0 ELSE 1 END ASC`,
            sql`CASE WHEN ${listings.applicationDeadline} IS NOT NULL AND ${listings.applicationDeadline} >= ${nowIso}::timestamptz THEN ${listings.applicationDeadline} ELSE NULL END ASC NULLS LAST`,
            desc(listings.judgeScore),
            desc(listings.id),
          ]
        : [desc(listings.judgeScore), desc(listings.id)];

      const [rows, tabCounts] = await Promise.all([
        db
          .select({
            id: listings.id,
            huntId: listings.huntId,
            seenListingId: listings.seenListingId,
            sourceType: listings.sourceType,
            sourceLabel: ingestionSources.label,
            url: listings.url,
            alternateUrls: listings.alternateUrls,
            title: listings.title,
            address: listings.address,
            municipality: listings.municipality,
            state: listings.state,
            postalCode: listings.postalCode,
            rawText: listings.rawText,
            extractedFeatures: listings.extractedFeatures,
            judgeScore: listings.judgeScore,
            judgeTier: listings.judgeTier,
            judgeSummary: listings.judgeSummary,
            judgePros: listings.judgePros,
            judgeCons: listings.judgeCons,
            verifyWithLandlord: listings.verifyWithLandlord,
            applicationStatus: listings.applicationStatus,
            applicationDeadline: listings.applicationDeadline,
            notifiedAt: listings.notifiedAt,
            createdAt: listings.createdAt,
            updatedAt: listings.updatedAt,
          })
          .from(listings)
          .leftJoin(seenListings, eq(listings.seenListingId, seenListings.id))
          .leftJoin(ingestionSources, eq(seenListings.sourceId, ingestionSources.id))
          .where(and(...conditions))
          .orderBy(...orderClauses)
          .limit(limit + 1),
        computeTabCounts(db, huntId),
      ]);

      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const cards = await hydrateListingCards(db, huntId, pageRows);

      let nextCursor: string | null = null;
      if (hasMore && pageRows.length > 0) {
        const last = pageRows[pageRows.length - 1] as ListingRowWithSource;
        if (isAppliedTab) {
          const anchorMs = Date.parse(nowIso);
          const isUpcoming =
            last.applicationDeadline !== null && last.applicationDeadline.getTime() >= anchorMs;
          nextCursor = encodeCursor({
            v: 1,
            mode: 'applied',
            nowIso,
            upcoming: isUpcoming,
            deadlineIso:
              isUpcoming && last.applicationDeadline
                ? last.applicationDeadline.toISOString()
                : null,
            score: last.judgeScore,
            id: last.id,
          });
        } else {
          nextCursor = encodeCursor({
            v: 1,
            mode: 'score',
            score: last.judgeScore,
            id: last.id,
          });
        }
      }

      return reply.code(200).send({
        listings: cards,
        nextCursor,
        tabCounts,
      });
    },
  });

  typedApp.route({
    method: 'PATCH',
    url: '/api/hunts/:huntId/listings/:listingId/status',
    preValidation: [requireAuth],
    preHandler: [requireEditor],
    schema: {
      params: HuntListingParamsSchema,
      body: UpdateListingStatusRequestSchema,
      response: {
        200: UpdateListingStatusResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId, listingId } = request.params;
      const [updated] = await db
        .update(listings)
        .set({
          applicationStatus: request.body.applicationStatus,
          updatedAt: new Date(),
        })
        .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)))
        .returning({ id: listings.id });

      if (!updated) {
        return sendApiError(reply, 404, 'LISTING_NOT_FOUND', 'Listing not found.', request.id);
      }

      const [card, tabCounts] = await Promise.all([
        loadSingleListingCard(db, huntId, listingId),
        computeTabCounts(db, huntId),
      ]);
      if (!card) {
        return sendApiError(reply, 404, 'LISTING_NOT_FOUND', 'Listing not found.', request.id);
      }

      return reply.code(200).send({
        listing: card,
        tabCounts,
      });
    },
  });

  typedApp.route({
    method: 'POST',
    url: '/api/hunts/:huntId/listings/:listingId/feedback',
    preValidation: [requireAuth],
    preHandler: [requireEditor],
    schema: {
      params: HuntListingParamsSchema,
      body: CreateListingFeedbackRequestSchema,
      response: {
        201: CreateListingFeedbackResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const user = request.authUser;
      if (!user) {
        return sendApiError(reply, 401, 'UNAUTHORIZED', 'Sign in required.', request.id);
      }

      const { huntId, listingId } = request.params;
      const rating = request.body.rating ?? null;
      const reportFlag = request.body.reportFlag ?? null;
      const commentText =
        request.body.commentText && request.body.commentText.length > 0
          ? request.body.commentText
          : null;

      const [existing] = await db
        .select({
          id: listings.id,
          applicationStatus: listings.applicationStatus,
        })
        .from(listings)
        .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)))
        .limit(1);

      if (!existing) {
        return sendApiError(reply, 404, 'LISTING_NOT_FOUND', 'Listing not found.', request.id);
      }

      const nextStatus = resolveNextStatusFromFeedback({
        currentStatus: existing.applicationStatus,
        rating,
        reportFlag,
      });

      const inserted = await db.transaction(async (tx) => {
        const [fb] = await tx
          .insert(listingFeedback)
          .values({
            huntId,
            listingId,
            userId: user.id,
            rating,
            reportFlag,
            commentText,
            source: 'web',
          })
          .returning();

        if (!fb) {
          throw new Error('Failed to insert listing feedback.');
        }

        await tx
          .update(listings)
          .set({
            applicationStatus: nextStatus,
            updatedAt: new Date(),
          })
          .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)));

        return fb;
      });

      const [card, tabCounts] = await Promise.all([
        loadSingleListingCard(db, huntId, listingId),
        computeTabCounts(db, huntId),
      ]);
      if (!card) {
        return sendApiError(reply, 404, 'LISTING_NOT_FOUND', 'Listing not found.', request.id);
      }

      return reply.code(201).send({
        feedback: {
          id: inserted.id,
          userId: inserted.userId,
          userName: user.name,
          rating: inserted.rating,
          reportFlag: inserted.reportFlag,
          commentText: inserted.commentText,
          source: inserted.source,
          createdAt: inserted.createdAt.toISOString(),
        },
        listing: card,
        tabCounts,
      });
    },
  });

  typedApp.route({
    method: 'POST',
    url: '/api/hunts/:huntId/listings/manual',
    preValidation: [requireAuth],
    preHandler: [requireEditor],
    schema: {
      params: HuntIdParamsSchema,
      body: ManualListingRequestSchema,
      response: {
        200: ManualListingResponseSchema,
        201: ManualListingResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
        429: ApiErrorEnvelopeSchema,
        502: ApiErrorEnvelopeSchema,
        503: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId } = request.params;
      const { url: rawUrl, rawText: pastedText, title: customTitle, forcePersist } = request.body;

      const [hunt] = await db.select().from(houseHunts).where(eq(houseHunts.id, huntId)).limit(1);
      if (!hunt) {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      let finalUrl: string | undefined;
      let rawText: string;
      let fetchedTitle: string | undefined;

      if (rawUrl && !pastedText) {
        try {
          const fetched = await runFetchUrl(rawUrl);
          finalUrl = fetched.finalUrl;
          rawText = fetched.rawText;
          fetchedTitle = fetched.title;
        } catch (err) {
          if (err instanceof SsrfBlockedError) {
            return sendApiError(reply, 400, 'SSRF_BLOCKED', err.message, request.id);
          }
          if (err instanceof ManualFetchError) {
            const status =
              err.code === 'INVALID_URL' ||
              err.code === 'UNSUPPORTED_CONTENT_TYPE' ||
              err.code === 'RESPONSE_TOO_LARGE'
                ? 400
                : 502;
            return sendApiError(reply, status, err.code, err.message, request.id);
          }
          request.log.error({ err }, 'Manual listing URL fetch failed');
          return sendApiError(
            reply,
            502,
            'FETCH_FAILED',
            'Could not read that website link. Please paste the listing text instead.',
            request.id,
          );
        }
      } else {
        if (rawUrl) {
          try {
            finalUrl = validateManualFetchUrl(rawUrl).toString();
          } catch (err) {
            if (err instanceof SsrfBlockedError) {
              return sendApiError(reply, 400, 'SSRF_BLOCKED', err.message, request.id);
            }
            if (err instanceof ManualFetchError) {
              return sendApiError(reply, 400, err.code, err.message, request.id);
            }
            throw err;
          }
        }
        rawText = truncateUtf8Bytes(pastedText ?? '');
      }

      if (rawText.trim().length < 20) {
        return sendApiError(
          reply,
          400,
          'INSUFFICIENT_TEXT',
          'That page did not contain enough listing text to review. Please copy and paste the listing details instead.',
          request.id,
        );
      }

      const finalTitle = (
        customTitle?.trim() ||
        fetchedTitle ||
        deriveTitleFromRawText(rawText)
      ).slice(0, 200);

      // Find or auto-provision the hunt's `manual` ingestion source.
      let [manualSource] = await db
        .select()
        .from(ingestionSources)
        .where(and(eq(ingestionSources.huntId, huntId), eq(ingestionSources.adapterType, 'manual')))
        .orderBy(asc(ingestionSources.createdAt))
        .limit(1);

      if (!manualSource) {
        const [createdSource] = await db
          .insert(ingestionSources)
          .values({
            huntId,
            adapterType: 'manual',
            label: 'Manual Paste & URL Submissions',
            config: {},
            enabled: true,
          })
          .returning();
        if (!createdSource) {
          throw new Error('Failed to create manual ingestion source.');
        }
        manualSource = createdSource;
      }

      const budget = await checkMonthlyLlmBudget(db);
      if (!budget.allowed) {
        return sendApiError(
          reply,
          429,
          'LLM_BUDGET_EXCEEDED',
          `Monthly review budget ($${budget.budgetUsd.toFixed(2)}) has been reached. Please try again next month or ask the owner to adjust the limit.`,
          request.id,
        );
      }

      // Only use a location the listing itself states. Guessing from the search criteria would
      // apply another county's income limits and could reject an eligible home.
      const location = detectListingLocation(`${finalTitle}\n${rawText}`) ?? undefined;
      const hudLimits = await loadHudLimitsForLocation(db, {
        ...location,
        householdSize: hunt.structuredCriteria.eligibility.householdSize,
      });

      const startedAt = new Date();
      let result: Awaited<ReturnType<typeof runEvaluate>>;
      try {
        result = await runEvaluate({
          criteria: hunt.structuredCriteria,
          renderedPrompt: hunt.renderedPrompt,
          timezone: hunt.timezone,
          title: finalTitle,
          url: finalUrl,
          rawText,
          location,
          hudLimits,
          forcePersist,
          budgetStatus: {
            spentUsd: budget.spentUsd,
            budgetUsd: budget.budgetUsd,
          },
        });
      } catch (err) {
        if (err instanceof LlmBudgetExceededError) {
          return sendApiError(reply, 429, 'LLM_BUDGET_EXCEEDED', err.message, request.id);
        }
        request.log.error({ err }, 'Manual listing evaluation failed');
        // Record what the failed attempt already spent so retries count toward the monthly budget.
        const failure = err instanceof CandidateEvaluationError ? err : null;
        try {
          await db.insert(pipelineRuns).values({
            huntId,
            trigger: 'manual',
            startedAt,
            completedAt: new Date(),
            stats: {
              fetched: 1,
              skippedSeen: 0,
              extracted: failure?.stage === 'stage2' ? 1 : 0,
              rejectedHardFilter: 0,
              judged: 0,
              persistedStrong: 0,
              persistedPossible: 0,
              rejectedJudge: 0,
              persistedWeak: 0,
              rejectionsByCode: {},
              adapterTypes: ['manual'],
            } satisfies PipelineRunStatsDto,
            tokenUsage: failure
              ? { ...failure.tokenTotals }
              : { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0, byStage: {} },
            errors: [{ stage: failure?.stage ?? 'unknown', code: 'EVALUATION_FAILED' }],
          });
        } catch (logErr) {
          request.log.error({ err: logErr }, 'Failed to record failed manual evaluation run');
        }
        return sendApiError(
          reply,
          503,
          'LLM_UNAVAILABLE',
          'We could not evaluate this listing right now. Please try again in a moment.',
          request.id,
        );
      }

      const normalizedText = normalizeTextForHash(rawText);
      const externalId = finalUrl
        ? `manual-url:${sha256Hex(canonicalizeUrlForDedup(finalUrl))}`
        : `manual-text:${sha256Hex(normalizedText)}`;
      const contentHash = sha256Hex(`${finalTitle}\n${normalizedText}`);

      const shouldPersist =
        result.disposition === 'matched' ||
        (forcePersist && result.disposition === 'rejected_judge');
      const seenDisposition = shouldPersist ? 'matched' : result.disposition;
      const rejectReason =
        result.disposition === 'rejected_hard_filter'
          ? `${result.rejectRuleCode}: ${result.rejectReason}`
          : result.disposition === 'rejected_judge' && !forcePersist
            ? `JUDGE_SCORE_${result.evaluation.score}`
            : null;

      const completedAt = new Date();
      const evaluation = result.disposition === 'rejected_hard_filter' ? null : result.evaluation;
      const snapshot = {
        title: finalTitle,
        url: finalUrl ?? null,
        extractedFeatures: result.extractedFeatures,
        judgeScore: evaluation?.score ?? null,
        judgeSummary: evaluation?.plainEnglishSummary ?? null,
      };
      const rejectionCode =
        result.disposition === 'rejected_hard_filter'
          ? result.rejectRuleCode
          : shouldPersist
            ? null
            : JUDGE_REJECTED_CODE;
      const persistedStats: PipelineRunStatsDto = {
        fetched: 1,
        skippedSeen: 0,
        extracted: 1,
        rejectedHardFilter: result.disposition === 'rejected_hard_filter' ? 1 : 0,
        judged: result.disposition === 'rejected_hard_filter' ? 0 : 1,
        persistedStrong:
          shouldPersist &&
          result.disposition !== 'rejected_hard_filter' &&
          result.evaluation.tier === 'strong'
            ? 1
            : 0,
        persistedPossible:
          shouldPersist &&
          result.disposition !== 'rejected_hard_filter' &&
          result.evaluation.tier === 'possible'
            ? 1
            : 0,
        rejectedJudge: rejectionCode === JUDGE_REJECTED_CODE ? 1 : 0,
        persistedWeak: shouldPersist && evaluation?.tier === 'weak' ? 1 : 0,
        rejectionsByCode: rejectionCode ? { [rejectionCode]: 1 } : {},
        adapterTypes: ['manual'],
      };

      const persistedListingId = await db.transaction(async (tx) => {
        await tx.insert(pipelineRuns).values({
          huntId,
          trigger: 'manual',
          startedAt,
          completedAt,
          stats: persistedStats,
          tokenUsage: {
            promptTokens: result.tokenTotals.promptTokens,
            completionTokens: result.tokenTotals.completionTokens,
            estimatedCostUsd: result.tokenTotals.estimatedCostUsd,
            byStage: result.tokenTotals.byStage,
          },
          errors: [],
        });

        await tx
          .update(ingestionSources)
          .set({ lastRunAt: completedAt, lastStatus: 'ok', lastError: null })
          .where(eq(ingestionSources.id, manualSource.id));

        const [seenRow] = await tx
          .insert(seenListings)
          .values({
            huntId,
            sourceId: manualSource.id,
            externalId,
            canonicalAddressHash: null,
            contentHash,
            disposition: seenDisposition,
            rejectReason,
            ...snapshot,
            firstSeenAt: completedAt,
            lastSeenAt: completedAt,
          })
          .onConflictDoUpdate({
            target: [seenListings.huntId, seenListings.sourceId, seenListings.externalId],
            set: {
              contentHash,
              disposition: seenDisposition,
              rejectReason,
              ...snapshot,
              lastSeenAt: completedAt,
            },
          })
          .returning({ id: seenListings.id });

        if (!seenRow) {
          throw new Error('Failed to upsert seen_listings row.');
        }

        if (!shouldPersist || result.disposition === 'rejected_hard_filter') {
          return null;
        }

        // An unverified deadline must not drive sorting or digests; the card asks to confirm it.
        const deadline = result.extractedFeatures.availability.applicationDeadline;
        const applicationDeadline =
          deadline.value !== null &&
          (deadline.confidence === 'high' || deadline.confidence === 'medium') &&
          isValidCalendarDate(deadline.value)
            ? localDeadlineToUtcDate(deadline.value, hunt.timezone)
            : null;
        const municipality = location?.municipality ?? location?.countyOrBorough ?? null;
        const state = location?.state ?? null;

        const judgeCons =
          forcePersist && result.hardFilter.failures.length > 0
            ? mergeForcePersistCons(result.evaluation.cons, result.hardFilter.failures)
            : result.evaluation.cons;

        const [upserted] = await tx
          .insert(listings)
          .values({
            huntId,
            seenListingId: seenRow.id,
            sourceType: 'manual',
            url: finalUrl ?? null,
            alternateUrls: [],
            title: finalTitle,
            municipality,
            state,
            rawText,
            extractedFeatures: result.extractedFeatures,
            judgeScore: result.evaluation.score,
            judgeTier: result.evaluation.tier,
            judgeSummary: result.evaluation.plainEnglishSummary,
            judgePros: result.evaluation.pros,
            judgeCons,
            verifyWithLandlord: result.evaluation.verifyWithLandlord,
            applicationStatus: 'new',
            applicationDeadline,
          })
          .onConflictDoUpdate({
            target: [listings.huntId, listings.seenListingId],
            set: {
              url: finalUrl ?? null,
              title: finalTitle,
              municipality,
              state,
              rawText,
              extractedFeatures: result.extractedFeatures,
              judgeScore: result.evaluation.score,
              judgeTier: result.evaluation.tier,
              judgeSummary: result.evaluation.plainEnglishSummary,
              judgePros: result.evaluation.pros,
              judgeCons,
              verifyWithLandlord: result.evaluation.verifyWithLandlord,
              applicationDeadline,
              updatedAt: completedAt,
            },
          })
          .returning({ id: listings.id });

        return upserted?.id ?? null;
      });

      if (result.disposition === 'rejected_hard_filter') {
        return reply.code(200).send({
          outcome: 'rejected_hard_filter',
          title: finalTitle,
          url: finalUrl ?? null,
          extractedFeatures: result.extractedFeatures,
          rejectRuleCode: result.rejectRuleCode,
          rejectReason: result.rejectReason,
          failures: result.hardFilter.failures,
        });
      }

      if (!shouldPersist) {
        return reply.code(200).send({
          outcome: 'rejected_judge',
          title: finalTitle,
          url: finalUrl ?? null,
          extractedFeatures: result.extractedFeatures,
          evaluation: result.evaluation,
          hardFilterWarnings: result.hardFilter.failures,
        });
      }

      if (!persistedListingId) {
        throw new Error('Failed to persist listing row.');
      }

      const [card, tabCounts] = await Promise.all([
        loadSingleListingCard(db, huntId, persistedListingId),
        computeTabCounts(db, huntId),
      ]);
      if (!card) {
        throw new Error('Persisted listing could not be reloaded.');
      }

      return reply.code(201).send({
        outcome: 'persisted',
        listing: card,
        hardFilterWarnings: result.hardFilter.failures,
        tabCounts,
      });
    },
  });
}
