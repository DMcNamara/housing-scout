import { type Database, eq, houseHunts } from '@housing-scout/db';
import {
  type AdapterRegistry,
  type evaluateCandidate as defaultEvaluateCandidate,
  type EmailSender,
  type HuntDigestResult,
  pruneOldInboundEmailBodies,
  type RunHuntIngestionResult,
  runHuntIngestion,
  sendHuntDailyDigest,
} from '@housing-scout/pipeline';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';

export type WorkerMode = 'ingest' | 'digest' | 'all';

export interface WorkerArgs {
  mode: WorkerMode;
  huntId?: string;
}

const VALID_MODES = new Set<string>(['ingest', 'digest', 'all']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parses CLI flags for `apps/worker` (`--hunt-id <uuid>` and `--mode ingest|digest|all`).
 */
export function parseWorkerArgs(argv: readonly string[]): WorkerArgs {
  let huntId: string | undefined;
  let mode: WorkerMode = 'ingest';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--hunt-id') {
      const value = argv[i + 1];
      if (!value || !UUID_RE.test(value)) {
        throw new Error(`Invalid --hunt-id value: ${value ?? '(missing)'}`);
      }
      huntId = value;
      i += 1;
    } else if (arg?.startsWith('--hunt-id=')) {
      const value = arg.slice('--hunt-id='.length);
      if (!UUID_RE.test(value)) {
        throw new Error(`Invalid --hunt-id value: ${value}`);
      }
      huntId = value;
    } else if (arg === '--mode') {
      const value = argv[i + 1];
      if (!value || !VALID_MODES.has(value)) {
        throw new Error(`Unsupported --mode value: ${value ?? '(missing)'}`);
      }
      mode = value as WorkerMode;
      i += 1;
    } else if (arg?.startsWith('--mode=')) {
      const value = arg.slice('--mode='.length);
      if (!VALID_MODES.has(value)) {
        throw new Error(`Unsupported --mode value: ${value}`);
      }
      mode = value as WorkerMode;
    }
  }

  return { mode, ...(huntId ? { huntId } : {}) };
}

/** Stop starting new work this long before Cloud Run ends the task. */
const STOP_MARGIN_SECONDS = 120;
/** Cancel in-flight LLM calls this long before Cloud Run ends the task. */
const CANCEL_MARGIN_SECONDS = 30;

export interface WorkerSignals {
  /** Finish the current candidate or hunt, then stop. */
  stop: AbortSignal;
  /** Also cancel the in-flight evaluation. */
  cancel: AbortSignal;
}

/**
 * Builds shutdown signals from `WORKER_TASK_TIMEOUT_SECONDS` (the Cloud Run task timeout) and
 * `terminate` (SIGTERM), so a run records its results before the process is killed.
 */
export function createWorkerSignals(
  terminate: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): WorkerSignals {
  const raw = env.WORKER_TASK_TIMEOUT_SECONDS?.trim();
  if (!raw) {
    return { stop: terminate, cancel: terminate };
  }
  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds <= STOP_MARGIN_SECONDS || seconds > 86_400) {
    throw new Error(
      `WORKER_TASK_TIMEOUT_SECONDS must be a whole number from ${STOP_MARGIN_SECONDS + 1} to 86400.`,
    );
  }
  const before = (marginSeconds: number) =>
    AbortSignal.any([terminate, AbortSignal.timeout((seconds - marginSeconds) * 1000)]);
  return { stop: before(STOP_MARGIN_SECONDS), cancel: before(CANCEL_MARGIN_SECONDS) };
}

export interface RunWorkerOptions {
  huntId?: string;
  adapters?: AdapterRegistry;
  evaluateCandidate?: typeof defaultEvaluateCandidate;
  now?: () => Date;
  budgetUsd?: number;
  signal?: AbortSignal;
  evaluationSignal?: AbortSignal;
}

export interface WorkerHuntOutcome {
  huntId: string;
  status: RunHuntIngestionResult['status'] | 'failed';
  fetched?: number;
  skippedSeen?: number;
  persistedStrong?: number;
  persistedPossible?: number;
  errorCount?: number;
}

export interface WorkerSummary {
  totalHunts: number;
  completed: number;
  skippedLocked: number;
  failed: number;
  results: WorkerHuntOutcome[];
}

const tracer = trace.getTracer('housing-scout-worker');

/**
 * Executes scheduled ingestion across active hunts (or a single `--hunt-id`).
 * Each hunt runs sequentially under its own `pg_try_advisory_lock` and OTel span
 * with strictly non-PII attributes (never `annualGrossIncomeUsd`).
 */
