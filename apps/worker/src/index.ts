import { createDb, createPool } from '@housing-scout/db';
import { createEmailSender, resolveEmailActionSecret } from '@housing-scout/pipeline';
import * as Sentry from '@sentry/node';
import { shutdownTelemetry } from './instrument.js';
import {
  createWorkerSignals,
  parseWorkerArgs,
  resolveAppBaseUrl,
  runDigestWorker,
  runWorker,
} from './runner.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';

async function main(): Promise<void> {
  const args = parseWorkerArgs(process.argv.slice(2));
  const terminate = new AbortController();
  process.once('SIGTERM', () => terminate.abort());
  const signals = createWorkerSignals(terminate.signal);
  const pool = createPool(DATABASE_URL);
  const db = createDb(pool);

  try {
    let anyFailed = false;

    if (args.mode === 'ingest' || args.mode === 'all') {
      const ingestSummary = await runWorker(db, {
        huntId: args.huntId,
        signal: signals.stop,
        evaluationSignal: signals.cancel,
      });
      console.log(JSON.stringify({ event: 'worker.completed', mode: 'ingest', ...ingestSummary }));
      if (ingestSummary.failed > 0) {
        anyFailed = true;
      }
    }

    if (args.mode === 'digest' || args.mode === 'all') {
      const digestSummary = await runDigestWorker(db, {
        huntId: args.huntId,
        emailSender: createEmailSender(),
        appBaseUrl: resolveAppBaseUrl(),
        emailActionSecret: resolveEmailActionSecret(),
        signal: signals.stop,
      });
      console.log(JSON.stringify({ event: 'worker.completed', mode: 'digest', ...digestSummary }));
      if (digestSummary.failed > 0) {
        anyFailed = true;
      }
    }

    if (signals.stop.aborted) {
      // Exit non-zero so the Cloud Run retry picks up whatever was not reached.
      console.error(JSON.stringify({ event: 'worker.stopped_early', mode: args.mode }));
      anyFailed = true;
    }

    if (anyFailed) {
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (err) {
  Sentry.captureException(err);
  console.error(
    JSON.stringify({
      event: 'worker.failed',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exitCode = 1;
} finally {
  await shutdownTelemetry();
}
