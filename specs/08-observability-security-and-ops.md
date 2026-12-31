# 08 — Observability (OpenTelemetry -> Sentry), Security & Deployment Operations

> **Related ADRs:** [ADR-0001](../docs/adr/0001-postgresql-18-native-uuidv7.md), [ADR-0010](../docs/adr/0010-opentelemetry-first-tracing-to-sentry.md)

## 1. Distributed Tracing Architecture (OpenTelemetry -> Sentry v11)

OpenTelemetry (`@opentelemetry/sdk-node`) is the **single authoritative tracing pipeline** across both `apps/api` and `apps/worker`. Sentry (`@sentry/node` v11) acts as the error tracker and OTLP trace ingestion backend without running a duplicate tracing pipeline.

```mermaid
flowchart LR
    WEB["apps/web (@sentry/react)\nW3C traceparent + baggage"] --> API["apps/api (Fastify 5)\n@fastify/otel + @ai-sdk/otel"]
    WORKER["apps/worker (Cloud Run Job)\nOTel SDK + @ai-sdk/otel"] --> OTLP["OTLPTraceExporter\nBatchSpanProcessor"]
    API --> OTLP
    OTLP --> SENTRY["Sentry OTLP Endpoint\nSentry.getOtlpTracesEndpoint(dsn)"]
```

### 1.1 Preload Bootstrap (`instrument.ts` via Node `--import`)
Loaded before any application, Fastify, Drizzle, or AI SDK module via `node --import ./dist/instrument.js`:

1. **Resolve Exporter:**
   - When `SENTRY_DSN` is set: resolve endpoint config via `Sentry.getOtlpTracesEndpoint(dsn)` (passing both `url` and auth `headers` as required by `@sentry/node` v11 to `new OTLPTraceExporter(...)`).
   - Fallback: standard `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` if set, or `ConsoleSpanExporter` when `OTEL_LOG_CONSOLE=true` locally (no-op otherwise so local dev logs stay clean).
2. **Start OpenTelemetry SDK:**
   - Configure `BatchSpanProcessor` and W3C `TraceContext` + `Baggage` propagators.
   - Exclude `GET /health` from HTTP server span export to avoid noisy Cloud Run probe spans.
   - Redact `?token=` query parameters from Fastify request logs, OTel HTTP span attributes, and Sentry breadcrumbs/URLs so vote and unsubscribe tokens never leak into telemetry.
3. **Initialize Sentry v11 Without Duplicate Tracing:**
   - Call `Sentry.init({ dsn, enableOpenTelemetrySetup: false, integrations: [Sentry.openTelemetryIntegration()] })` (leaving `tracesSampleRate` and `tracesSampler` unset so Sentry correlates exceptions with active OTel spans without creating duplicate Sentry transactions).
4. **Fastify & AI SDK Instrumentation:**
   - Register `@fastify/otel` (`registerOnInitialization: true`, `recordExceptions: false`) paired with `Sentry.setupFastifyErrorHandler(app)`.
   - Register Vercel AI SDK v7 telemetry via `@ai-sdk/otel` (`import { registerTelemetry } from 'ai'; import { OpenTelemetry } from '@ai-sdk/otel'; registerTelemetry(new OpenTelemetry());`).
   - Pass explicit `telemetry: { functionId, recordInputs: recordLlmIo, recordOutputs: recordLlmIo }` (where `recordLlmIo = process.env.OTEL_RECORD_LLM_IO === 'true'`, default **`false`**) on all `generateText` calls so personal user preferences and listing payloads are not exported to external telemetry sinks by default.
5. **Frontend Context Propagation:**
   - `@sentry/react` attaches W3C `traceparent`, `sentry-trace`, and `baggage` headers to same-origin / configured API requests; Fastify CORS explicitly allows these headers.
6. **Graceful Shutdown & Worker Flush:**
   - On `SIGTERM` / `SIGINT` in `apps/api`—and unconditionally inside `finally` before `process.exit()` in `apps/worker`—await:
     1. `app.close()` (in API)
     2. `sdk.shutdown()` (flushes `BatchSpanProcessor` spans!)
     3. `Sentry.flush(2000)`
     4. Database pool `.end()`

