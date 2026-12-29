# 09 — Incremental Development Milestones & Testable Slices

To keep risk low and maintain continuous verification, Housing Scout is divided into **9 small, independently testable increments (`M1`–`M9`)**. Each increment is sized for a focused PR/iteration and defines explicit automated verification criteria that MUST pass before starting the next increment.

## Milestone Dependency Graph

```mermaid
flowchart TD
    M1["M1: Monorepo, Postgres 18 Schema & HUD Seed"] --> M2["M2: OTel/Sentry Tracing & Passwordless Auth"]
    M2 --> M3["M3: Hunt Setup Wizard, RBAC & Memory v1"]
    M3 --> M4["M4: 2-Stage Pipeline, Hard Filters & Eval Suite"]
    M4 --> M5["M5: Manual Ingest & Accessible Triage Feed"]
    M5 --> M6["M6: Ratings, Voice Notes & Stage 3 Memory Rollback"]
    M4 --> M7["M7: seen_listings Gate, Email Webhook & Worker"]
    M6 --> M8["M8: React Email Digest & 7-Day Zero-Login Voting"]
    M7 --> M8
    M8 --> M9["M9: NY/MA Regional Adapters, Cross-Dedup & Ops UI"]
```

---

## M1 — Monorepo Skeleton, Postgres 18 Schema & FY 2026 HUD Seed

- [ ] Initialize `pnpm-workspace.yaml` (**`pnpm` v12**, no Corepack), `.nvmrc` (`26` — Node.js 26 Active LTS), ESM (`"type": "module"` across all packages), **TypeScript 7 (`7.1+`)** `tsconfig.base.json`, **Biome** linter/formatter, and **Vitest v5** test runner.
- [ ] Configure `docker-compose.yml` with `postgres:18-alpine` (volume mounted at `/var/lib/postgresql`) and `axllent/mailpit`.
- [ ] Implement `packages/shared`: shared `as const` categorical tuples, IANA timezone helpers (Node 26 `Temporal`), and core **Zod v4 (`>=4.2`)** schemas (`StructuredCriteriaSchema`, `HouseHuntMemoryDocSchema`).
- [ ] Implement `packages/db`: **Drizzle ORM `0.45.x` stable** schema (`uuidv7Pk()`, `enumCheck()`, plural Better Auth tables with OAuth columns, all 11 domain tables including `hud_income_limits`, composite unique & partial active-memory indexes) + initial SQL migration.
- [ ] Implement `packages/db/src/seed/hud-fy2026.ts` seeding static FY 2026 HUD Section 8 & LIHTC income limits for Nassau-Suffolk, NYC Metro (Queens/Brooklyn), and Greater Boston.
- [ ] Scaffold minimal `apps/api` (Fastify 5 + `fastify-type-provider-zod` v7+, `GET /healthz` checking `SELECT 1`) + minimal `apps/web` **Vite 8 (Rolldown)** + React 19 + **Tailwind CSS v4** shell + multi-stage `Dockerfile` (`node:26-slim`, direct `pnpm@12`, `runtime-api` and `runtime-worker` targets).

**M1 Verification Gate:**
- `pnpm test` verifies Zod schemas, `Temporal` timezone helpers, Drizzle migration against Postgres 18, `uuidv7()` generation, partial unique active-memory constraint enforcement, and FY 2026 HUD seed lookups.
- FK delete-behavior test verifies `DELETE FROM ingestion_sources`, `DELETE FROM seen_listings`, and `DELETE FROM house_hunt_memory_versions` are blocked when referenced (`NO ACTION`), while `DELETE FROM house_hunts` cascades cleanly end-to-end without diamond-FK aborts.
- Unified Docker image builds cleanly and returns `200 { status: "ok" }` on `GET /healthz`.

---

## M2 — Distributed Tracing & Passwordless Authentication

- [ ] Implement `instrument.ts` (`--import` preload) wiring `@opentelemetry/sdk-node` -> `OTLPTraceExporter` -> `@sentry/node` v11 (`enableOpenTelemetrySetup: false`, `openTelemetryIntegration()`), `@fastify/otel` (excluding `/healthz`), and graceful `SIGTERM` flush.
- [ ] Implement `EmailSender` interface with `SmtpMailpitEmailSender` (local/VPS) and `ResendEmailSender` (cloud).
- [ ] Integrate Better Auth (`drizzleAdapter(db, { provider: 'pg', usePlural: true })`) supporting Google OAuth and 15-minute single-use Magic Links, with **closed invite-only admission** (`BOOTSTRAP_ADMIN_EMAILS` + `users` + valid `house_hunt_invitations` / `hs_invite_token` cookie enforced in **both** the Magic Link pre-send check and `databaseHooks.user.create.before`, returning `403 INVITE_REQUIRED`).
- [ ] Build senior-accessible `/login` UI (`18px+` base typography, `>= 48px` targets, passwordless Magic Link & Google buttons, zero public "Sign Up" flow, plain-English `INVITE_REQUIRED` message) and `@sentry/react` W3C `traceparent` propagation.

