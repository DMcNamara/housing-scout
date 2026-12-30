import { type Database, eq, houseHunts } from '@housing-scout/db';
import {
  type AdapterRegistry,
  type evaluateCandidate as defaultEvaluateCandidate,
  type RunHuntIngestionResult,
  runHuntIngestion,
} from '@housing-scout/pipeline';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';

export interface WorkerArgs {
  mode: 'ingest';
  huntId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parses CLI flags for `apps/worker` (`--hunt-id <uuid>` or `--mode ingest`).
 */
export function parseWorkerArgs(argv: readonly string[]): WorkerArgs {
  let huntId: string | undefined;
  let mode: 'ingest' = 'ingest';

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
      if (value !== 'ingest') {
        throw new Error(`Unsupported --mode value: ${value ?? '(missing)'}`);
      }
      mode = 'ingest';
      i += 1;
    } else if (arg?.startsWith('--mode=')) {
      const value = arg.slice('--mode='.length);
      if (value !== 'ingest') {
        throw new Error(`Unsupported --mode value: ${value}`);
      }
      mode = 'ingest';
    }
  }

  return { mode, ...(huntId ? { huntId } : {}) };
}

export interface RunWorkerOptions {
  huntId?: string;
  adapters?: AdapterRegistry;
  evaluateCandidate?: typeof defaultEvaluateCandidate;
  now?: () => Date;
  budgetUsd?: number;
  signal?: AbortSignal;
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

  return summary;
}
