import {
  and,
  type Database,
  eq,
  houseHunts,
  inArray,
  inboundEmails,
  ingestionSources,
  listings,
  ne,
  pipelineRuns,
  seenListings,
  withHuntAdvisoryLock,
} from '@housing-scout/db';
import {
  type AdapterType,
  isValidCalendarDate,
  JUDGE_REJECTED_CODE,
  localDeadlineToUtcDate,
  MERGED_CROSS_SOURCE_REASON,
  type PipelineRunErrorDto,
  type PipelineRunStatsDto,
  type PipelineTokenUsageDto,
  type PipelineTrigger,
  sanitizeCriteriaForLlm,
} from '@housing-scout/shared';
import { InboundEmailAdapter } from '../adapters/inbound-email-adapter.js';
import { LihpAdapter } from '../adapters/lihp-adapter.js';
import { NycHousingConnectAdapter } from '../adapters/nyc-housing-connect-adapter.js';
import type {
  AdapterLlmUsage,
  AdapterRegistry,
  IngestionAdapter,
  RawCandidate,
} from '../adapters/types.js';
import {
  checkMonthlyLlmBudget,
  isMonthlyBudgetExceeded,
  LlmBudgetExceededError,
} from '../stages/budget.js';
import {
  CandidateEvaluationError,
  evaluateCandidate as defaultEvaluateCandidate,
  type PipelineTokenTotals,
} from '../stages/evaluate-candidate.js';
import { loadHudLimitsForLocation } from '../stages/hud-resolver.js';
import { detectListingLocation } from '../stages/listing-location.js';
import {
  canonicalizeUrl,
  computeCanonicalAddressHash,
  computeContentHash,
  shouldResetNotifiedAt,
} from './hashing.js';

export function createDefaultAdapterRegistry(db?: Database): AdapterRegistry {
  const lihp = new LihpAdapter();
  const nycHousingConnect = new NycHousingConnectAdapter();
  const entries: Array<[AdapterType, IngestionAdapter]> = [
    [lihp.adapterType, lihp],
    [nycHousingConnect.adapterType, nycHousingConnect],
  ];
  if (db) {
    const inboundEmail = new InboundEmailAdapter({ db });
    entries.push([inboundEmail.adapterType, inboundEmail]);
  }
  return new Map<AdapterType, IngestionAdapter>(entries);
}

export interface RunHuntErrorContext {
  huntId: string;
  sourceId?: string;
  adapterType?: AdapterType;
  externalId?: string;
  stage: string;
  code: string;
}

export interface RunHuntIngestionOptions {
  huntId: string;
  trigger: PipelineTrigger;
  sourceIds?: string[];
  adapters?: AdapterRegistry;
  evaluateCandidate?: typeof defaultEvaluateCandidate;
  onError?: (err: unknown, context: RunHuntErrorContext) => void;
  now?: () => Date;
  budgetUsd?: number;
  /** Stops the run between candidates, letting the current evaluation finish. */
  signal?: AbortSignal;
  /** Also cancels an in-flight evaluation, for when the process is about to be killed. */
  evaluationSignal?: AbortSignal;
}

export interface CompletedPipelineRun {
  id: string;
  huntId: string;
  trigger: PipelineTrigger;
  startedAt: Date;
  completedAt: Date;
  stats: PipelineRunStatsDto;
  tokenUsage: PipelineTokenUsageDto;
  errors: PipelineRunErrorDto[];
}

export type RunHuntIngestionResult =
  | { status: 'skipped_locked'; huntId: string }
  | { status: 'hunt_not_found'; huntId: string }
  | { status: 'skipped_inactive'; huntId: string }
  | { status: 'completed'; run: CompletedPipelineRun; allSourcesFailed: boolean };

/** Stats written by M8+ runs, where every breakdown key is always present. */
type RecordedRunStats = Required<PipelineRunStatsDto>;

function emptyStats(): RecordedRunStats {
  return {
    fetched: 0,
    skippedSeen: 0,
    extracted: 0,
    rejectedHardFilter: 0,
    judged: 0,
    persistedStrong: 0,
    persistedPossible: 0,
    rejectedJudge: 0,
    persistedWeak: 0,
    rejectionsByCode: {},
    adapterTypes: [],
  };
}

function countRejection(stats: RecordedRunStats, code: string): void {
  stats.rejectionsByCode[code] = (stats.rejectionsByCode[code] ?? 0) + 1;
}