**M2 Verification Gate:**
- Integration test requests a Magic Link for a `BOOTSTRAP_ADMIN_EMAILS` address, reads the token from Mailpit's REST API, completes login, verifies authenticated session cookie access, and asserts expired (`>15 min`) or replayed Magic Link tokens fail (`401`).
- Integration test confirms an uninvited email calling Magic Link or Google OAuth sign-up is rejected with `403 INVITE_REQUIRED` (`0` `users`/`verifications` rows created and `0` emails in Mailpit).

---

## M3 — Hunt Setup Wizard, RBAC & Memory v1 Synthesis

- [ ] Implement `requireHuntRole('viewer' | 'editor' | 'owner')` Fastify guard and income-redaction response serializer (hiding `annualGrossIncomeUsd` from non-owners).
- [ ] Implement deterministic TypeScript `compileRenderedPrompt(memoryDoc)` helper and Vercel AI SDK wrapper (`@ai-sdk/google` + `@ai-sdk/otel`, `generateText({ output: Output.object({ schema }) })`, `recordInputs: false` default) using `LLM_MODEL_REASONING` (`gemini-helium`).
- [ ] Implement `POST /api/hunts/preview-memory`, `POST /api/hunts`, `GET /api/hunts`, `GET /api/hunts/:huntId`, and `PATCH /api/hunts/:huntId/criteria`.
- [ ] Implement 7-day SHA-256 capability invitations (`POST /api/hunts/:huntId/invites`, `POST /api/invites/:token/prepare` setting 15-min `HttpOnly` `hs_invite_token` cookie, `databaseHooks.user.create.after` atomic auto-accept for new users, `POST /api/invites/:token/accept` idempotent for existing users, `PATCH/DELETE /api/hunts/:huntId/members/:memberId`).
- [ ] Build 3-Step Hunt Setup Wizard (Structured Criteria -> Free-Form Goals -> Memory v1 Review/Edit), `/invites/:token` acceptance page, and Collaborator Invite UI.

**M3 Verification Gate:**
- Automated unit test proves `annualGrossIncomeUsd` is stripped from the prompt payload before calling `gemini-helium`.
- Integration tests cover full RBAC matrix (`owner`/`editor`/`viewer`), 7-day invite acceptance under a mismatched OAuth email (both brand-new and existing users), single-use replay rejection (`410`, proving one invite cannot mint two accounts), and self-service `digestSubscribed` toggling.

---

## M4 — Two-Stage Evaluation Pipeline, Hard Filters & Synthetic Eval Harness

- [ ] Implement Stage 1 Feature Extractor (`LLM_MODEL_FAST` = `gemini-3.5-flash-lite`) with `<listing_payload>` prompt-injection isolation and `ConfidenceField<T>` output schema.
- [ ] Implement pure-TypeScript 7-rule Deterministic Hard Filter Gate:
  - Low/unknown confidence pass-through to `verifyWithLandlord`.
  - Hunt-local IANA `timezone` lottery deadline cutoff (`23:59:59`).
  - Conditional `1.10` utility rent buffer + voucher payment standard awareness.
  - Fair Housing `isServiceOrEsa` exemption on no-pet listings.
  - Local `hud_income_limits` statutory dollar cap + voucher minimum-income exemption + `estimatedHouseholdAmiPercent` fallback.
- [ ] Implement Stage 2 Agent Judge (`gemini-helium`) with deterministic score-to-tier mapping (`strong >= 75`, `possible 50..74`, `weak < 50`) and `<= 400`-char plain-English summary check.
- [ ] Build synthetic evaluation suite in `packages/pipeline/evals/` (`15–20` anonymized LI/NYC/MA listings & prompt-injection fixtures) wired to `pnpm test:evals`.

**M4 Verification Gate:**
- `100%` pass rate on deterministic Hard Filter unit test matrix (including NY/Nassau-Suffolk FY 2026 HUD statutory limits and 11:59 PM ET deadline edge cases).
- `pnpm test:evals` passes extraction accuracy, tier separation, and zero-income-leakage assertions.

---

## M5 — Manual URL/Paste Ingest & Senior-Accessible Triage Feed

- [ ] Implement SSRF-hardened HTTPS fetcher (DNS resolution blocking RFC1918, loopback, and `169.254.169.254` across redirects, `10s` timeout, `2 MB` cap).
- [ ] Implement `POST /api/hunts/:huntId/listings/manual`, cursor-paginated `GET /api/hunts/:huntId/listings`, and `PATCH /api/hunts/:huntId/listings/:listingId/status`.
- [ ] Build senior-accessible 4-tab Listing Triage Feed (*Needs Review*, *Interested*, *Applied/Waitlisted*, *Passed*), listing detail cards (deadline banner, `tel:` phone button, `verifyWithLandlord` checklist), and **Add a Listing** URL/text drawer.

**M5 Verification Gate:**
- SSRF unit tests confirm `http://`, `127.0.0.1`, `169.254.169.254`, and open-redirect-to-private-IP URLs are blocked before socket connect.
- End-to-end test submits pasted listing text, persists the scored match, renders it in *Needs Review*, and transitions status to `applied`.

---

## M6 — Ratings, Voice Feedback & Stage 3 Auto-Updating Memory

