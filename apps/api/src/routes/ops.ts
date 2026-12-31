import {
  and,
  asc,
  count,
  type Database,
  desc,
  eq,
  houseHunts,
  inArray,
  inboundEmails,
  ingestionSources,
  ne,
  pipelineRuns,
} from '@housing-scout/db';
import {
  type AdapterRegistry,
  checkMonthlyLlmBudget,
  createDefaultAdapterRegistry,
  type evaluateCandidate as defaultEvaluateCandidate,
  ManualFetchError,
  runHuntIngestion,
  SsrfBlockedError,
  validateManualFetchUrl,
} from '@housing-scout/pipeline';
import {
  ADAPTER_TYPES,
  ApiErrorEnvelopeSchema,
  buildInboundForwardingAddress,
  CreateSourceRequestSchema,
  CreateSourceResponseSchema,
  DEFAULT_INBOUND_EMAIL_DAILY_LIMIT,
  getLocalDateString,
  HuntIdParamsSchema,
  HuntSourceParamsSchema,
  type IngestionSourceDetailDto,
  ListRunsQuerySchema,
  ListRunsResponseSchema,
  ListSourcesResponseSchema,
  type PipelineRunDto,
  PipelineRunErrorDtoSchema,
  type PipelineRunStatsDto,
  type PipelineTokenUsageDto,
  TriggerRunRequestSchema,
  TriggerRunResponseSchema,
  UpdateSourceRequestSchema,
  UpdateSourceResponseSchema,
} from '@housing-scout/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { sendApiError } from '../http/errors.js';
import { type createRequireAuth, createRequireHuntRole } from '../middleware/auth.js';

export const DEFAULT_MANUAL_RUN_TIMEOUT_MS = 45_000;

export interface RegisterOpsRoutesOptions {
  db: Database;
  requireAuth: ReturnType<typeof createRequireAuth>;
  adapters?: AdapterRegistry;
  evaluateCandidate?: typeof defaultEvaluateCandidate;
  manualRunTimeoutMs?: number;
  inboundEmailDomain?: string;
  inboundEmailDailyLimit?: number;
  now?: () => Date;
}

function toSourceDetailDto(row: typeof ingestionSources.$inferSelect): IngestionSourceDetailDto {
  return {
    id: row.id,
    adapterType: row.adapterType,
    label: row.label,
    config: row.config,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    lastStatus: row.lastStatus,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  };
}

function asNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

function asNonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Omits M8 keys a run never recorded, so older runs are not reported as having zero. */
export function normalizeStats(raw: Record<string, unknown>): PipelineRunStatsDto {
  const byCode = raw.rejectionsByCode;
  return {
    fetched: asNonNegativeInt(raw.fetched),
    skippedSeen: asNonNegativeInt(raw.skippedSeen),
    extracted: asNonNegativeInt(raw.extracted),
    rejectedHardFilter: asNonNegativeInt(raw.rejectedHardFilter),
    judged: asNonNegativeInt(raw.judged),
    persistedStrong: asNonNegativeInt(raw.persistedStrong),
    persistedPossible: asNonNegativeInt(raw.persistedPossible),
    ...(raw.rejectedJudge !== undefined
      ? { rejectedJudge: asNonNegativeInt(raw.rejectedJudge) }
      : {}),
    ...(raw.persistedWeak !== undefined
      ? { persistedWeak: asNonNegativeInt(raw.persistedWeak) }
      : {}),
    ...(byCode && typeof byCode === 'object' && !Array.isArray(byCode)
      ? {
          rejectionsByCode: Object.fromEntries(
            Object.entries(byCode).map(([code, count]) => [code, asNonNegativeInt(count)]),
          ),
        }
      : {}),
    ...(Array.isArray(raw.adapterTypes)
      ? { adapterTypes: ADAPTER_TYPES.filter((t) => (raw.adapterTypes as unknown[]).includes(t)) }
      : {}),
  };
}

function normalizeStageUsage(raw: unknown) {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.modelId !== 'string') return undefined;
  return {
    modelId: obj.modelId,
    inputTokens: asNonNegativeInt(obj.inputTokens),
    outputTokens: asNonNegativeInt(obj.outputTokens),
    estimatedCostUsd: asNonNegativeNumber(obj.estimatedCostUsd),
  };
}

