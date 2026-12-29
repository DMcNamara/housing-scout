# AGENTS.md — Housing Scout Spec-Driven Development Guide

Housing Scout is a senior-accessible affordable housing aggregation, evaluation, and collaboration platform designed for a 70-year-old low-income renter (initially targeting Long Island, Queens/Brooklyn, and Greater Boston).

## 1. Spec-Driven Development (SDD) Workflow

All implementation work MUST treat `specs/` and `docs/adr/` as the authoritative source of truth:

1. **Read Before Coding:** Before implementing any milestone or feature, read the relevant specification(s) in `specs/` and any linked Architecture Decision Records in `docs/adr/`.
2. **Small, Testable Increments:** Execute milestones (`M1`–`M9` in `specs/09-milestones-and-tasks.md`) as small, independently verifiable slices. Never advance past a milestone until its automated tests and exit checks pass.
3. **Update Specs With Code:** Whenever an API route, Zod schema, database column, filter rule, or architectural decision changes, update the corresponding file in `specs/` (and add or supersede an ADR in `docs/adr/`) in the same change.

## 2. Locked Technical Invariants

- **Runtime, Package Manager & Tooling:** **Node.js 26 Active LTS** (`>=26.0.0`, pinned in `.nvmrc`; always activate via `nvm use`), **`pnpm` v12** workspaces (installed directly—never via Corepack, which was removed in Node 25/26), strictly **ESM** (`"type": "module"` across all packages), **TypeScript 7 (`7.1+`)**, **Biome** for linting/formatting, and **Vitest v5** for testing.
- **Monorepo Layout:**
  - `apps/api` — Fastify 5 (`fastify-type-provider-zod` v7+ with Zod v4 `>=4.2`), Better Auth, REST API, webhooks, static SPA serving in production.
  - `apps/web` — Vite 8 (Rolldown) + React 19, TypeScript, TanStack Router v1, TanStack Query v5, Tailwind CSS v4, `shadcn/ui`.
  - `apps/worker` — Headless CLI / Cloud Run Job entrypoint for nightly ingestion, deduplication, LLM evaluation, and digest dispatch.
  - `packages/db` — Drizzle ORM `0.45.x` stable (`@better-auth/drizzle-adapter`), PostgreSQL 18 schema (`uuidv7()` primary keys, `text` + `CHECK` constraints instead of `pgEnum`), migrations, static FY 2026 HUD income limit seeds, and query helpers.
  - `packages/shared` — Shared runtime `as const` tuples, Zod v4 (`>=4.2`) schemas, TypeScript types, and IANA timezone utilities.
  - `packages/pipeline` — `IngestionAdapter` implementations, deterministic Hard Filter Gate, LLM prompts/chains, and synthetic evaluation datasets (`packages/pipeline/evals/`).
- **LLM Invocation & Privacy:**
  - Use Vercel AI SDK v7 (`ai` + `@ai-sdk/google` + `@ai-sdk/otel`, strictly ESM) via `generateText({ instructions, output: Output.object({ schema }), telemetry: { functionId, recordInputs: false, recordOutputs: false } })` so OpenTelemetry spans emit reliably without leaking prompt payloads (never `generateObject()`, `system`, or `experimental_telemetry`).
  - Configure model IDs via environment/config defaulting to `LLM_MODEL_FAST=gemini-3.5-flash-lite` and `LLM_MODEL_REASONING=gemini-helium` (never use deprecated `gemini-2.5-*` models).
  - **Strict Income Privacy Boundary:** `annualGrossIncomeUsd` MUST NEVER enter any LLM prompt, tool payload, non-owner API response, or telemetry attribute. Compute financial/AMI eligibility exclusively inside deterministic TypeScript/SQL against `hud_income_limits`.
  - **Prompt Injection Isolation:** Wrap all untrusted listing text, HTML/email bodies, and user pastes inside `<listing_payload>` delimiter tags with explicit non-instruction system rules; pipeline LLM calls have zero tool-execution capabilities.
