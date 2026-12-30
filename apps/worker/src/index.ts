import { createDb, createPool } from '@housing-scout/db';
import * as Sentry from '@sentry/node';
import { shutdownTelemetry } from './instrument.js';
import { parseWorkerArgs, runWorker } from './runner.js';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';

async function main(): Promise<void> {
  const args = parseWorkerArgs(process.argv.slice(2));
  const pool = createPool(DATABASE_URL);
  const db = createDb(pool);

  try {
    const summary = await runWorker(db, { huntId: args.huntId });
    console.log(JSON.stringify({ event: 'worker.completed', mode: args.mode, ...summary }));
    if (summary.failed > 0) {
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
