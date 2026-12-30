import { shutdownTelemetry } from './instrument.js';

async function main(): Promise<void> {
  // Scheduled ingestion, deduplication, and digest worker logic lands in M6/M7.
  console.log('Housing Scout worker placeholder (M2 telemetry wired).');
}

try {
  await main();
} finally {
  await shutdownTelemetry();
}
