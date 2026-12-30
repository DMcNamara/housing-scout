import { createDb, createPool } from '@housing-scout/db';
import { createEmailSender, resolveEmailActionSecret } from '@housing-scout/pipeline';
import * as Sentry from '@sentry/node';
import { shutdownTelemetry } from './instrument.js';
import { parseWorkerArgs, runDigestWorker, runWorker } from './runner.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';
const APP_BASE_URL =
  process.env.WEB_APP_URL ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000';

async function main(): Promise<void> {
  const args = parseWorkerArgs(process.argv.slice(2));
  const pool = createPool(DATABASE_URL);
  const db = createDb(pool);

  try {
    let anyFailed = false;

    if (args.mode === 'ingest' || args.mode === 'all') {
      const ingestSummary = await runWorker(db, { huntId: args.huntId });
      console.log(JSON.stringify({ event: 'worker.completed', mode: 'ingest', ...ingestSummary }));
      if (ingestSummary.failed > 0) {
        anyFailed = true;
      }
    }

    if (args.mode === 'digest' || args.mode === 'all') {
      const digestSummary = await runDigestWorker(db, {
        huntId: args.huntId,
        emailSender: createEmailSender(),
        appBaseUrl: APP_BASE_URL,
        emailActionSecret: resolveEmailActionSecret(),
      });
      console.log(JSON.stringify({ event: 'worker.completed', mode: 'digest', ...digestSummary }));
      if (digestSummary.failed > 0) {
        anyFailed = true;
      }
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
