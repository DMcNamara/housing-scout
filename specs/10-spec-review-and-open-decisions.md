# 10 — Specification Review: Resolved Findings & Locked Decisions

This document records the architectural, domain, security, and senior-accessibility audit of the original [Housing Scout — Product & Technical Specification](https://docs.google.com/document/d/1BZxLKc0pwJOtPRzdWI18xh-OWCQ_pHBrXuSpAk7Q5XU/edit?tab=t.0) and tracks the **locked owner decisions** now integrated across `specs/00..09` and `docs/adr/`.

---

## 1. Locked Owner Decisions (`2026-12-29`)

| ID | Topic | Locked Decision | Applied In |
| :--- | :--- | :--- | :--- |
| **D0** | **Node.js Runtime** | Upgrade from Google Doc's `Node.js >=22.12.0` (Maintenance LTS, EOL April 2027) to **Node.js 26 Active LTS** (`>=26.0.0`, `.nvmrc = 26`, `node:26-slim`, native `Temporal`), supported through April 2029. | `.nvmrc`, `AGENTS.md`, `specs/00`, `specs/08`, `specs/09` |
| **D1** | **HUD AMI in v1** | Create and seed `hud_income_limits` directly in **v1** with static FY 2026 HUD Section 8 & LIHTC limits for Nassau-Suffolk, NYC Metro (Queens/Brooklyn), and Greater Boston; retire ambiguous `maxAmiPercent` in favor of local statutory dollar checks + `estimatedHouseholdAmiPercent` fallback + voucher minimum-income exemptions. | `specs/01`, `specs/03`, `specs/05`, `ADR-0009` |
| **D2** | **Gemini Model Defaults** | Replace deprecated `gemini-2.5-*` strings with parameterized `LLM_MODEL_FAST=gemini-3.5-flash-lite` and `LLM_MODEL_REASONING=gemini-helium`. | `AGENTS.md`, `specs/00`, `specs/03`, `specs/04`, `specs/05` |
| **D3** | **Small, Testable Milestones** | Decompose the roadmap into **9 small, vertical, independently testable increments (`M1`–`M9`)**, each gated by explicit automated unit/integration/eval checks. | `specs/09-milestones-and-tasks.md` |
| **D4** | **Consistent Timezone Handling** | Store instants as UTC `timestamptz` while storing validated IANA `timezone` (`'America/New_York'`), `digest_time_local` (`'08:00'`), and `last_digest_sent_local_date` on `house_hunts` (retiring raw UTC `digest_cron`). Evaluate all deadlines, digest windows, daily rate limits, and UI/email dates strictly in `house_hunts.timezone`. | `AGENTS.md`, `specs/01`, `specs/03`, `specs/05`, `specs/07`, `specs/08` |
| **D5** | **`hard_constraint` Ownership Guardrail** | Lock `hard_constraint` additions, edits, and deletions strictly to explicit `owner` actions; Stage 3 auto-mining is capped at `strong_preference`, `soft_signal`, and `dislike` mutations. | `AGENTS.md`, `specs/02`, `specs/03`, `ADR-0008` |
| **D6** | **Late-2026 Stack Pinning & Node 26 Compatibility** | Keep **PostgreSQL 18** (`postgres:18-alpine` + Neon). Pin **`pnpm` v12** (direct install, no Corepack — removed in Node 25/26), strictly ESM (`"type": "module"`), **TypeScript 7 (`7.1+`)**, **Biome** (linter/formatter), **Vitest v5**, **Drizzle ORM `0.45.x` stable**, **Zod v4 (`>=4.2`)** + **`fastify-type-provider-zod` v7+**, **Vite 8 (Rolldown)** + **Tailwind CSS v4** + React 19 `shadcn/ui`, unified **`react-email` v6**, **Vercel AI SDK v7** (`instructions` + `telemetry: { recordInputs: false, recordOutputs: false }`), and restore **`@sentry/node` v11** `enableOpenTelemetrySetup: false`. | `AGENTS.md`, `specs/00`, `specs/01`, `specs/05`–`09`, `ADR-0010` |
| **D7** | **Foreign-Key Delete Policy & Diamond-Cascade Safety** | Enforce 4-way FK policy: `CASCADE` for pure aggregate ownership, `RESTRICT` for `house_hunts.owner_id`, `NO ACTION` for intra-hunt protective edges (`seen_listings.source_id`, `listings.seen_listing_id`, `listings.memory_version_used_id`) so direct sibling deletes are blocked while `DELETE FROM house_hunts` diamond cascades succeed, and `SET NULL` + nullable attribution columns (`house_hunts.active_memory_version_id` FK added, `house_hunt_invitations.invited_by_user_id`, `listing_feedback.user_id`). | `specs/01`, `specs/09` |
| **D8** | **Invite-Only Closed Sign-Up** | Disable public web sign-ups on `/login` for both Google OAuth and Magic Link. Require an existing `users` row, `BOOTSTRAP_ADMIN_EMAILS`, or a valid unexpired/unconsumed invitation (`hs_invite_token` 15-min `HttpOnly` cookie from `POST /api/invites/:token/prepare` or matching `invited_email`) enforced in **both** Magic Link pre-send (protecting Resend quota) and Better Auth `databaseHooks.user.create.before` (`403 INVITE_REQUIRED`), with atomic invite consumption in `user.create.after`. | `AGENTS.md`, `specs/02`, `specs/06`–`09`, `ADR-0003` |

---

## 2. Summary of Audit Findings & Fixes Applied From v1 Google Doc

### Domain & Filtering Fixes
1. **Inverted / Ambiguous AMI Filter (`Finding 1`):** Replaced `maxAmiPercent` (`every(tier < maxAmiPercent)`)—which risked silently rejecting 30% and 50% AMI apartments if a low-income user entered an upper bound—with local statutory FY 2026 HUD dollar-cap evaluation (`hud_income_limits`), explicit voucher minimum-income exemptions, and clearly named `estimatedHouseholdAmiPercent` fallback.
2. **Conditional `1.10` Utility Rent Buffer (`Finding 6`):** Restricted Hard Filter Rule #2's 10% rent buffer so it applies only when utilities are included or unknown, enforcing strict `effectiveRentCeiling` when `utilitiesIncluded` is explicitly `['none']` with high confidence.
3. **Lottery Deadline Timezone & Fair Housing Service Animals (`Finding 7`):** Fixed UTC off-by-one rejection of 11:59 PM ET deadlines via `house_hunts.timezone`, and exempted `isServiceOrEsa === true` households from `PETS_PROHIBITED` rejections.
4. **"Listing Gone / Bad Data" Persistence (`Finding 8`):** Added `listing_feedback.report_flag` (`'listing_gone' | 'bad_data' | 'scam_suspected'`) and `'unavailable'` in `listings.application_status`, short-circuiting Stage 3 so broken listings never teach false neighborhood dislikes.

### Stack, Database & Concurrency Fixes
5. **Runtime & Model Modernization (`Findings 0 & 2`):** Upgraded runtime to Node.js 26 Active LTS (`node:26-slim`) and models to `gemini-3.5-flash-lite` + `gemini-helium`.
6. **Better Auth Drizzle Compatibility (`Finding 3`):** Configured `usePlural: true` on `drizzleAdapter` and added missing required columns on `sessions` (`created_at`, `updated_at`) and `accounts` (`access_token_expires_at`, `refresh_token_expires_at`, `id_token`, `scope`, `created_at`, `updated_at`).
7. **OpenTelemetry -> Sentry v11 & AI SDK v7 Wiring (`Finding 4`):** Confirmed `@sentry/node` v11 uses `enableOpenTelemetrySetup: false` alongside `Sentry.getOtlpTracesEndpoint(dsn)` (passing both `url` and auth `headers`) and `Sentry.openTelemetryIntegration()`. Corrected `@ai-sdk/otel` class name (`new OpenTelemetry()`), specified AI SDK v7 ESM-only `instructions` and `telemetry: { functionId, recordInputs: false, recordOutputs: false }` defaults (gated by `OTEL_RECORD_LLM_IO === 'true'`), and added mandatory OTel/Sentry flush on `apps/worker` exit.
8. **Uniqueness, Upsert Preservation & 40-Rule Compaction (`Finding 9`):** Added `UNIQUE (hunt_id, version_num)` + partial unique active-memory index on `house_hunt_memory_versions`, `UNIQUE (hunt_id, source_id, external_id)` on `seen_listings`, status-preserving `listings` upserts on price changes, and soft-signal compaction above 36 rules.

### Security, Ops & Senior Accessibility Fixes
9. **Cloud Run SSRF & Dual Webhook Verification (`Finding 5`):** Added DNS private/link-local IP blocking (`169.254.169.254`, RFC1918) across redirects on manual URL fetches, dual webhook auth (Cloudflare secret/HMAC + Resend Svix HMAC), and per-hunt daily inbound caps.
10. **Lean API Image & Neon 500 MB Retention (`Finding 10`):** Kept Playwright out of `runtime-api` (`node:26-slim`) for sub-second cold starts and added 30-day pruning of processed `inbound_emails` raw bodies.
11. **Voice & Digest Reply UX (`Findings 12 & 14`):** Added non-auto-submitting speech transcript preview + mobile OS keyboard dictation hint, and correlated `reply+<digestToken>@inbound.<domain>` reply disambiguation.