function emptyTokenUsage(): PipelineTokenUsageDto {
  return {
    promptTokens: 0,
    completionTokens: 0,
    estimatedCostUsd: 0,
    byStage: {},
  };
}

function mergeSingleStageUsage(
  target: PipelineTokenUsageDto,
  stage: 'emailSplit' | 'stage1' | 'stage2',
  incoming: AdapterLlmUsage,
): void {
  const existing = target.byStage[stage];
  if (existing) {
    target.byStage[stage] = {
      modelId: incoming.modelId,
      inputTokens: existing.inputTokens + incoming.inputTokens,
      outputTokens: existing.outputTokens + incoming.outputTokens,
      estimatedCostUsd: Number((existing.estimatedCostUsd + incoming.estimatedCostUsd).toFixed(6)),
    };
  } else {
    target.byStage[stage] = { ...incoming };
  }
}

function mergeTokenUsage(target: PipelineTokenUsageDto, delta: PipelineTokenTotals): void {
  target.promptTokens += delta.promptTokens;
  target.completionTokens += delta.completionTokens;
  target.estimatedCostUsd = Number((target.estimatedCostUsd + delta.estimatedCostUsd).toFixed(6));

  for (const stage of ['stage1', 'stage2'] as const) {
    const incoming = delta.byStage[stage];
    if (!incoming) continue;
    mergeSingleStageUsage(target, stage, incoming);
  }
}

function sanitizeErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/\?token=[^&\s]+/gi, '?token=[REDACTED]').slice(0, 400);
}

function urlsMatchCanonical(a: string, b: string): boolean {
  try {
    return canonicalizeUrl(a) === canonicalizeUrl(b);
  } catch {
    return a.trim() === b.trim();
  }
}

function resolveCandidateLocation(candidate: RawCandidate) {
  if (candidate.state && candidate.municipality) {
    return {
      state: candidate.state,
      municipality: candidate.municipality,
    };
  }
  return detectListingLocation(`${candidate.title}\n${candidate.rawText}`) ?? undefined;
}

/**
 * Runs ingestion, `seen_listings` deduplication/change detection, deterministic Hard Filter Gate,
 * Stage 2 Judge, and status-preserving `listings` upserts for a single hunt under a
 * session-scoped per-hunt `pg_try_advisory_lock`.
 */