function normalizeTokenUsage(raw: Record<string, unknown>): PipelineTokenUsageDto {
  const byStageRaw =
    raw.byStage && typeof raw.byStage === 'object' ? (raw.byStage as Record<string, unknown>) : {};
  const emailSplit = normalizeStageUsage(byStageRaw.emailSplit);
  const stage1 = normalizeStageUsage(byStageRaw.stage1);
  const stage2 = normalizeStageUsage(byStageRaw.stage2);
  return {
    promptTokens: asNonNegativeInt(raw.promptTokens),
    completionTokens: asNonNegativeInt(raw.completionTokens),
    estimatedCostUsd: asNonNegativeNumber(raw.estimatedCostUsd),
    byStage: {
      ...(emailSplit ? { emailSplit } : {}),
      ...(stage1 ? { stage1 } : {}),
      ...(stage2 ? { stage2 } : {}),
    },
  };
}

function normalizeErrors(raw: unknown[]) {
  const out = [];
  for (const item of raw) {
    const parsed = PipelineRunErrorDtoSchema.safeParse(item);
    if (parsed.success) {
      out.push(parsed.data);
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      out.push({
        stage: typeof obj.stage === 'string' ? obj.stage : 'unknown',
        code: typeof obj.code === 'string' ? obj.code : 'UNKNOWN_ERROR',
        message: typeof obj.message === 'string' ? obj.message : 'Run step failed.',
      });
    }
  }
  return out;
}

function toPipelineRunDto(row: typeof pipelineRuns.$inferSelect): PipelineRunDto {
  const durationMs =
    row.completedAt !== null
      ? Math.max(0, row.completedAt.getTime() - row.startedAt.getTime())
      : null;
  return {
    id: row.id,
    huntId: row.huntId,
    trigger: row.trigger,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    durationMs,
    stats: normalizeStats(row.stats),
    tokenUsage: normalizeTokenUsage(row.tokenUsage),
    errors: normalizeErrors(row.errors),
  };
}

function validateConfigUrls(config: Record<string, unknown>): void {
  for (const key of ['baseUrl', 'portalBaseUrl'] as const) {
    const value = config[key];
    if (value === undefined || value === null || value === '') {
      continue;
    }
    if (typeof value !== 'string') {
      throw new ManualFetchError('INVALID_URL', `Source ${key} must be a valid HTTPS URL.`);
    }
    validateManualFetchUrl(value);
  }
}

