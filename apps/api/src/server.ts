import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDbHealth, createDb, createPool } from '@housing-scout/db';
import { resolveEmailActionSecret } from '@housing-scout/pipeline';
import { buildApp } from './app.js';
import { createAuth } from './auth.js';
import { createEmailSender } from './email/sender.js';
import { shutdownTelemetry } from './instrument.js';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://housing:housing@localhost:5432/housing_scout';
const BETTER_AUTH_URL = process.env.BETTER_AUTH_URL ?? `http://localhost:${PORT}`;
const BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? 'dev-only-change-me-32-bytes-minimum';
const STATIC_DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../web/dist',
);

const pool = createPool(DATABASE_URL);
const db = createDb(pool);
const auth = createAuth({
  db,
  baseURL: BETTER_AUTH_URL,
  secret: BETTER_AUTH_SECRET,
});

const app = await buildApp({
  checkHealth: () => checkDbHealth(db),
  auth,
  db,
  emailSender: createEmailSender(),
  emailActionSecret: resolveEmailActionSecret(),
  appBaseUrl: process.env.WEB_APP_URL ?? BETTER_AUTH_URL,
  inboundEmailWebhookSecret: process.env.INBOUND_EMAIL_WEBHOOK_SECRET?.trim() || undefined,
  resendWebhookSecret: process.env.RESEND_WEBHOOK_SECRET?.trim() || undefined,
  inboundEmailDomain: process.env.INBOUND_EMAIL_DOMAIN?.trim() || undefined,
  staticDistDir: STATIC_DIST_DIR,
  logger: true,
});

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'Shutting down gracefully...');
  await app.close();
  await shutdownTelemetry();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

await app.listen({ port: PORT, host: HOST });