export async function runHuntIngestion(
  db: Database,
  options: RunHuntIngestionOptions,
): Promise<RunHuntIngestionResult> {
  const lockOutcome = await withHuntAdvisoryLock(db, options.huntId, async () => {
    const nowFn = options.now ?? (() => new Date());
    const runEvaluate = options.evaluateCandidate ?? defaultEvaluateCandidate;
    const adapters = options.adapters ?? createDefaultAdapterRegistry(db);
    const signal = options.signal ?? new AbortController().signal;

    const [hunt] = await db
      .select()
      .from(houseHunts)
      .where(eq(houseHunts.id, options.huntId))
      .limit(1);

    if (!hunt) {
      return { status: 'hunt_not_found' as const, huntId: options.huntId };
    }
    if (options.trigger === 'scheduled' && !hunt.isActive) {
      return { status: 'skipped_inactive' as const, huntId: options.huntId };
    }

    const startedAt = nowFn();
    const stats = emptyStats();
    const tokenUsage = emptyTokenUsage();
    const errors: PipelineRunErrorDto[] = [];

    const [createdRun] = await db
      .insert(pipelineRuns)
      .values({
        huntId: hunt.id,
        trigger: options.trigger,
        startedAt,
        completedAt: null,
        stats,
        tokenUsage,
        errors,
      })
      .returning({ id: pipelineRuns.id });

    if (!createdRun) {
      throw new Error('Failed to create pipeline_runs record.');
    }

    // Saved after every evaluation so a killed process still counts toward the monthly budget.
    const saveTokenUsage = async () => {
      try {
        await db.update(pipelineRuns).set({ tokenUsage }).where(eq(pipelineRuns.id, createdRun.id));
      } catch (err) {
        // The next save or the final update writes the same running totals.
        options.onError?.(err, {
          huntId: hunt.id,
          stage: 'persist',
          code: 'TOKEN_USAGE_SAVE_FAILED',
        });
      }
    };

    let completedAt: Date | null = null;
    let fatalError = false;
    let finalizeError: unknown;
    let attemptedSources = 0;
    let failedSources = 0;

    try {
      const sourceConditions = [eq(ingestionSources.huntId, hunt.id)];
      const hasExplicitSources = options.sourceIds !== undefined && options.sourceIds.length > 0;
      if (hasExplicitSources) {
        sourceConditions.push(inArray(ingestionSources.id, options.sourceIds as string[]));
      } else {
        sourceConditions.push(eq(ingestionSources.enabled, true));
        sourceConditions.push(ne(ingestionSources.adapterType, 'manual'));
      }

      const sources = await db
        .select()
        .from(ingestionSources)
        .where(and(...sourceConditions));

      const sanitizedCriteria = sanitizeCriteriaForLlm(hunt.structuredCriteria);
      if ('annualGrossIncomeUsd' in sanitizedCriteria.eligibility) {
        throw new Error(
          'Privacy violation: annualGrossIncomeUsd must never be passed to ingestion adapters.',
        );
      }

      const budget = await checkMonthlyLlmBudget(db, startedAt, options.budgetUsd);
      let inRunCostUsd = 0;
      let budgetHalted = false;

      for (const source of sources) {
        if (budgetHalted || signal.aborted) {
          break;
        }

        const adapter = adapters.get(source.adapterType);
        if (!adapter) {
          if (hasExplicitSources) {
            errors.push({
              sourceId: source.id,
              adapterType: source.adapterType,
              stage: 'adapter',
              code: 'ADAPTER_NOT_IMPLEMENTED',
              message: `Adapter "${source.adapterType}" is not available yet.`,
            });
          }
          continue;
        }

        attemptedSources += 1;
        if (!stats.adapterTypes.includes(source.adapterType)) {
          stats.adapterTypes.push(source.adapterType);
        }
        let sourceErrorCount = 0;
        let firstSourceError: string | null = null;
        let candidatesProcessed = 0;
        const recordSourceError = (errDto: PipelineRunErrorDto) => {
          errors.push(errDto);
          sourceErrorCount += 1;
          if (!firstSourceError) {
            firstSourceError = errDto.message;
          }
        };

        let candidates: RawCandidate[];
        try {
          candidates = await adapter.fetchCandidates({
            huntId: hunt.id,
            sourceId: source.id,
            criteria: sanitizedCriteria,
            config: source.config,
            signal,
            hasRemainingBudget: () => {
              const spent = Number((budget.spentUsd + inRunCostUsd).toFixed(6));
              return !isMonthlyBudgetExceeded(spent, budget.budgetUsd);
            },
            onLlmUsage: async (stage, usage) => {
              tokenUsage.promptTokens += usage.inputTokens;
              tokenUsage.completionTokens += usage.outputTokens;
              tokenUsage.estimatedCostUsd = Number(
                (tokenUsage.estimatedCostUsd + usage.estimatedCostUsd).toFixed(6),
              );
              inRunCostUsd = Number((inRunCostUsd + usage.estimatedCostUsd).toFixed(6));
              mergeSingleStageUsage(tokenUsage, stage, usage);
              await saveTokenUsage();
            },
          });
        } catch (err) {
          const message = sanitizeErrorMessage(err);
          recordSourceError({
            sourceId: source.id,
            adapterType: source.adapterType,
            stage: 'fetch',
            code: 'FETCH_FAILED',
            message,
          });
          options.onError?.(err, {
            huntId: hunt.id,
            sourceId: source.id,
            adapterType: source.adapterType,
            stage: 'fetch',
            code: 'FETCH_FAILED',
          });
          failedSources += 1;
          await db
            .update(ingestionSources)
            .set({ lastRunAt: nowFn(), lastStatus: 'error', lastError: message })
            .where(eq(ingestionSources.id, source.id));
          continue;
        }

        stats.fetched += candidates.length;

        const emailProgress = new Map<
          string,
          { total: number; completed: number; failed: number }
        >();
        for (const candidate of candidates) {
          if (!candidate.inboundEmailId) continue;
          const entry = emailProgress.get(candidate.inboundEmailId) ?? {
            total: 0,
            completed: 0,
            failed: 0,
          };
          entry.total += 1;
          emailProgress.set(candidate.inboundEmailId, entry);
        }

        const markEmailCandidate = (
          emailId: string | undefined,
          outcome: 'completed' | 'failed',
        ) => {
          if (!emailId) return;
          const entry = emailProgress.get(emailId);
          if (!entry) return;
          entry[outcome] += 1;
        };

        for (const candidate of candidates) {
          if (signal.aborted) break;

          const candidateNow = nowFn();
          const contentHash = computeContentHash(candidate);
          const canonicalAddressHash = computeCanonicalAddressHash(candidate);

          const [existingSeen] = await db
            .select()
            .from(seenListings)
            .where(
              and(
                eq(seenListings.huntId, hunt.id),
                eq(seenListings.sourceId, source.id),
                eq(seenListings.externalId, candidate.externalId),
              ),
            )
            .limit(1);

          // Exact (hunt, source, externalId) + unchanged content_hash => 0 LLM calls.
          if (existingSeen && existingSeen.contentHash === contentHash) {
            await db
              .update(seenListings)
              .set({
                lastSeenAt: candidateNow,
                // Fills rows recorded before snapshots existed; costs no LLM calls.
                ...(existingSeen.title === null ? { title: candidate.title } : {}),
                ...(existingSeen.url === null && candidate.url ? { url: candidate.url } : {}),
              })
              .where(eq(seenListings.id, existingSeen.id));
            stats.skippedSeen += 1;
            candidatesProcessed += 1;
            markEmailCandidate(candidate.inboundEmailId, 'completed');
            continue;
          }

          // Cross-source / multi-alert dedup: applies both to new rows and to previously
          // merged duplicates whose text changed (so edits never spawn a second card).
          if (
            canonicalAddressHash !== null &&
            (!existingSeen || existingSeen.rejectReason === MERGED_CROSS_SOURCE_REASON)
          ) {
            try {
              const mergeConditions = [
                eq(seenListings.huntId, hunt.id),
                eq(seenListings.canonicalAddressHash, canonicalAddressHash),
                ...(existingSeen ? [ne(seenListings.id, existingSeen.id)] : []),
              ];
              const [existingByAddress] = await db
                .select({
                  listingId: listings.id,
                  primaryUrl: listings.url,
                  alternateUrls: listings.alternateUrls,
                })
                .from(seenListings)
                .innerJoin(listings, eq(listings.seenListingId, seenListings.id))
                .where(and(...mergeConditions))
                .limit(1);

              if (existingByAddress) {
                const mergedSnapshot = {
                  title: candidate.title,
                  url: candidate.url ?? null,
                  extractedFeatures: null,
                  judgeScore: null,
                  judgeSummary: null,
                };
                await db.transaction(async (tx) => {
                  if (candidate.url) {
                    const alreadyPresent =
                      (existingByAddress.primaryUrl !== null &&
                        urlsMatchCanonical(existingByAddress.primaryUrl, candidate.url)) ||
                      existingByAddress.alternateUrls.some((u) =>
                        urlsMatchCanonical(u, candidate.url as string),
                      );
                    if (!alreadyPresent) {
                      await tx
                        .update(listings)
                        .set({
                          alternateUrls: [...existingByAddress.alternateUrls, candidate.url],
                          updatedAt: candidateNow,
                        })
                        .where(eq(listings.id, existingByAddress.listingId));
                    }
                  }

                  await tx
                    .insert(seenListings)
                    .values({
                      huntId: hunt.id,
                      sourceId: source.id,
                      externalId: candidate.externalId,
                      canonicalAddressHash,
                      contentHash,
                      disposition: 'matched',
                      rejectReason: MERGED_CROSS_SOURCE_REASON,
                      ...mergedSnapshot,
                      firstSeenAt: candidateNow,
                      lastSeenAt: candidateNow,
                    })
                    .onConflictDoUpdate({
                      target: [seenListings.huntId, seenListings.sourceId, seenListings.externalId],
                      set: {
                        canonicalAddressHash,
                        contentHash,
                        disposition: 'matched',
                        rejectReason: MERGED_CROSS_SOURCE_REASON,
                        ...mergedSnapshot,
                        lastSeenAt: candidateNow,
                      },
                    });
                });

                stats.skippedSeen += 1;
                candidatesProcessed += 1;
                markEmailCandidate(candidate.inboundEmailId, 'completed');
                continue;
              }
            } catch (err) {
              markEmailCandidate(candidate.inboundEmailId, 'failed');
              recordSourceError({
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: 'persist',
                code: 'PERSIST_FAILED',
                message: sanitizeErrorMessage(err),
              });
              options.onError?.(err, {
                huntId: hunt.id,
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: 'persist',
                code: 'PERSIST_FAILED',
              });
              continue;
            }
          }

          // Monthly LLM spend circuit-breaker before invoking Stage 1 / Stage 2.
          const currentSpent = Number((budget.spentUsd + inRunCostUsd).toFixed(6));
          if (isMonthlyBudgetExceeded(currentSpent, budget.budgetUsd)) {
            recordSourceError({
              sourceId: source.id,
              adapterType: source.adapterType,
              externalId: candidate.externalId,
              stage: 'budget',
              code: 'LLM_BUDGET_EXCEEDED',
              message: `Monthly LLM budget exceeded ($${currentSpent.toFixed(4)} spent of $${budget.budgetUsd.toFixed(2)} limit).`,
            });
            budgetHalted = true;
            break;
          }

          const location = resolveCandidateLocation(candidate);
          let hudLimits: Awaited<ReturnType<typeof loadHudLimitsForLocation>>;
          try {
            hudLimits = await loadHudLimitsForLocation(db, {
              ...location,
              householdSize: hunt.structuredCriteria.eligibility.householdSize,
            });
          } catch (err) {
            recordSourceError({
              sourceId: source.id,
              adapterType: source.adapterType,
              externalId: candidate.externalId,
              stage: 'persist',
              code: 'PERSIST_FAILED',
              message: sanitizeErrorMessage(err),
            });
            options.onError?.(err, {
              huntId: hunt.id,
              sourceId: source.id,
              adapterType: source.adapterType,
              externalId: candidate.externalId,
              stage: 'persist',
              code: 'PERSIST_FAILED',
            });
            markEmailCandidate(candidate.inboundEmailId, 'failed');
            continue;
          }

          let evalResult: Awaited<ReturnType<typeof runEvaluate>>;
          try {
            evalResult = await runEvaluate({
              criteria: hunt.structuredCriteria,
              renderedPrompt: hunt.renderedPrompt,
              timezone: hunt.timezone,
              now: candidateNow,
              title: candidate.title,
              url: candidate.url,
              rawText: candidate.rawText,
              location,
              hudLimits,
              abortSignal: options.evaluationSignal,
              budgetStatus: {
                spentUsd: currentSpent,
                budgetUsd: budget.budgetUsd,
              },
            });
          } catch (err) {
            if (err instanceof LlmBudgetExceededError) {
              recordSourceError({
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: 'budget',
                code: 'LLM_BUDGET_EXCEEDED',
                message: sanitizeErrorMessage(err),
              });
              budgetHalted = true;
              break;
            }

            if (err instanceof CandidateEvaluationError) {
              mergeTokenUsage(tokenUsage, err.tokenTotals);
              inRunCostUsd = Number((inRunCostUsd + err.tokenTotals.estimatedCostUsd).toFixed(6));
              await saveTokenUsage();
              recordSourceError({
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: err.stage,
                code: 'EVALUATION_FAILED',
                message: sanitizeErrorMessage(err),
              });
              options.onError?.(err, {
                huntId: hunt.id,
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: err.stage,
                code: 'EVALUATION_FAILED',
              });
            } else {
              recordSourceError({
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: 'evaluate',
                code: 'EVALUATION_FAILED',
                message: sanitizeErrorMessage(err),
              });
              options.onError?.(err, {
                huntId: hunt.id,
                sourceId: source.id,
                adapterType: source.adapterType,
                externalId: candidate.externalId,
                stage: 'evaluate',
                code: 'EVALUATION_FAILED',
              });
            }
            markEmailCandidate(candidate.inboundEmailId, 'failed');
            continue;
          }

          mergeTokenUsage(tokenUsage, evalResult.tokenTotals);
          inRunCostUsd = Number(
            (inRunCostUsd + evalResult.tokenTotals.estimatedCostUsd).toFixed(6),
          );
          await saveTokenUsage();
          stats.extracted += 1;

          if (evalResult.disposition === 'rejected_hard_filter') {
            stats.rejectedHardFilter += 1;
            countRejection(stats, evalResult.rejectRuleCode);
          } else {
            stats.judged += 1;
            if (evalResult.disposition === 'rejected_judge') {
              stats.rejectedJudge += 1;
              countRejection(stats, JUDGE_REJECTED_CODE);
            }
          }

          const rejectReason =
            evalResult.disposition === 'rejected_hard_filter'
              ? `${evalResult.rejectRuleCode}: ${evalResult.rejectReason}`
              : evalResult.disposition === 'rejected_judge'
                ? `JUDGE_SCORE_${evalResult.evaluation.score}`
                : null;

          const evaluation =
            evalResult.disposition === 'rejected_hard_filter' ? null : evalResult.evaluation;
          const snapshot = {
            title: candidate.title,
            url: candidate.url ?? null,
            extractedFeatures: evalResult.extractedFeatures,
            judgeScore: evaluation?.score ?? null,
            judgeSummary: evaluation?.plainEnglishSummary ?? null,
          };

          const wasPreviouslyClosed =
            existingSeen?.disposition === 'rejected_hard_filter' &&
            (existingSeen.rejectReason?.startsWith('CLOSED_OR_PAST_DEADLINE') ?? false);

          try {
            await db.transaction(async (tx) => {
              const [seenRow] = await tx
                .insert(seenListings)
                .values({
                  huntId: hunt.id,
                  sourceId: source.id,
                  externalId: candidate.externalId,
                  canonicalAddressHash,
                  contentHash,
                  disposition: evalResult.disposition,
                  rejectReason,
                  ...snapshot,
                  firstSeenAt: candidateNow,
                  lastSeenAt: candidateNow,
                })
                .onConflictDoUpdate({
                  target: [seenListings.huntId, seenListings.sourceId, seenListings.externalId],
                  set: {
                    canonicalAddressHash,
                    contentHash,
                    disposition: evalResult.disposition,
                    rejectReason,
                    ...snapshot,
                    lastSeenAt: candidateNow,
                  },
                })
                .returning({ id: seenListings.id });

              if (!seenRow) {
                throw new Error('Failed to upsert seen_listings record.');
              }

              const [existingListing] = await tx
                .select({
                  id: listings.id,
                  extractedFeatures: listings.extractedFeatures,
                  applicationStatus: listings.applicationStatus,
                  notifiedAt: listings.notifiedAt,
                })
                .from(listings)
                .where(and(eq(listings.huntId, hunt.id), eq(listings.seenListingId, seenRow.id)))
                .limit(1);

              if (evalResult.disposition !== 'matched') {
                // Keep previously matched listings truthful when re-evaluation rejects them:
                // refresh extracted features/rawText and move untouched 'new' cards to 'unavailable'.
                if (existingListing) {
                  await tx
                    .update(listings)
                    .set({
                      rawText: candidate.rawText,
                      extractedFeatures: evalResult.extractedFeatures,
                      ...(existingListing.applicationStatus === 'new'
                        ? { applicationStatus: 'unavailable' as const }
                        : {}),
                      updatedAt: candidateNow,
                    })
                    .where(eq(listings.id, existingListing.id));
                }
                return;
              }

              const deadline = evalResult.extractedFeatures.availability.applicationDeadline;
              const applicationDeadline =
                deadline.value !== null &&
                (deadline.confidence === 'high' || deadline.confidence === 'medium') &&
                isValidCalendarDate(deadline.value)
                  ? localDeadlineToUtcDate(deadline.value, hunt.timezone)
                  : null;

              const municipality =
                candidate.municipality ??
                location?.municipality ??
                location?.countyOrBorough ??
                null;
              const state = candidate.state ?? location?.state ?? null;

              const shouldResetNotify =
                existingListing !== undefined &&
                shouldResetNotifiedAt(
                  existingListing.extractedFeatures,
                  evalResult.extractedFeatures,
                  { wasPreviouslyClosed },
                );

              // Status-preserving upsert: never overwrite applicationStatus or alternateUrls.
              await tx
                .insert(listings)
                .values({
                  huntId: hunt.id,
                  seenListingId: seenRow.id,
                  sourceType: source.adapterType,
                  url: candidate.url ?? null,
                  alternateUrls: [],
                  title: candidate.title,
                  address: candidate.address ?? null,
                  municipality,
                  state,
                  postalCode: candidate.postalCode ?? null,
                  rawText: candidate.rawText,
                  extractedFeatures: evalResult.extractedFeatures,
                  judgeScore: evalResult.evaluation.score,
                  judgeTier: evalResult.evaluation.tier,
                  judgeSummary: evalResult.evaluation.plainEnglishSummary,
                  judgePros: evalResult.evaluation.pros,
                  judgeCons: evalResult.evaluation.cons,
                  verifyWithLandlord: evalResult.evaluation.verifyWithLandlord,
                  applicationStatus: 'new',
                  applicationDeadline,
                  notifiedAt: null,
                })
                .onConflictDoUpdate({
                  target: [listings.huntId, listings.seenListingId],
                  set: {
                    url: candidate.url ?? null,
                    title: candidate.title,
                    address: candidate.address ?? null,
                    municipality,
                    state,
                    postalCode: candidate.postalCode ?? null,
                    rawText: candidate.rawText,
                    extractedFeatures: evalResult.extractedFeatures,
                    judgeScore: evalResult.evaluation.score,
                    judgeTier: evalResult.evaluation.tier,
                    judgeSummary: evalResult.evaluation.plainEnglishSummary,
                    judgePros: evalResult.evaluation.pros,
                    judgeCons: evalResult.evaluation.cons,
                    verifyWithLandlord: evalResult.evaluation.verifyWithLandlord,
                    applicationDeadline,
                    ...(shouldResetNotify ? { notifiedAt: null } : {}),
                    updatedAt: candidateNow,
                  },
                });

              if (evalResult.evaluation.tier === 'strong') {
                stats.persistedStrong += 1;
              } else if (evalResult.evaluation.tier === 'possible') {
                stats.persistedPossible += 1;
              }
            });
            candidatesProcessed += 1;
            markEmailCandidate(candidate.inboundEmailId, 'completed');
          } catch (err) {
            markEmailCandidate(candidate.inboundEmailId, 'failed');
            recordSourceError({
              sourceId: source.id,
              adapterType: source.adapterType,
              externalId: candidate.externalId,
              stage: 'persist',
              code: 'PERSIST_FAILED',
              message: sanitizeErrorMessage(err),
            });
            options.onError?.(err, {
              huntId: hunt.id,
              sourceId: source.id,
              adapterType: source.adapterType,
              externalId: candidate.externalId,
              stage: 'persist',
              code: 'PERSIST_FAILED',
            });
          }
        }

        // Crash-safe ack: mark an inbound email processed only when every emitted candidate
        // completed cleanly (aborted or partially failed emails remain pending to retry).
        for (const [emailId, progress] of emailProgress) {
          if (progress.completed === progress.total && progress.failed === 0) {
            await db
              .update(inboundEmails)
              .set({
                status: 'processed',
                candidatesExtracted: progress.total,
                errorMessage: null,
                processedAt: nowFn(),
              })
              .where(eq(inboundEmails.id, emailId));
          }
        }

        const lastStatus =
          sourceErrorCount === 0 ? 'ok' : candidatesProcessed > 0 ? 'partial' : 'error';
        if (lastStatus === 'error' && !budgetHalted) {
          failedSources += 1;
        }
        await db
          .update(ingestionSources)
          .set({
            lastRunAt: nowFn(),
            lastStatus,
            lastError: firstSourceError,
          })
          .where(eq(ingestionSources.id, source.id));
      }
    } catch (err) {
      fatalError = true;
      errors.push({
        stage: 'runner',
        code: 'UNEXPECTED_ERROR',
        message: sanitizeErrorMessage(err),
      });
      throw err;
    } finally {
      completedAt = nowFn();
      try {
        await db
          .update(pipelineRuns)
          .set({
            completedAt,
            stats,
            tokenUsage,
            errors,
          })
          .where(eq(pipelineRuns.id, createdRun.id));
      } catch (err) {
        if (!fatalError) {
          finalizeError = err;
        }
      }
    }

    if (finalizeError !== undefined) {
      throw finalizeError;
    }

    const finalCompletedAt = completedAt ?? nowFn();
    const allSourcesFailed = attemptedSources > 0 && failedSources === attemptedSources;

    return {
      status: 'completed' as const,
      allSourcesFailed,
      run: {
        id: createdRun.id,
        huntId: hunt.id,
        trigger: options.trigger,
        startedAt,
        completedAt: finalCompletedAt,
        stats,
        tokenUsage,
        errors,
      },
    };
  });

  if (!lockOutcome.acquired) {
    return { status: 'skipped_locked', huntId: options.huntId };
  }
  return lockOutcome.result;
}