---

## 2. Security & Privacy Controls Summary

| Control | Specification |
| :--- | :--- |
| **Income Privacy Boundary** | `annualGrossIncomeUsd` is stripped via TypeScript projection/redaction helper before every LLM call, non-owner API response, log line, and OTel span attribute. |
| **Prompt Injection Isolation** | Untrusted listing HTML/text, forwarded emails, and manual pastes are wrapped in `<listing_payload>` delimiters; pipeline LLMs run strictly as schema-validated JSON extractors/judges with **zero tools** registered. |
| **Scanner-Safe Email Links** | `GET /api/email-actions/vote` and `GET /api/email-actions/unsubscribe` perform zero state mutations; writes occur only on explicit `POST`/button submit after verification. |
| **Token Scrubbing** | `?token=` query params are scrubbed from Fastify logs, OTel spans, and Sentry events so vote/unsubscribe tokens never leak into telemetry. |
| **Google OAuth Allowlist Gate** | Public sign-ups are disabled. Account creation via Google OAuth requires an existing `users` row, `BOOTSTRAP_ADMIN_EMAILS` membership, or a row in `house_hunt_allowed_emails` (enforced in `databaseHooks.user.create.before`, returning `403 INVITE_REQUIRED`, and promoted to `house_hunt_members` in `user.create.after`). |
| **SSRF Defense (DNS-Rebinding Safe)** | Server-side URL fetchers enforce `https:`-only, connect-time IP pinning (`undici` `Agent` `lookup`) blocking `0.0.0.0/8`, RFC1918, `100.64.0.0/10`, loopback, link-local (`169.254.169.254`), and IPv4-mapped IPv6 (`::ffff:0:0/96`), max 3 validated redirects, `10s` timeout, and `2 MB` body ceiling. |
| **LLM Spend Circuit-Breaker** | Enforce `LLM_MONTHLY_BUDGET_USD` (and optional daily cap) checked against `pipeline_runs.token_usage` before invoking batch LLM stages, pausing gracefully with an Ops alert if reached. |

---

## 3. Containerization & Deployment Topology

### 3.1 Local Development (`docker-compose.yml`)
- **`postgres`:** `postgres:18-alpine`
  - **CRITICAL POSTGRES 18 NOTE:** Persistent volume MUST mount to `/var/lib/postgresql` (NOT `/var/lib/postgresql/data`, which changed in PostgreSQL 18 Docker images).
- **`mailpit`:** `axllent/mailpit` exposing SMTP (`1025`) and Web UI (`8025`) for local inspection of collaborator notifications and React Email daily digests.

### 3.2 Multi-Stage `Dockerfile`
Built around **`node:26-slim`** (Node.js 26 Active LTS) + **`pnpm` v12** (installed directly—Node 26 removed Corepack):
1. `base` / `deps`: Install `pnpm@12` directly (standalone binary or `npm install -g pnpm@12`), then run `pnpm install --frozen-lockfile`.
2. `build`: Compiles `packages/*`, `apps/web` static bundle, `apps/api`, and `apps/worker`.
3. `runtime-api` (default Cloud Run Service target): Ultra-lean production image containing `apps/api/dist`, compiled `apps/web/dist`, and production dependencies (**no Playwright/Chromium** so cold starts stay sub-second and memory fits inside `512 MiB`).
4. `runtime-worker` (Cloud Run Job target): Runs `node --import ./apps/worker/dist/instrument.js ./apps/worker/dist/index.js`; optionally layers Chromium only if `nys_housing` requires headless browser fallback.