- **Consistent Timezone Handling:**
  - Persist all instants as UTC `timestamptz` in PostgreSQL.
  - Every `house_hunts` record stores a validated IANA `timezone` (default `'America/New_York'`), `digest_time_local` (`'HH:mm'`, default `'08:00'`), and `last_digest_sent_local_date` (`date`).
  - Evaluate all calendar/clock boundaries—lottery deadlines (`23:59:59` local), daily digest scheduling, inbound email daily caps, and human-facing date strings—strictly in `house_hunts.timezone` (never raw server UTC dates or raw UTC cron strings).
- **Memory Safety & Security Rules:**
  - **Invite-Only Closed Sign-Up:** Public web sign-ups are disabled. Enforce admission (`users` row, `BOOTSTRAP_ADMIN_EMAILS`, or valid `house_hunt_invitations` via `hs_invite_token` cookie / matching `invited_email`) in **both** Magic Link pre-send and Better Auth `databaseHooks.user.create.before` (`403 INVITE_REQUIRED`); atomically consume invites on new-user signup.
  - **Owner-Only `hard_constraint` Mutation:** Stage 3 auto-mining MUST NEVER add, modify, or delete `hard_constraint` rules; only explicit `owner` actions may mutate `hard_constraint` rules.
  - `GET` endpoints (especially `/api/email-actions/vote`) MUST NEVER mutate database state (protects against enterprise email link scanners).
  - Server-side URL fetching (`manual` adapter and scrapers) MUST enforce HTTPS-only and block private/loopback/link-local IP ranges (`169.254.169.254`, RFC1918, IPv6 local) across redirects to prevent Cloud Run metadata SSRF.
  - PostgreSQL 18 local Docker containers MUST mount persistent volumes to `/var/lib/postgresql` (NOT `/var/lib/postgresql/data`).
- **Senior Accessibility Standard:**
  - Target WCAG 2.2 AAA ergonomics for a 70-year-old user: minimum `18px` (`1.125rem`) base body copy, `48x48px` minimum interactive hit targets, `>= 7:1` primary text contrast, plain-English summaries (`<= 400` chars, zero housing-policy jargon without inline explanation), and zero hover-only or auto-dismissing critical UI.

## 3. Specification Map

| File | Scope |
| :--- | :--- |
| `specs/00-overview.md` | Vision, personas, senior accessibility standards, cost ceilings, monorepo boundaries |
| `specs/01-data-model.md` | PostgreSQL 18 + Drizzle tables, FY2026 HUD table, constraints, indexes, retention rules |
| `specs/02-auth-and-collaboration.md` | Better Auth, RBAC (`owner`/`editor`/`viewer`), 7-day capability invites |
| `specs/03-hunt-setup-and-memory.md` | Setup Wizard, Memory v1 synthesis, Stage 3 Miner, `hard_constraint` lock & rollback |
| `specs/04-ingestion-adapters.md` | `IngestionAdapter` contract, `seen_listings` hash gate, inbound email & regional scrapers |
| `specs/05-evaluation-pipeline-and-ami.md` | Stage 1 Extractor, 7 Hard Filter rules, Stage 2 Judge, eval harness, v1/v2 HUD AMI |
| `specs/06-api-contract.md` | Fastify 5 routes, Zod request/response schemas, RBAC guards, webhook auth |
| `specs/07-frontend-ux-and-digests.md` | React 19 views, voice feedback, React Email daily digests, 7-day HMAC voting |
| `specs/08-observability-security-and-ops.md` | OTel -> Sentry v11 tracing, Docker multi-stage build (Node 26), Cloud Run Service & Job |
| `specs/09-milestones-and-tasks.md` | Small, testable vertical increments (`M1`–`M9`), dependencies, and exit gates |
| `specs/10-spec-review-and-open-decisions.md` | Architectural review findings, resolved errata, and locked decision log |
| `docs/adr/0001..0010-*.md` | Architecture Decision Records |