- [ ] Implement `POST /api/hunts/:huntId/listings/:listingId/feedback` supporting 3-state ratings (*Interested*, *Maybe*, *Not a Fit*) and `reportFlag` (*Listing Gone / Bad Data*).
- [ ] Implement Stage 3 Feedback Miner (`gemini-helium`) with safety guardrails:
  - Skip preference mutation on pure `reportFlag` broken-listing submissions.
  - Apply `memoryDiffOps` iff `relevanceScore >= 0.7`, `isFilterable === true`, and `scope IN ('durable_preference', 'mixed')`.
  - **Strict `hard_constraint` lock:** block Stage 3 auto-updates/removals of `hard_constraint` rules and downgrade proposed `hard_constraint` additions to `strong_preference`.
  - Enforce 40-rule cap with soft-signal compaction above 36 rules inside a `SELECT ... FOR UPDATE` PostgreSQL transaction.
- [ ] Implement `GET /api/hunts/:huntId/memory/versions`, `PATCH /api/hunts/:huntId/memory`, and `POST /api/hunts/:huntId/memory/:versionId/rollback`.
- [ ] Build card rating bar, progressive-enhancement Web Speech API voice dictation (with editable preview & mobile keyboard mic hint), and Memory History + 1-Click Rollback UI.

**M6 Verification Gate:**
- Automated tests verify: (a) noise/`this_listing_only` feedback leaves memory version unchanged, (b) durable feedback increments `v(N) -> v(N+1)` atomically under concurrent submissions, (c) Stage 3 cannot delete an owner's `hard_constraint`, and (d) 1-click rollback clones `v(K)` forward as `v(N+2)`.

---

## M7 — `seen_listings` Gate, Inbound Email Webhook & Nightly Worker

- [ ] Implement `IngestionAdapter` runner, `seen_listings` SHA-256 `content_hash` / `canonical_address_hash` gate, and status-preserving `listings` upserts.
- [ ] Implement `POST /api/webhooks/inbound-email` (supporting both Cloudflare shared-secret/HMAC and Resend Svix verification, `provider_message_id` idempotency, and hunt-timezone daily volume cap) + `InboundEmailAdapter` multi-listing splitter (`gemini-3.5-flash-lite`).
- [ ] Implement first direct regional scraper: `LihpAdapter` (`lihp.org/rentals/` for Nassau & Suffolk).
- [ ] Implement `apps/worker` CLI / Cloud Run Job entrypoint (with OTel/Sentry exit flush and 30-day `inbound_emails` body pruning) + `/sources` and `/runs` endpoints.

**M7 Verification Gate:**
- Re-running the worker on unchanged `LihpAdapter` and `InboundEmailAdapter` fixtures invokes `0` LLM calls; mutating a fixture's rent triggers re-evaluation while preserving `application_status = 'applied'`.

---

## M8 — Daily Email Digest & 7-Day Zero-Login Email Voting

- [ ] Implement DST-safe local-timezone digest eligibility (`digest_time_local` + `house_hunts.timezone` + `last_digest_sent_local_date`) and unified **`react-email` v6** senior-accessible Daily Digest template.
- [ ] Implement 7-day HMAC-SHA256 vote token signer/verifier (`{ huntId, listingId, userId, rating, exp }`).
- [ ] Implement scanner-safe `GET /api/email-actions/vote` confirmation page (**zero DB writes**) and `POST /api/email-actions/vote` (live `editor+` membership check + feedback insert + Stage 3 trigger) + expired-token Magic Link recovery screen.
- [ ] Implement correlated `reply+<digestToken>@inbound.<domain>` inbound reply routing to map plain-text senior email replies back to digest listings.

**M8 Verification Gate:**
- Automated test hits `GET /api/email-actions/vote` repeatedly (simulating email security scanners) and verifies `0` rows written; `POST` succeeds for active `editor`, fails (`403`) immediately after member revocation or demotion to `viewer`, and handles EST->EDT transitions without duplicate daily sends.

---

## M9 — Additional NY/MA Sources, Cross-Source Dedup & Observability Console

- [ ] Implement `NycHousingConnectAdapter` (NYC Open Data Socrata JSON API for Queens/Brooklyn SARA & HPD lotteries), `NysHousingSearchAdapter`, `HousingNavigatorMaAdapter` (Boston + 50-mile radius), and `CraigslistAdapter` (with graceful datacenter-block detection guiding saved-search email forwarding).
- [ ] Implement cross-source `canonical_address_hash` deduplication merging secondary links into `listings.alternate_urls`.
- [ ] Build Owner Pipeline Observability Dashboard (`/hunts/:huntId/ops`: forwarding alias copy widget, source health, funnel metrics, token counts, and USD cost tracking).
- [ ] Document v2 `AmiLookupService` automated annual HUD API sync job specification and finalize `/docs/adr/` audit.

**M9 Verification Gate:**
- Multi-adapter fixture run deduplicates an identical property ingested from two sources into one `listings` card with merged `alternate_urls`, renders telemetry in the Ops Dashboard, and passes full CI (`pnpm test && pnpm test:evals`).
