# 06 — Fastify 5 REST API & Email Action Contract (v1 MVP)

## 1. API Conventions & Middleware

- **Framework:** Fastify 5 with `fastify-type-provider-zod` v7+ and **Zod v4 (`>=4.2`)** for compile-time and runtime request/response validation. *(Note: in `fastify-type-provider-zod` v7+, response serialization types against `z.output<T>` rather than `z.input<T>`.)*
- **Authentication Guard:** All `/api/*` routes—except `/health`, `/api/auth/*`, `/api/email-actions/*`, and `/api/webhooks/inbound-email` (HMAC/Svix verified)—require a valid Better Auth session cookie (`401 Unauthorized` if missing/expired).
- **Authorization Guard:** All `/api/hunts/:huntId/*` routes invoke `requireHuntRole('viewer' | 'editor' | 'owner')`, verifying membership in `house_hunt_members` (`403 Forbidden` if insufficient role; `404 Not Found` if non-member to prevent hunt UUID enumeration).
- **Error Envelope:** Standardized JSON error format:
  ```json
  {
    "error": {
      "code": "FORBIDDEN_ROLE",
      "message": "Editor or Owner access is required to rate listings.",
      "requestId": "req_..."
    }
  }
  ```

---

## 2. Endpoint Specification

### 2.1 Health & Identity

