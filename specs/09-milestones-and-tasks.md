# 09 — Incremental Development Milestones & Testable Slices (v1 MVP)

To keep risk low and ship a working MVP quickly, Housing Scout v1 is divided into **8 small, independently testable increments (`M1`–`M8`, plus `M3.5` Walking Skeleton Deploy)**.

## Milestone Dependency Graph

```mermaid
flowchart TD
    M1["M1: Monorepo, 13-Table Schema & HUD Seed"] --> M2["M2: Tracing & Google OAuth Allowlist"]
    M2 --> M3["M3: Hunt Setup Wizard, RBAC & Preferences"]
    M3 --> M35["M3.5: Walking Skeleton Cloud Run Deploy"]
    M3 --> M4["M4: 2-Stage Pipeline, Hard Filters & Evals"]
    M4 --> M5["M5: Manual Ingest & Accessible Triage Feed"]
    M4 --> M6["M6: LIHP Adapter, seen_listings & Scheduled Worker"]
    M5 --> M7["M7: Daily Digest Email & 7-Day Zero-Login Voting"]
    M6 --> M7
    M7 --> M8["M8: Hunt Monitoring & Debugging"]
```

---

## M1 — Monorepo Skeleton, Postgres 18 Schema & FY 2026 HUD Seed

- [x] Initialize `pnpm-workspace.yaml` (**`pnpm` v12**, no Corepack), `.nvmrc` (`26` — Node.js 26 Active LTS), ESM (`"type": "module"` across all packages), **TypeScript 7 (`7.1+`)** `tsconfig.base.json`, **Biome** linter/formatter, and **Vitest v5** test runner.
- [x] Configure `docker-compose.yml` with `postgres:18-alpine` (volume mounted at `/var/lib/postgresql`) and `axllent/mailpit`.
- [x] Implement `packages/shared`: shared `as const` categorical tuples, IANA timezone helpers (Node 26 `Temporal` + `Intl` fallback + bounded 2-hour digest window), and core **Zod v4 (`>=4.2`)** schemas (`StructuredCriteriaSchema`, `HouseHuntMemoryDocSchema`, `ExtractedFeaturesSchema`).
- [x] Implement `packages/db`: **Drizzle ORM `0.45.x` stable** 13-table schema (`uuidv7Pk()`, `enumCheck()`, plural Better Auth tables, `house_hunts` with `preferences_doc`/`rendered_prompt`, `house_hunt_allowed_emails`, `listings.postal_code`, nullable `listing_feedback.rating` with CHECK, `hud_income_limits`) + single initial migration (`0000_initial_schema.sql`).
- [x] Implement `packages/db/src/seed/hud-fy2026.ts` seeding static FY 2026 HUD Section 8 & LIHTC income limits (including `40/70/100/120/130` MTSP/LIHTC bands) for Nassau-Suffolk, NYC Metro (Queens/Brooklyn), and Greater Boston.
- [x] Scaffold minimal `apps/api` (Fastify 5 + `fastify-type-provider-zod` v7+, `GET /health` checking `SELECT 1`) + minimal `apps/web` **Vite 8 (Rolldown)** + React 19 + **Tailwind CSS v4** shell + multi-stage `Dockerfile` (`node:26-slim`, direct `pnpm@12`, `runtime-api` and `runtime-worker` targets).
- [x] Configure GitHub Actions CI (`.github/workflows/ci.yml`) running `pnpm lint`, `pnpm build`, `pnpm typecheck` (including `src/__tests__`), `pnpm test:unit`, Postgres 18 `pnpm test:integration` (dedicated test database), and Docker build + runtime smoke tests for both `runtime-api` and `runtime-worker` targets.

**M1 Verification Gate:**
- `pnpm test` builds fresh workspace outputs first, then verifies Zod schemas, `Temporal` + `Intl`-fallback timezone helpers, wrapping digest window, Drizzle migration against a dedicated Postgres 18 test database, `uuidv7()` generation, `house_hunt_allowed_emails` uniqueness, nullable `listing_feedback.rating` CHECK, defaults, indexes, and FY 2026 HUD seed lookups.
- FK delete-behavior test verifies `DELETE FROM ingestion_sources` (with a `seen_listings` row that has no `listings` row) and `DELETE FROM seen_listings` are blocked when referenced (`NO ACTION`), `DELETE FROM users` is blocked while owning a hunt (`RESTRICT`), and `DELETE FROM house_hunts` cascades cleanly end-to-end.
- Both Docker targets (`runtime-api` and `runtime-worker`) build cleanly in CI, `runtime-worker` runs cleanly, and `runtime-api` returns `200 { status: "ok", database: "up" }` on `GET /health`.