export function registerOpsRoutes(app: FastifyInstance, options: RegisterOpsRoutesOptions): void {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const { db, requireAuth, adapters, evaluateCandidate } = options;
  const activeAdapters = adapters ?? createDefaultAdapterRegistry(db);
  const manualRunTimeoutMs = options.manualRunTimeoutMs ?? DEFAULT_MANUAL_RUN_TIMEOUT_MS;
  const inboundEmailDomain = options.inboundEmailDomain ?? process.env.INBOUND_EMAIL_DOMAIN?.trim();
  const inboundEmailDailyLimit =
    options.inboundEmailDailyLimit ?? DEFAULT_INBOUND_EMAIL_DAILY_LIMIT;
  const nowFn = options.now ?? (() => new Date());
  const requireOwner = createRequireHuntRole(db, 'owner');

  typedApp.route({
    method: 'GET',
    url: '/api/hunts/:huntId/sources',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      response: {
        200: ListSourcesResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId } = request.params;
      const [rows, huntRow] = await Promise.all([
        db
          .select()
          .from(ingestionSources)
          .where(eq(ingestionSources.huntId, huntId))
          .orderBy(asc(ingestionSources.createdAt)),
        db
          .select({
            inboundAlias: houseHunts.inboundAlias,
            timezone: houseHunts.timezone,
          })
          .from(houseHunts)
          .where(eq(houseHunts.id, huntId))
          .limit(1)
          .then((res) => res[0]),
      ]);

      let inboundEmail:
        | {
            alias: string;
            address: string | null;
            dailyLimit: number;
            receivedToday: number;
            pendingCount: number;
            latestForwardingConfirmation: {
              receivedAt: string;
              confirmationCode: string | null;
              confirmationUrl: string | null;
            } | null;
          }
        | undefined;

      if (huntRow) {
        const localDate = getLocalDateString(nowFn(), huntRow.timezone);
        const [todayRow, pendingRow, confirmRow] = await Promise.all([
          db
            .select({ total: count() })
            .from(inboundEmails)
            .where(
              and(
                eq(inboundEmails.huntId, huntId),
                eq(inboundEmails.receivedLocalDate, localDate),
                ne(inboundEmails.status, 'forwarding_confirmation'),
              ),
            )
            .then((res) => res[0]),
          db
            .select({ total: count() })
            .from(inboundEmails)
            .where(and(eq(inboundEmails.huntId, huntId), eq(inboundEmails.status, 'pending')))
            .then((res) => res[0]),
          db
            .select({
              receivedAt: inboundEmails.receivedAt,
              confirmationCode: inboundEmails.confirmationCode,
              confirmationUrl: inboundEmails.confirmationUrl,
            })
            .from(inboundEmails)
            .where(
              and(
                eq(inboundEmails.huntId, huntId),
                eq(inboundEmails.status, 'forwarding_confirmation'),
              ),
            )
            .orderBy(desc(inboundEmails.receivedAt))
            .limit(1)
            .then((res) => res[0]),
        ]);

        inboundEmail = {
          alias: huntRow.inboundAlias,
          address: buildInboundForwardingAddress(huntRow.inboundAlias, inboundEmailDomain),
          dailyLimit: inboundEmailDailyLimit,
          receivedToday: Number(todayRow?.total ?? 0),
          pendingCount: Number(pendingRow?.total ?? 0),
          latestForwardingConfirmation: confirmRow
            ? {
                receivedAt: confirmRow.receivedAt.toISOString(),
                confirmationCode: confirmRow.confirmationCode,
                confirmationUrl: confirmRow.confirmationUrl,
              }
            : null,
        };
      }

      return reply.code(200).send({
        sources: rows.map(toSourceDetailDto),
        ...(inboundEmail ? { inboundEmail } : {}),
      });
    },
  });

  typedApp.route({
    method: 'POST',
    url: '/api/hunts/:huntId/sources',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      body: CreateSourceRequestSchema,
      response: {
        201: CreateSourceResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
        409: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      if (request.body.adapterType !== 'manual' && !activeAdapters.has(request.body.adapterType)) {
        return sendApiError(
          reply,
          400,
          'ADAPTER_NOT_IMPLEMENTED',
          'This source adapter is not available yet.',
          request.id,
        );
      }

      const [existing] = await db
        .select({ id: ingestionSources.id })
        .from(ingestionSources)
        .where(
          and(
            eq(ingestionSources.huntId, request.params.huntId),
            eq(ingestionSources.adapterType, request.body.adapterType),
          ),
        )
        .limit(1);

      if (existing) {
        return sendApiError(
          reply,
          409,
          'SOURCE_ALREADY_EXISTS',
          'This source type is already configured for this search.',
          request.id,
        );
      }

      try {
        validateConfigUrls(request.body.config);
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return sendApiError(reply, 400, 'SSRF_BLOCKED', err.message, request.id);
        }
        if (err instanceof ManualFetchError) {
          return sendApiError(reply, 400, err.code, err.message, request.id);
        }
        throw err;
      }

      const [created] = await db
        .insert(ingestionSources)
        .values({
          huntId: request.params.huntId,
          adapterType: request.body.adapterType,
          label: request.body.label,
          config: request.body.config,
          enabled: request.body.enabled,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create ingestion source.');
      }

      return reply.code(201).send({
        source: toSourceDetailDto(created),
      });
    },
  });

  typedApp.route({
    method: 'PATCH',
    url: '/api/hunts/:huntId/sources/:sourceId',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntSourceParamsSchema,
      body: UpdateSourceRequestSchema,
      response: {
        200: UpdateSourceResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      if (request.body.config !== undefined) {
        try {
          validateConfigUrls(request.body.config);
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

      const [updated] = await db
        .update(ingestionSources)
        .set({
          ...(request.body.label !== undefined ? { label: request.body.label } : {}),
          ...(request.body.config !== undefined ? { config: request.body.config } : {}),
          ...(request.body.enabled !== undefined ? { enabled: request.body.enabled } : {}),
        })
        .where(
          and(
            eq(ingestionSources.id, request.params.sourceId),
            eq(ingestionSources.huntId, request.params.huntId),
          ),
        )
        .returning();

      if (!updated) {
        return sendApiError(
          reply,
          404,
          'SOURCE_NOT_FOUND',
          'Listing source not found.',
          request.id,
        );
      }

      return reply.code(200).send({
        source: toSourceDetailDto(updated),
      });
    },
  });

  typedApp.route({
    method: 'POST',
    url: '/api/hunts/:huntId/runs',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      body: TriggerRunRequestSchema,
      response: {
        201: TriggerRunResponseSchema,
        400: ApiErrorEnvelopeSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
        409: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const { huntId } = request.params;
      const sourceIds = request.body?.sourceIds;

      if (sourceIds && sourceIds.length > 0) {
        const uniqueIds = [...new Set(sourceIds)];
        const matched = await db
          .select({ id: ingestionSources.id })
          .from(ingestionSources)
          .where(and(eq(ingestionSources.huntId, huntId), inArray(ingestionSources.id, uniqueIds)));
        if (matched.length !== uniqueIds.length) {
          return sendApiError(
            reply,
            400,
            'INVALID_SOURCE_ID',
            'One or more selected sources do not belong to this housing search.',
            request.id,
          );
        }
      }

      const clientAbort = new AbortController();
      const onAborted = () => clientAbort.abort();
      request.raw.once('aborted', onAborted);
      const signal = AbortSignal.any([clientAbort.signal, AbortSignal.timeout(manualRunTimeoutMs)]);

      let outcome: Awaited<ReturnType<typeof runHuntIngestion>>;
      try {
        outcome = await runHuntIngestion(db, {
          huntId,
          trigger: 'manual',
          sourceIds,
          adapters: activeAdapters,
          evaluateCandidate,
          signal,
        });
      } finally {
        request.raw.removeListener('aborted', onAborted);
      }

      if (outcome.status === 'skipped_locked') {
        return sendApiError(
          reply,
          409,
          'RUN_ALREADY_IN_PROGRESS',
          'A source check is already running for this search. Please wait for it to finish.',
          request.id,
        );
      }
      if (outcome.status === 'hunt_not_found' || outcome.status === 'skipped_inactive') {
        return sendApiError(reply, 404, 'HUNT_NOT_FOUND', 'Housing search not found.', request.id);
      }

      const { run } = outcome;
      return reply.code(201).send({
        run: {
          id: run.id,
          huntId: run.huntId,
          trigger: run.trigger,
          startedAt: run.startedAt.toISOString(),
          completedAt: run.completedAt.toISOString(),
          durationMs: Math.max(0, run.completedAt.getTime() - run.startedAt.getTime()),
          stats: run.stats,
          tokenUsage: run.tokenUsage,
          errors: run.errors,
        },
      });
    },
  });

  typedApp.route({
    method: 'GET',
    url: '/api/hunts/:huntId/runs',
    preValidation: [requireAuth],
    preHandler: [requireOwner],
    schema: {
      params: HuntIdParamsSchema,
      querystring: ListRunsQuerySchema,
      response: {
        200: ListRunsResponseSchema,
        401: ApiErrorEnvelopeSchema,
        403: ApiErrorEnvelopeSchema,
        404: ApiErrorEnvelopeSchema,
      },
    },
    handler: async (request, reply) => {
      const [rows, monthlyBudget] = await Promise.all([
        db
          .select()
          .from(pipelineRuns)
          .where(eq(pipelineRuns.huntId, request.params.huntId))
          .orderBy(desc(pipelineRuns.startedAt), desc(pipelineRuns.id))
          .limit(request.query.limit),
        checkMonthlyLlmBudget(db),
      ]);

      return reply.code(200).send({
        runs: rows.map(toPipelineRunDto),
        monthlyBudget,
      });
    },
  });
}