### 3.3 Google Cloud Run, Cloud Scheduler & Timezone Consistency
- **Unified Timezone Invariant:** Containers run with `TZ=UTC` at the OS level and store all DB instants as `timestamptz`, while **all** business calendar and clock rules (lottery deadline cutoffs, daily digest due-checks, daily inbound email rate caps, and UI/email date formatting) evaluate via Node 26 `Temporal` (with `Intl.DateTimeFormat` fallback in `packages/shared` for older browsers) in each hunt's configured IANA `house_hunts.timezone` (default `'America/New_York'`).
- **Cloud Run Service (`housing-scout-api`):** Scales `0..2` instances (`512 MiB` RAM, 1 vCPU), serves SPA + `/api/*`, readiness probe at `GET /health`. Optional secrets `INBOUND_EMAIL_WEBHOOK_SECRET` and `RESEND_WEBHOOK_SECRET` authenticate `POST /api/webhooks/inbound-email`; optional env `INBOUND_EMAIL_DOMAIN` builds owner forwarding addresses.
  - Fastify's `trustProxy` trusts only the immediate peer (Cloud Run's TLS-terminating Google Frontend), so `request.protocol` is `https` and `request.ip` is the address the front end appended, never a client-supplied `X-Forwarded-For` entry.
- **Database Connection (`Neon PostgreSQL 18`):** Production uses the **direct** (non-`-pooler`) connection string because Drizzle migrations (`pg_advisory_lock`) and hunt runs (`pg_try_advisory_lock` in both `apps/api` and `apps/worker`) rely on session-scoped advisory locks. Cloud Run sets `DB_CONNECTION_TIMEOUT_MS=10000`, `DB_HEALTH_CHECK_TIMEOUT_MS=5000`, and `DB_POOL_MAX=5` for Neon cold-start tolerance.
- **Migration & Seed Job (`housing-scout-migrate`):** Deployments execute `node packages/db/dist/migrate.js && node packages/db/dist/seed/run.js` as a Cloud Run Job before rolling out `housing-scout-api` and `housing-scout-worker`.
- **Deploy Pipeline (`.github/workflows/deploy.yml` -> `scripts/deploy-cloudrun.sh`):** Runs after the `CI` workflow succeeds for a push to `main` and deploys the exact commit CI tested; it can also be started manually.
  - The workflow builds both images on the GitHub runner and pushes them to Artifact Registry tagged with the full commit SHA; the script then migrates and rolls out that tag. Run locally, the script deploys the image already pushed for the checked-out commit.
  - The deployer service account needs `roles/artifactregistry.writer` on the image repository, `roles/run.admin`, `roles/secretmanager.viewer`, and `roles/iam.serviceAccountUser` on the runtime service account.
  - `WEB_APP_URL`, `BETTER_AUTH_URL`, `EMAIL_FROM`, and `BOOTSTRAP_ADMIN_EMAILS` are optional after the first deploy: when unset, the script carries the live service's values forward so every revision starts with its final URLs. Setting only `WEB_APP_URL` also sets `BETTER_AUTH_URL` to it.
  - `BOOTSTRAP_ADMIN_EMAILS` is supplied as a GitHub Actions **secret**, because repository variables are printed unmasked in public job logs.
  - A failed gcloud lookup aborts the deploy; only a `NOT_FOUND` optional secret is treated as absent.
- **Cloud Run Job (`housing-scout-worker`):** Invoked by **Cloud Scheduler** (configured with IANA timezone `America/New_York`), using per-hunt `pg_try_advisory_lock(hashtext(hunt_id))` to prevent overlapping runs:
  - `WORKER_TASK_TIMEOUT_SECONDS` (default `900` in the deploy script) sets both the Cloud Run task timeout and the worker's own deadlines: it stops starting work 120 seconds before the timeout and cancels in-flight LLM calls 30 seconds before it (or both on `SIGTERM`), then exits non-zero so the job retry continues. `pipeline_runs.token_usage` is saved after every evaluation so interrupted runs still count toward `LLM_MONTHLY_BUDGET_USD`.
  - Early-morning ingestion + evaluation batch (`0 6 * * *` `America/New_York`).
  - Hourly digest sweep (`0 * * * *` `America/New_York`, bounded by each hunt's 2-hour window starting at `digest_time_local` and guarded by `last_digest_sent_local_date`). Digest runs in production require an `https://` `WEB_APP_URL` (or `BETTER_AUTH_URL`) for email links.