---

## M2 — Distributed Tracing & Google OAuth Allowlist Auth

- [x] Implement `instrument.ts` (`--import` preload) wiring `@opentelemetry/sdk-node` -> `OTLPTraceExporter` -> `@sentry/node` v11 (`enableOpenTelemetrySetup: false`, `openTelemetryIntegration()`), `@fastify/otel` (excluding `/health`), `?token=` scrubbing across logs/OTel/Sentry, and graceful `SIGTERM` flush.
- [x] Implement `EmailSender` interface with `SmtpMailpitEmailSender` (local/VPS) and `ResendEmailSender` (cloud, outbound-only).
- [x] Integrate Better Auth (`drizzleAdapter(db, { provider: 'pg', usePlural: true })`) with **Google OAuth 2.0 only**, closed allowlist enforcement (`BOOTSTRAP_ADMIN_EMAILS` + `users` + `house_hunt_allowed_emails` checked in `databaseHooks.user.create.before`, returning `403 INVITE_REQUIRED`; promoted to `house_hunt_members` in `user.create.after`).
- [x] Build senior-accessible `/login` UI (`18px+` base typography, `>= 48px` targets, single **Continue with Google** button, zero public "Sign Up" flow, plain-English `INVITE_REQUIRED` message) and `@sentry/react` W3C `traceparent` propagation.

**M2 Verification Gate:**
- Integration test confirms an email in `BOOTSTRAP_ADMIN_EMAILS` or `house_hunt_allowed_emails` signs in and is promoted to `house_hunt_members`, while an unlisted email is rejected with `403 INVITE_REQUIRED` (`0` `users` rows created).
- `vitest-axe` / `axe-core` passes with zero serious/critical violations on `/login`.

---

## M3 — Hunt Setup Wizard, RBAC & Preferences Synthesis

- [x] Implement `requireHuntRole('viewer' | 'editor' | 'owner')` Fastify guard and income-redaction response serializer (hiding `annualGrossIncomeUsd` from non-owners).
- [x] Implement deterministic TypeScript `compileRenderedPrompt(preferencesDoc)` helper and Vercel AI SDK wrapper (`@ai-sdk/google` + `@ai-sdk/otel`, `generateText({ output: Output.object({ schema }) })`, `recordInputs: false` default) using `LLM_MODEL_REASONING` (`gemini-helium`).
- [x] Implement `POST /api/hunts/preview-preferences`, `POST /api/hunts`, `GET /api/hunts`, `GET /api/hunts/:huntId`, `PATCH /api/hunts/:huntId/criteria`, `PATCH /api/hunts/:huntId/preferences`, and collaborator allowlist endpoints (`POST /api/hunts/:huntId/members`, `PATCH/DELETE /api/hunts/:huntId/members/:memberId`), auto-provisioning `lihp` and `manual` sources.
- [x] Build 3-Step Hunt Setup Wizard (Structured Criteria -> Free-Form Goals with OS keyboard mic tip -> Preferences Review/Edit), `/hunts/:huntId/preferences` owner editor, and Collaborators Allowlist UI.

**M3 Verification Gate:**
- Unit test proves `annualGrossIncomeUsd` is stripped from the prompt payload before calling `gemini-helium`.
- Integration tests cover full RBAC matrix (`owner`/`editor`/`viewer`), adding an existing vs. new Google email to `house_hunt_allowed_emails`, and self-service `digestSubscribed` toggling.

---

## M3.5 — Walking Skeleton Cloud Run Deploy