| Method & Path | Auth | Purpose & Contract |
| :--- | :--- | :--- |
| `GET /health` | Public | Executes `SELECT 1` readiness probe against PostgreSQL 18 with bounded connect/query timeouts (`2.5s` default, well under Cloud Run's probe timeout). Pool attaches an idle `error` handler so terminated backend connections log and reconnect instead of crashing the process. Excluded from OpenTelemetry HTTP span export. Returns `200 { status: "ok", database: "up" }` or `503 { status: "error", database: "down" }`. |
| `GET\|POST /api/auth/*` | Public (Allowlist Gate) | Passthrough handler mounted directly to Better Auth (**Google OAuth 2.0 only**). Enforces closed allowlist admission (`users` lookup, `BOOTSTRAP_ADMIN_EMAILS`, or `house_hunt_allowed_emails`) in `databaseHooks.user.create.before` (`403 INVITE_REQUIRED`) and promotes matching allowlist rows to `house_hunt_members` in `user.create.after`. |

### 2.2 Hunts, Configuration & Collaboration

| Method & Path | Min Role | Request Body / Params | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts` | Authenticated | — | Returns caller's hunts, role (`owner`\|`editor`\|`viewer`), and active match counts. |
| `POST /api/hunts` | Authenticated | `{ name, timezone?, digestTimeLocal?, structuredCriteria, freeFormGoals, preferencesOverride? }` | Creates `house_hunts` (top-level `timezone`, `digest_time_local`, and unique `inbound_alias`), inserts `owner` into `house_hunt_members`, synthesizes `preferences_doc` + deterministic `rendered_prompt` via `LLM_MODEL_REASONING` (stripping `annualGrossIncomeUsd`), and auto-provisions default `inbound_email`, `lihp`, and `manual` sources (plus `nyc_housing_connect` when criteria overlap NYC boroughs). Returns `201`. |
| `POST /api/hunts/preview-preferences` | Authenticated | `{ structuredCriteria, freeFormGoals }` | Synthesizes draft `preferences_doc` + `renderedPrompt` for Setup Wizard Step 3 before final hunt creation. |
| `GET /api/hunts/:huntId` | `viewer+` | — | Returns hunt config (`annualGrossIncomeUsd` redacted for non-`owner` roles!), `preferences_doc`, collaborators, active sources, and (for `owner` only) pending `house_hunt_allowed_emails`. |
| `PATCH /api/hunts/:huntId/criteria` | `owner` | `{ structuredCriteria?, timezone?, digestTimeLocal? }` | Validates and updates criteria/schedule (changes take effect on subsequent runs; retroactive re-evaluation of `seen_listings` is post-v1). |
| `PATCH /api/hunts/:huntId/preferences` | `owner` | `{ narrativeSummary, rules }` | Enforces `<= 40` rules, deterministically recompiles `rendered_prompt`, and updates `house_hunts.preferences_doc` directly. *(Versioned history & Stage 3 auto-mining deferred to v1.5.)* |
| `POST /api/hunts/:huntId/members` | `owner` | `{ email, role: 'editor'\|'viewer', digestSubscribed?: boolean }` | If `email` already has a `users` row, adds directly to `house_hunt_members`; otherwise upserts into `house_hunt_allowed_emails`. |
| `PATCH /api/hunts/:huntId/members/:memberId` | Self or `owner` | `{ digestSubscribed?: boolean, role?: 'editor'\|'viewer' }` | Non-owners may only toggle their own `digestSubscribed`; only `owner` may change `role`. |
| `DELETE /api/hunts/:huntId/members/:memberId` | `owner` | — | Revokes collaborator membership (or pending allowlist entry), immediately invalidating any outstanding email voting links. |

### 2.3 Listing Feed, Manual Ingestion & Feedback

| Method & Path | Min Role | Query / Request Body | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts/:huntId/listings` | `viewer+` | `?tab=&status=&tier=&cursor=&limit=20` | Cursor-paginated feed sorted by `(judge_score DESC, id DESC)` (or upcoming `application_deadline ASC NULLS LAST, judge_score DESC, id DESC` when `tab=applied_waitlisted`), returning extracted features, pros/cons, `verifyWithLandlord`, deadline, member feedback history, and `tabCounts` across the 4 mutually exclusive tabs (`needs_review`, `interested`, `applied_waitlisted`, `passed`). |
| `PATCH /api/hunts/:huntId/listings/:listingId/status` | `editor+` | `{ applicationStatus }` | Transitions workflow status (`new`, `interested`, `reviewing`, `applied`, `waitlisted`, `passed`, `unavailable`). |
| `POST /api/hunts/:huntId/listings/:listingId/feedback` | `editor+` | `{ rating?, commentText?, reportFlag? }` | Saves `listing_feedback` (`source = 'web'`; at least one of `rating` or `reportFlag` required). Pure `reportFlag` updates `application_status = 'unavailable'`. *(Stage 3 auto-mining deferred to v1.5.)* |
| `POST /api/hunts/:huntId/listings/manual` | `editor+` | `{ url?: string, rawText?: string, title?: string, forcePersist?: boolean }` | Enforces SSRF IP-pinning guardrails on `url`, runs Stage 1 -> Hard Filter -> Stage 2 synchronously. By default, hard-filter rejections are returned inline with full rule diagnostics (`judge_score` stays `NOT NULL`). When `forcePersist: true`, bypasses hard filters to run Stage 2 and persist the scored card with warnings. Failed evaluations return `503 LLM_UNAVAILABLE` and still record a `pipeline_runs` row with the tokens spent, so retries count toward the monthly budget. `application_deadline` is stored only for a real date with `high`/`medium` confidence. |

### 2.4 Sources & Pipeline Runs

| Method & Path | Auth / Min Role | Request Body | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts/:huntId/sources` | `owner` | — | Lists configured `ingestion_sources`, health metadata, and owner-only `inboundEmail` setup info (`alias`, `address`, `dailyLimit`, `receivedToday`, `pendingCount`, `latestForwardingConfirmation`). |
| `POST /api/hunts/:huntId/sources` | `owner` | `{ adapterType, label, config, enabled }` | Registers a runnable source adapter on the hunt (`400 ADAPTER_NOT_IMPLEMENTED` for unavailable v1.1 adapters; `409 SOURCE_ALREADY_EXISTS` for duplicate `adapterType` on the same hunt; SSRF check on `config.baseUrl` and `config.portalBaseUrl`). |
| `PATCH /api/hunts/:huntId/sources/:sourceId` | `owner` | `{ label?, config?, enabled? }` | Updates adapter settings or toggles `enabled`. |
| `POST /api/hunts/:huntId/runs` | `owner` | `{ sourceIds?: string[] }` | Runs hunt ingestion + evaluation guarded by `pg_try_advisory_lock(hashtext(huntId))` with a bounded request timeout (`45s` default, returning `409 RUN_ALREADY_IN_PROGRESS` if locked; normal scheduled execution runs via `apps/worker` on Cloud Scheduler). |
| `GET /api/hunts/:huntId/runs` | `owner` | `?limit=25` | Returns `pipeline_runs` telemetry (`stats`, `token_usage`, `errors`, `durationMs`) and `monthlyBudget` (`allowed`, `spentUsd`, `budgetUsd`, `remainingUsd`). |
| `GET /api/hunts/:huntId/ops/summary` | `owner` | `?window=30d\|all` | Returns run totals, rejection reasons, triage counts, digest status, and recent feedback. Contract in [`11`](./11-hunt-monitoring.md) §3.1. |
| `GET /api/hunts/:huntId/ops/seen-listings` | `owner` | `?outcome=&sourceId=&cursor=&limit=25` | Cursor-paginated saved and rejected listings with extracted fields, confidence, and quotes. Contract in [`11`](./11-hunt-monitoring.md) §3.2. |

### 2.6 Inbound Email Webhook

| Method & Path | Auth | Behavior |
| :--- | :--- | :--- |
| `POST /api/webhooks/inbound-email` | Cloudflare HMAC-SHA256 (`x-webhook-timestamp` + `x-webhook-signature` or `x-webhook-secret`) or Resend Svix (`svix-id`, `svix-timestamp`, `svix-signature`) | Encapsulated raw-body JSON parser (`<= 2 MB`, returns `413 PAYLOAD_TOO_LARGE` above limit). Fails closed (`503 WEBHOOK_NOT_CONFIGURED`) if no secret is set, `401 INVALID_WEBHOOK_SIGNATURE` on bad/stale signatures, `404 HUNT_NOT_FOUND` on unknown/inactive aliases, and `429 DAILY_CAP_EXCEEDED` above the hunt's local-timezone daily limit (default `50`, excluding forwarding confirmations). Deduplicates retries on `(hunt_id, provider_message_id)` (`202 { status: "duplicate" }`). Detects Gmail forwarding confirmations outside the LLM, relays code/verified Google link to the hunt owner, and persists listing alerts as `status = 'pending'` (`202 { status: "accepted", emailId }`). |

### 2.5 Zero-Login Email Action Endpoints (7-Day HMAC)

| Method & Path | Auth | Behavior |
| :--- | :--- | :--- |
| `GET /api/email-actions/vote?token=<hmac>` | Signed 7-day HMAC token | **Strictly idempotent / zero DB writes** (safe against Outlook/Proofpoint/Gmail link pre-fetchers). Verifies HMAC-SHA256 `{ huntId, listingId, userId, rating, exp }`. If valid, renders a high-contrast, `>= 18px` HTML confirmation page showing the listing title, current status, chosen rating badge, optional feedback textarea, and a **Confirm Rating** submit button. If expired (`> 7 days`), renders a friendly link to sign in with Google. |
| `POST /api/email-actions/vote` | Signed 7-day HMAC token + form POST | Re-verifies HMAC signature & `exp`, confirms `userId` still holds an active `owner` or `editor` row in `house_hunt_members`, records `listing_feedback` (`source = 'email_link'`), updates `application_status` under a row lock (an `unavailable` listing stays `unavailable`), and renders an accessible confirmation receipt. |
| `GET /api/email-actions/unsubscribe?token=<hmac>` | Signed 7-day HMAC token | **Strictly idempotent / zero DB writes.** Renders an accessible confirmation page (*"Pause daily emails for \<Hunt Name\>?"*) with a **Pause Daily Emails** button. |
| `POST /api/email-actions/unsubscribe` | Signed 7-day HMAC token (or RFC 8058 `List-Unsubscribe-Post`) | Sets `house_hunt_members.digest_subscribed = false` for `(huntId, userId)` without requiring login. Supports one-click `List-Unsubscribe-Post: List-Unsubscribe=One-Click` as `application/x-www-form-urlencoded` or `multipart/form-data`. |