export async function runWorker(
  db: Database,
  options: RunWorkerOptions = {},
): Promise<WorkerSummary> {
  const huntRows = options.huntId
    ? await db
        .select({ id: houseHunts.id })
        .from(houseHunts)
        .where(eq(houseHunts.id, options.huntId))
    : await db.select({ id: houseHunts.id }).from(houseHunts).where(eq(houseHunts.isActive, true));

  const summary: WorkerSummary = {
    totalHunts: huntRows.length,
    completed: 0,
    skippedLocked: 0,
    failed: 0,
    results: [],
  };

  for (const hunt of huntRows) {
    if (options.signal?.aborted) break;
    await tracer.startActiveSpan('worker.hunt.ingest', async (span) => {
      span.setAttribute('hunt.id', hunt.id);
      try {
        const result = await runHuntIngestion(db, {
          huntId: hunt.id,
          trigger: 'scheduled',
          adapters: options.adapters,
          evaluateCandidate: options.evaluateCandidate,
          onError(err, ctx) {
            Sentry.captureException(err, {
              tags: {
                stage: ctx.stage,
                code: ctx.code,
                ...(ctx.adapterType ? { adapterType: ctx.adapterType } : {}),
              },
            });
          },
          now: options.now,
          budgetUsd: options.budgetUsd,
          signal: options.signal,
          evaluationSignal: options.evaluationSignal,
        });

        if (result.status === 'completed') {
          const { stats, errors } = result.run;
          span.setAttribute('pipeline.fetched', stats.fetched);
          span.setAttribute('pipeline.skipped_seen', stats.skippedSeen);
          span.setAttribute('pipeline.persisted_strong', stats.persistedStrong);
          span.setAttribute('pipeline.persisted_possible', stats.persistedPossible);
          span.setAttribute('pipeline.error_count', errors.length);

          if (result.allSourcesFailed) {
            span.setAttribute('pipeline.status', 'failed');
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: 'All sources failed during hunt ingestion.',
            });
            summary.failed += 1;
            summary.results.push({
              huntId: hunt.id,
              status: 'failed',
              fetched: stats.fetched,
              skippedSeen: stats.skippedSeen,
              persistedStrong: stats.persistedStrong,
              persistedPossible: stats.persistedPossible,
              errorCount: errors.length,
            });
          } else {
            span.setAttribute('pipeline.status', result.status);
            span.setStatus({ code: SpanStatusCode.OK });
            summary.completed += 1;
            summary.results.push({
              huntId: hunt.id,
              status: 'completed',
              fetched: stats.fetched,
              skippedSeen: stats.skippedSeen,
              persistedStrong: stats.persistedStrong,
              persistedPossible: stats.persistedPossible,
              errorCount: errors.length,
            });
          }
        } else if (result.status === 'skipped_locked') {
          span.setAttribute('pipeline.status', result.status);
          span.setStatus({ code: SpanStatusCode.OK });
          summary.skippedLocked += 1;
          summary.results.push({ huntId: hunt.id, status: 'skipped_locked' });
        } else {
          span.setAttribute('pipeline.status', result.status);
          span.setStatus({ code: SpanStatusCode.OK });
          summary.results.push({ huntId: hunt.id, status: result.status });
        }
      } catch (err) {
        Sentry.captureException(err);
        span.recordException(err instanceof Error ? err : new Error(String(err)));
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute('pipeline.status', 'failed');
        summary.failed += 1;
        summary.results.push({ huntId: hunt.id, status: 'failed' });
      } finally {
        span.end();
      }
    });
  }

  // Reclaim raw inbound email bodies older than 30 days without failing the ingest run.
  await tracer.startActiveSpan('worker.inbound_email.prune', async (span) => {
    try {
      const prunedCount = await pruneOldInboundEmailBodies(db, { now: options.now?.() });
      span.setAttribute('inbound_email.pruned_count', prunedCount);
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (err) {
      Sentry.captureException(err, { tags: { stage: 'inbound_email_prune' } });
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({ code: SpanStatusCode.ERROR });
    } finally {
      span.end();
    }
  });

  return summary;
}

/**
 * Resolves the public base URL for digest links (`WEB_APP_URL` -> `BETTER_AUTH_URL`).
 * In production, throws unless it is an `https:` URL so digests never ship dead localhost links.
 */
export function resolveAppBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.WEB_APP_URL?.trim() || env.BETTER_AUTH_URL?.trim() || '';
  if (env.NODE_ENV === 'production' && !candidate.startsWith('https://')) {
    throw new Error(
      'WEB_APP_URL (or BETTER_AUTH_URL) must be an https:// URL to send digests in production.',
    );
  }
  return candidate || 'http://localhost:3000';
}

export interface RunDigestWorkerOptions {
  huntId?: string;
  emailSender: EmailSender;
  appBaseUrl: string;
  emailActionSecret: string;
  now?: () => Date;
  windowMinutes?: number;
  signal?: AbortSignal;
}