- [x] GitHub Actions CI configured in M1 (`.github/workflows/ci.yml`: `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, Postgres 18 `pnpm test:integration`, and Docker `runtime-api`/`runtime-worker` builds & smoke tests).
- [ ] Configure GCP Secret Manager, Neon PostgreSQL 18 branching/backups, Drizzle migration deploy step, and Resend outbound DNS (SPF/DKIM).
- [ ] Deploy initial Cloud Run Service (`housing-scout-api`, `/health` probe) and Cloud Run Job (`housing-scout-worker`) with `LLM_MONTHLY_BUDGET_USD` configured.

**M3.5 Verification Gate:**
- Live `GET /health` returns `200 { status: "ok", database: "up" }` on Cloud Run and CI is green on `main`.

---

## M4 — Two-Stage Evaluation Pipeline, Hard Filters & Synthetic Eval Harness

- [x] Capture `5–10` anonymized real HTML samples from `lihp.org/rentals/` and verify access terms before locking extractor prompts.
- [x] Implement Stage 1 Feature Extractor (`LLM_MODEL_FAST` = `gemini-3.5-flash-lite`) with `<listing_payload>` prompt-injection isolation, `unitOfferings[]`, `hasParking`, and verbatim `quote` substring verification before any hard rejection.
- [x] Implement pure-TypeScript 8-rule Deterministic Hard Filter Gate (low/unknown/unverified-quote pass-through, local deadline cutoff with confidence check, per-offering rent buffer + voucher skip, per-offering `minBedrooms`, unambiguous `ageTier` brackets, per-offering FY 2026 HUD dollar caps with monotonic safe-bound fallback + voucher min-income exemption, Fair Housing `isServiceOrEsa`, explicit `stepFreeEntranceRequired`/`parkingRequired`/`adaBathroomRequired`, and state/county/municipality `OUT_OF_JURISDICTION`).
- [x] Implement Stage 2 Agent Judge (`gemini-helium`) with deterministic score-to-tier mapping (`strong >= 75`, `possible 50..74`, `weak < 50`), `<= 400`-char plain-English summary check, and `LLM_MONTHLY_BUDGET_USD` circuit-breaker check.
- [x] Build synthetic evaluation suite in `packages/pipeline/evals/` (`15–20` anonymized HTML fixtures & prompt-injection payloads) wired to `pnpm test:evals`.

**M4 Verification Gate:**
- `100%` pass rate on deterministic Hard Filter unit test matrix (**`0` false hard-filter rejections** on eligible gold fixtures, multi-unit tables, FY 2026 HUD limits, and 11:59 PM EST deadline edge cases).
- `pnpm test:evals` passes **`>= 90%` key-field extraction accuracy**, **`100%` prompt-injection resilience**, tier separation, and zero-income-leakage assertions.

---

## M5 — Manual URL/Paste Ingest & Senior-Accessible Triage Feed

- [x] Implement SSRF-hardened HTTPS fetcher with connect-time IP pinning (`undici` `Agent` `lookup`) blocking `0.0.0.0/8`, RFC1918, `100.64.0.0/10`, loopback, `169.254.169.254`, and `::ffff:0:0/96` across redirects (`10s` timeout, `2 MB` cap).
- [x] Implement `POST /api/hunts/:huntId/listings/manual` (hard-filter rejections returned inline; `forcePersist: true` runs Stage 2), cursor-paginated `GET /api/hunts/:huntId/listings`, `PATCH /api/hunts/:huntId/listings/:listingId/status`, and `POST /api/hunts/:huntId/listings/:listingId/feedback` (saving ratings, comments, and nullable-rating `reportFlag` in `listing_feedback`).
- [x] Build senior-accessible mutually exclusive 4-tab Listing Triage Feed (*Needs Review*, *Interested*, *Applied/Waitlisted*, *Passed*) with member vote badges, listing detail cards (deadline banner, `scamOrDuplicateRedFlags` warning banner, `tel:` phone button, `verifyWithLandlord` checklist, OS dictation tip on feedback box), and **Add a Listing** URL/text drawer.

**M5 Verification Gate:**
- SSRF unit tests confirm private, loopback, metadata, CGNAT, IPv4-mapped IPv6, DNS-rebinding, and open-redirect URLs are blocked before socket connect.
- End-to-end test submits pasted listing text, persists the scored match, renders it in *Needs Review*, saves feedback/report flags, transitions status to `applied`, and passes `vitest-axe` / `axe-core` checks.

---

## M6 — LIHP Adapter, `seen_listings` Gate & Scheduled Worker

- [x] Implement `IngestionAdapter` runner, `seen_listings` SHA-256 `content_hash` / `canonical_address_hash` (including normalized unit number) gate, and status-preserving `listings` upserts.
- [x] Implement our v1 primary source adapter: `LihpAdapter` (`lihp.org/rentals/` for Nassau & Suffolk).
- [x] Implement `apps/worker` Cloud Run Job entrypoint (per-hunt `pg_try_advisory_lock`, OTel/Sentry exit flush) + `/sources`, `/runs`, and minimal Owner Ops page (`/hunts/:huntId/ops`).

**M6 Verification Gate:**
- Re-running `apps/worker` on unchanged `LihpAdapter` fixtures invokes `0` LLM calls; mutating a fixture's rent triggers re-evaluation while preserving `application_status = 'applied'`.
- Concurrent worker invocations on the same hunt skip cleanly via `pg_try_advisory_lock`.

---

## M7 — Daily Digest Email & 7-Day Zero-Login Email Voting

- [x] Implement DST-safe bounded 2-hour local delivery window (`digest_time_local` + `house_hunts.timezone` + `last_digest_sent_local_date`), filtering strictly to `application_status IN ('new', 'reviewing') AND judge_tier IN ('strong', 'possible') AND notified_at IS NULL`: select up to 5 `strong` matches, backfill up to `min(3, 5 - strongCount)` `possible` matches when `< 5` `strong` exist (never include `weak`), and link any remaining matches via count footer.
- [x] Implement unified **`react-email` v6** senior-accessible Daily Digest template with RFC 8058 `List-Unsubscribe-Post`.
- [x] Implement 7-day HMAC-SHA256 vote & unsubscribe token signer/verifier and scanner-safe `GET`/`POST /api/email-actions/vote` and `GET`/`POST /api/email-actions/unsubscribe` (**zero DB writes on `GET`**).

**M7 Verification Gate:**
- Automated test hits `GET /api/email-actions/vote` and `GET /api/email-actions/unsubscribe` repeatedly and verifies `0` rows written; `POST` succeeds for active `editor`, fails (`403`) immediately after member revocation or demotion to `viewer`, verifies late-night hourly sweeps (e.g., 11 PM) wait until morning, and handles EST->EDT transitions without duplicate daily sends.

---

## M8 — Hunt Monitoring & Debugging

Full specification: [`11-hunt-monitoring.md`](./11-hunt-monitoring.md).

- [x] Add `title`, `url`, `extracted_features`, `judge_score`, and `judge_summary` to `seen_listings` with a backfill migration, and write them from the worker and manual ingest.
- [x] Record `rejectedJudge`, `persistedWeak`, `rejectionsByCode`, and `adapterTypes` in `pipeline_runs.stats`, and show them in the runs table.
- [x] Implement `GET /api/hunts/:huntId/ops/seen-listings` and the evaluated listings table with field-level confidence and quotes.
- [x] Implement `GET /api/hunts/:huntId/ops/summary`, the overview, and the interactions log.

**M8 Verification Gate:**
- Every test in [`11`](./11-hunt-monitoring.md) §6 passes.
- After one worker run over fixtures containing a saved, a rule-rejected, and a judge-rejected listing, the owner can see all three on `/hunts/:huntId/ops` with their reasons, extracted fields, and quotes, and the counts match the run.

---

## Post-MVP Roadmap (Deferred)

- **Monitoring follow-ups (as usage shows a need):** `hunt_activity_events`, `pipeline_run_items`, raw text for rejected listings, alerts, and owner re-evaluate/force-save actions ([`11`](./11-hunt-monitoring.md) §1).
- **v1.1 (Multi-Source Expansion):** Add `infra/cloudflare-email-worker/` (`inbound_email` + Gmail forwarding confirmation relay + multi-listing splitter), `NycHousingConnectAdapter`, `NysHousingSearchAdapter`, `HousingNavigatorMaAdapter`, ZIP-centroid radius search, and cross-source dedup across distinct `seen_listing_id`.
- **v1.5 (Adaptive Memory):** Reintroduce `house_hunt_memory_versions`, Stage 3 feedback mining with parent-row `FOR UPDATE` locking and `hard_constraint` immutability, 40-rule compaction, and 1-click rollback.
- **v2:** Automated annual HUD `AmiLookupService`, criteria-change re-evaluation of stored `seen_listings`, PDF brochure parsing, and optional `digests`/`digest_deliveries` + email-reply parsing / `jobs` queue if volume warrants.
