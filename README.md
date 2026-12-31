# Housing Scout

An intelligent, senior-accessible affordable housing aggregation, evaluation, and collaborative triage platform built to surface affordable rentals, state-sponsored lotteries, and open waitlists across Long Island (Nassau & Suffolk), New York City (Queens & Brooklyn), and Greater Boston / Massachusetts.

> **Source Specification:** Parsed, reviewed, and structured for Spec-Driven Development (SDD) from the [Housing Scout — Product & Technical Specification](https://docs.google.com/document/d/1BZxLKc0pwJOtPRzdWI18xh-OWCQ_pHBrXuSpAk7Q5XU/edit?tab=t.0).

## Repository Layout (Spec-Driven Development)

```text
.
├── .nvmrc                                    # Node.js 26 Active LTS (>=26.0.0)
├── AGENTS.md                                 # Agentic coding rules & locked architectural invariants
├── specs/
│   ├── 00-overview.md                        # Product vision, senior persona, cost budget, monorepo map
│   ├── 01-data-model.md                      # PostgreSQL 18 + Drizzle schema, HUD table, constraints & indexes
│   ├── 02-auth-and-collaboration.md          # Better Auth, RBAC, 7-day capability invitations
│   ├── 03-hunt-setup-and-memory.md           # Setup Wizard, Memory v1, Stage 3 Miner & linear rollback
│   ├── 04-ingestion-adapters.md              # Strategy adapters, seen_listings hash gate, inbound email
│   ├── 05-evaluation-pipeline-and-ami.md     # Stage 1 Extractor, Hard Filter Gate, Stage 2 Judge, HUD AMI
│   ├── 06-api-contract.md                    # Fastify 5 + Zod API specification & webhook security
│   ├── 07-frontend-ux-and-digests.md         # Senior-friendly React 19 UI, voice notes, digests & HMAC links
│   ├── 08-observability-security-and-ops.md  # OpenTelemetry -> Sentry v11, Docker, Cloud Run Service/Job
│   ├── 09-milestones-and-tasks.md            # Small, testable increments (M1-M9) & exit verification gates
│   ├── 10-spec-review-and-open-decisions.md  # Review findings, applied fixes & locked owner decisions
│   └── 11-hunt-monitoring.md                 # Owner monitoring & debugging page (M8)
└── docs/
    └── adr/                                  # Architecture Decision Records (0001-0010)
```

## Planned Monorepo Workspace Blueprint (`M1+`)

```text
apps/
  api/        # Fastify 5 REST API, webhooks, Better Auth, production SPA host
  web/        # Vite + React 19 SPA (TanStack Router/Query, Tailwind, shadcn/ui)
  worker/     # Headless CLI / Cloud Run Job for nightly ingestion & digests
packages/
  db/         # Drizzle ORM schema, PostgreSQL 18 migrations, FY26 HUD seeds & queries
  shared/     # Shared Zod schemas, runtime enum tuples, timezone helpers & types
  pipeline/   # Ingestion adapters, Hard Filter, Gemini chains & synthetic evals
```

## Local Setup & API Keys

### Quick Start

1. Run `nvm use` (activates Node.js 26 Active LTS per `.nvmrc`).
2. Copy `.env.example` to `.env` (gitignored — never commit `.env`) and fill in the keys below:
   ```bash
   cp .env.example .env
   ```
3. Start PostgreSQL 18 and Mailpit:
   ```bash
   docker compose up -d
   ```
   > **Port conflict tip:** If a local Postgres instance is already listening on `5432`, set `POSTGRES_PORT=5433` in `.env` and update `DATABASE_URL` and `TEST_DATABASE_URL` to use `:5433` before running `docker compose up -d`.
4. Migrate, seed FY 2026 HUD income limits, and start the dev server (**Vite HMR** on `http://localhost:5173` + **API auto-reload** on `http://localhost:3000`):
   ```bash
   pnpm build
   node --env-file=.env packages/db/dist/migrate.js
   node --env-file=.env packages/db/dist/seed/run.js
   pnpm dev
   ```
   *(For a production-style single-origin server on `http://localhost:3000` serving the built SPA, run `node --env-file=.env --import ./apps/api/dist/instrument.js ./apps/api/dist/server.js` after `pnpm build`.)*

### Environment Keys Overview

| Variable(s) | Required Locally | Required in Prod | Purpose |
| :--- | :---: | :---: | :--- |
| `BETTER_AUTH_SECRET` | Yes | Yes | Signs session cookies and auth tokens |
| `WEB_APP_URL` | No | Yes (API & worker) | Public `https://` base URL for links in digest emails (falls back to `BETTER_AUTH_URL`) |
| `EMAIL_ACTION_SECRET` | No | No | Signs 7-day email vote/unsubscribe links (falls back to `BETTER_AUTH_SECRET`; set the same value on API and worker) |
| `BOOTSTRAP_ADMIN_EMAILS` | Yes (for sign-in) | Yes (initial owner) | Comma-separated allowlist for first owner sign-in |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Yes (for sign-in) | Yes | Google OAuth 2.0 authentication |
| `GOOGLE_GENERATIVE_AI_API_KEY` | M3+ only | Yes | Gemini API access for preference synthesis & evaluation |
| `RESEND_API_KEY` | No (uses Mailpit) | Yes | Outbound transactional & digest emails |
| `EMAIL_FROM` | No | Yes | Verified Resend sender address (a blank value uses a local placeholder) |
| `SENTRY_DSN` | No | Recommended | Error tracking & OTLP trace ingestion (API & worker) |
| `VITE_SENTRY_DSN` | No | Recommended | Browser tracing & `traceparent` propagation (`apps/web`) |

### Creating Each Key / Credential

#### 1. Better Auth Secret & Bootstrap Allowlist (`BETTER_AUTH_SECRET`, `BOOTSTRAP_ADMIN_EMAILS`)
- Generate a 32-byte random hex secret:
  ```bash
  openssl rand -hex 32
  ```
  (Or with Node: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`)
- Set `BOOTSTRAP_ADMIN_EMAILS` to a comma-separated list of Google email addresses allowed to create the initial owner account(s). Public sign-ups are disabled; any email not already in `users`, `BOOTSTRAP_ADMIN_EMAILS`, or `house_hunt_allowed_emails` is rejected with `403 INVITE_REQUIRED`.

#### 2. Google OAuth 2.0 (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`)
1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **Google Auth Platform** (or **APIs & Services → OAuth consent screen**):
   - Choose **External** user type and fill in the required app name and contact email fields.
   - If the app stays in **Testing** mode, add every Google account you plan to test with under **Test users**.
3. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins:**
     - `http://localhost:3000`
     - `http://localhost:5173` *(optional, if using the Vite dev server)*
   - **Authorized redirect URIs:**
     - Local: `http://localhost:3000/api/auth/callback/google`
     - Production: `https://<your-domain>/api/auth/callback/google`
4. Copy the generated **Client ID** and **Client Secret** into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, then restart the API server.

#### 3. Google Gemini API Key (`GOOGLE_GENERATIVE_AI_API_KEY`, needed for M3+)
1. Open [Google AI Studio](https://aistudio.google.com/apikey) and sign in with your Google account.
2. Click **Create API key**, select or create a Google Cloud project, and copy the key into `GOOGLE_GENERATIVE_AI_API_KEY`.
3. Default model IDs and spend guardrails in `.env.example`:
   - `LLM_MODEL_FAST=gemini-3.5-flash-lite`
   - `LLM_MODEL_REASONING=gemini-helium`
   - `LLM_MONTHLY_BUDGET_USD=10`

#### 4. Resend API Key (`RESEND_API_KEY`, production email)
- **Local development:** Leave `RESEND_API_KEY` empty. When `NODE_ENV` is not `production` (or no key is set), `createEmailSender()` sends mail via local Mailpit SMTP (`localhost:1025`). Inspect captured emails at `http://localhost:8025`.
- **Production:**
  1. Create an account at [Resend](https://resend.com/).
  2. Go to **Domains → Add Domain** and configure the requested DNS records (**SPF** and **DKIM**) until verified.
  3. Go to **API Keys → Create API Key**, choose **Sending access** (scoped to your verified domain), and copy the key into `RESEND_API_KEY`.

#### 5. Sentry DSN / OpenTelemetry (`SENTRY_DSN`, `VITE_SENTRY_DSN`, optional locally)
1. Create a project at [Sentry](https://sentry.io/) (or open an existing project).
2. Go to **Settings → Projects → \<project\> → Client Keys (DSN)** and copy the DSN value.
3. Paste it into `SENTRY_DSN` for `apps/api` and `apps/worker`. Setting `SENTRY_DSN` automatically configures both Sentry error tracking and OpenTelemetry OTLP trace export via `Sentry.getOtlpTracesEndpoint(dsn)` — no separate OTLP auth token is required.
4. Optionally set `VITE_SENTRY_DSN` to enable `@sentry/react` browser tracing and W3C `traceparent` header propagation in `apps/web`.
5. To inspect OpenTelemetry spans locally without Sentry, set `OTEL_LOG_CONSOLE=true` in `.env` (keep `OTEL_RECORD_LLM_IO=false` so personal preferences and listing text are not exported by default).

## Building in Small, Testable Increments

1. Run `nvm use` (activates Node.js 26 LTS per `.nvmrc`).
2. Follow [`specs/09-milestones-and-tasks.md`](./specs/09-milestones-and-tasks.md) sequentially across **Milestones M1–M9**, verifying each increment's automated test gate before advancing.
3. Keep [`AGENTS.md`](./AGENTS.md), [`specs/`](./specs/00-overview.md), and [`docs/adr/`](./docs/adr/README.md) synchronized with any schema or contract changes.