export interface DigestWorkerSummary {
  totalHunts: number;
  sent: number;
  skippedOutsideWindow: number;
  skippedAlreadySent: number;
  skippedNoListings: number;
  skippedNoRecipients: number;
  skippedLocked: number;
  failed: number;
  results: HuntDigestResult[];
}

/**
 * Evaluates and dispatches daily digest emails across active hunts (or a single `--hunt-id`).
 * Each hunt runs sequentially under its own `pg_try_advisory_lock` and OTel span
 * with strictly non-PII attributes.
 */
export async function runDigestWorker(
  db: Database,
  options: RunDigestWorkerOptions,
): Promise<DigestWorkerSummary> {
  const huntRows = options.huntId
    ? await db
        .select({ id: houseHunts.id })
        .from(houseHunts)
        .where(eq(houseHunts.id, options.huntId))
    : await db.select({ id: houseHunts.id }).from(houseHunts).where(eq(houseHunts.isActive, true));

  const summary: DigestWorkerSummary = {
    totalHunts: huntRows.length,
    sent: 0,
    skippedOutsideWindow: 0,
    skippedAlreadySent: 0,
    skippedNoListings: 0,
    skippedNoRecipients: 0,
    skippedLocked: 0,
    failed: 0,
    results: [],
  };

  for (const hunt of huntRows) {
    if (options.signal?.aborted) break;
    await tracer.startActiveSpan('worker.hunt.digest', async (span) => {
      span.setAttribute('hunt.id', hunt.id);
      try {
        const result = await sendHuntDailyDigest(db, {
          huntId: hunt.id,
          emailSender: options.emailSender,
          appBaseUrl: options.appBaseUrl,
          emailActionSecret: options.emailActionSecret,
          now: options.now,
          windowMinutes: options.windowMinutes,
          onError(err, ctx) {
            Sentry.captureException(err, {
              tags: {
                stage: 'digest_send',
                huntId: ctx.huntId,
              },
            });
          },
        });

        span.setAttribute('digest.status', result.status);
        summary.results.push(result);

        switch (result.status) {
          case 'sent':
            span.setAttribute('digest.listings_count', result.listingsIncluded);
            span.setAttribute('digest.recipients_sent', result.recipientsSent);
            span.setAttribute('digest.recipients_failed', result.recipientsFailed);
            span.setStatus({ code: SpanStatusCode.OK });
            summary.sent += 1;
            break;
          case 'skipped_outside_window':
            span.setStatus({ code: SpanStatusCode.OK });
            summary.skippedOutsideWindow += 1;
            break;
          case 'skipped_already_sent':
            span.setStatus({ code: SpanStatusCode.OK });
            summary.skippedAlreadySent += 1;
            break;
          case 'skipped_no_listings':
            span.setStatus({ code: SpanStatusCode.OK });
            summary.skippedNoListings += 1;
            break;
          case 'skipped_no_recipients':
            span.setStatus({ code: SpanStatusCode.OK });
            summary.skippedNoRecipients += 1;
            break;
          case 'skipped_locked':
            span.setStatus({ code: SpanStatusCode.OK });
            summary.skippedLocked += 1;
            break;
          case 'skipped_inactive':
            span.setStatus({ code: SpanStatusCode.OK });
            break;
          case 'failed':
            span.setAttribute('digest.listings_count', result.listingsIncluded);
            span.setAttribute('digest.recipients_sent', result.recipientsSent);
            span.setAttribute('digest.recipients_failed', result.recipientsFailed);
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message: 'All digest email deliveries failed.',
            });
            summary.failed += 1;
            break;
        }
      } catch (err) {
        Sentry.captureException(err);
        span.recordException(err instanceof Error ? err : new Error(String(err)));
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute('digest.status', 'failed');
        summary.failed += 1;
        summary.results.push({
          huntId: hunt.id,
          status: 'failed',
          windowStartLocalDate: '',
          listingsIncluded: 0,
          strongCount: 0,
          possibleCount: 0,
          remainingCount: 0,
          recipientsSent: 0,
          recipientsFailed: 0,
          errors: [
            {
              userId: '',
              message: err instanceof Error ? err.message : String(err),
            },
          ],
        });
      } finally {
        span.end();
      }
    });
  }

  // Reclaim raw inbound email bodies older than 30 days without failing the ingest run.
  await tracer.startActiveSpan('worker.inbound_email.prune', async (span) => {
    try {
      const prunedCount = await pruneOldInboundEmailBodies(db, { now: options.now?.() });
      span.setAttribute('inbound_email.pruned_count', prunedCount);
      span.setStatus({ code: SpanStatusCode.OK });
    } catch (err) {
      Sentry.captureException(err, { tags: { stage: 'inbound_email_prune' } });
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({ code: SpanStatusCode.ERROR });
    } finally {
      span.end();
    }
  });

  return summary;
}
