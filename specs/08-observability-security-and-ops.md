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
   - Exclude `GET /healthz` from HTTP server span export to avoid noisy Cloud Run probe spans.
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
| **Scanner-Safe Email Links** | `GET /api/email-actions/vote` performs zero state mutations; only `POST /api/email-actions/vote` writes votes after verifying HMAC-SHA256 integrity, 7-day `exp`, and live `editor+` membership. |
| **Invite-Only Auth Gate** | Public sign-ups are disabled on `/login`. Account creation requires an existing `users` row, `BOOTSTRAP_ADMIN_EMAILS` membership, or a valid `house_hunt_invitations` row (`hs_invite_token` 15-min `HttpOnly` cookie or matching `invited_email`). Enforced before Magic Link dispatch (protects Resend quota) and in Better Auth `databaseHooks.user.create.before` (`403 INVITE_REQUIRED`), with atomic invite consumption in `user.create.after`. |
| **Capability Invite Hashing** | Raw 7-day invitation tokens exist only in outbound email URLs; PostgreSQL stores only `sha256(token)`. |
| **SSRF Defense** | Server-side URL fetchers enforce `https:`-only, DNS resolution checks blocking RFC1918/loopback/link-local (`169.254.169.254`), max 3 validated redirects, `10s` timeout, and `2 MB` body ceiling. |
| **Webhook Verification** | Cryptographic signature verification (Svix HMAC for Resend Inbound; HMAC/shared secret for Cloudflare Email Workers) + `provider_message_id` replay deduplication + daily per-hunt volume cap. |

---

## 3. Containerization & Deployment Topology

### 3.1 Local Development (`docker-compose.yml`)
- **`postgres`:** `postgres:18-alpine`
  - **CRITICAL POSTGRES 18 NOTE:** Persistent volume MUST mount to `/var/lib/postgresql` (NOT `/var/lib/postgresql/data`, which changed in PostgreSQL 18 Docker images).
- **`mailpit`:** `axllent/mailpit` exposing SMTP (`1025`) and Web UI (`8025`) for local inspection of Magic Links, collaborator invitations, and React Email daily digests.

### 3.2 Multi-Stage `Dockerfile`
Built around **`node:26-slim`** (Node.js 26 Active LTS) + **`pnpm` v12** (installed directly—Node 26 removed Corepack):
1. `base` / `deps`: Install `pnpm@12` directly (standalone binary or `npm install -g pnpm@12`), then run `pnpm install --frozen-lockfile`.
2. `build`: Compiles `packages/*`, `apps/web` static bundle, `apps/api`, and `apps/worker`.
3. `runtime-api` (default Cloud Run Service target): Ultra-lean production image containing `apps/api/dist`, compiled `apps/web/dist`, and production dependencies (**no Playwright/Chromium** so cold starts stay sub-second and memory fits inside `512 MiB`).
4. `runtime-worker` (Cloud Run Job target): Runs `node --import ./apps/worker/dist/instrument.js ./apps/worker/dist/index.js`; optionally layers Chromium only if `nys_housing` requires headless browser fallback.

### 3.3 Google Cloud Run, Cloud Scheduler & Timezone Consistency
- **Unified Timezone Invariant:** Containers run with `TZ=UTC` at the OS level and store all DB instants as `timestamptz`, while **all** business calendar and clock rules (lottery deadline cutoffs, daily digest due-checks, daily inbound email rate caps, and UI/email date formatting) evaluate via Node 26 `Temporal` / `Intl` in each hunt's configured IANA `house_hunts.timezone` (default `'America/New_York'`).
- **Cloud Run Service (`housing-scout-api`):** Scales `0..2` instances (`512 MiB` RAM, 1 vCPU), serves SPA + `/api/*`.
- **Cloud Run Job (`housing-scout-worker`):** Invoked by **Cloud Scheduler** (configured with IANA timezone `America/New_York`):
  - Early-morning ingestion + evaluation batch (`0 6 * * *` `America/New_York`).
  - Digest dispatch sweep (`0 8 * * *` `America/New_York`, or hourly `0 * * * *` when hunts customize `digest_time_local`, idempotently guarded by `last_digest_sent_local_date`).
