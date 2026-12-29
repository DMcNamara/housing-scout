# 06 — Fastify 5 REST API & Webhook Contract

## 1. API Conventions & Middleware

- **Framework:** Fastify 5 with `fastify-type-provider-zod` v7+ and **Zod v4 (`>=4.2`)** for compile-time and runtime request/response validation. *(Note: in `fastify-type-provider-zod` v7+, response serialization types against `z.output<T>` rather than `z.input<T>`.)*
- **Authentication Guard:** All `/api/*` routes—except `/healthz`, `/api/auth/*`, `/api/webhooks/*`, and `/api/email-actions/*`—require a valid Better Auth session cookie (`401 Unauthorized` if missing/expired).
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
| `GET /healthz` | Public | Executes `SELECT 1` readiness probe against PostgreSQL 18. Excluded from OpenTelemetry HTTP span export. Returns `200 { status: "ok" }` or `503`. |
| `GET\|POST /api/auth/*` | Public (Invite-Only Gate) | Passthrough handler mounted directly to Better Auth (Google OAuth callbacks, Magic Link send/verify, session get/sign-out). Enforces closed invite-only admission (`users` lookup, `BOOTSTRAP_ADMIN_EMAILS`, or valid `hs_invite_token` cookie / active `house_hunt_invitations.invited_email`) in **both** the Magic Link pre-send check (before writing `verifications` or sending email) and `databaseHooks.user.create.before` (`403 INVITE_REQUIRED`). |
| `POST /api/invites/:token/prepare` | Public (rate-limited) | Validates `sha256(token)` is unexpired and unconsumed (`404` / `410 Gone`), sets 15-minute `HttpOnly` `hs_invite_token` cookie (`SameSite=Lax`, `Secure` in prod), and returns non-sensitive preview `{ huntName, inviterName, role }`. |

### 2.2 Hunts, Configuration & Collaboration

| Method & Path | Min Role | Request Body / Params | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts` | Authenticated | — | Returns caller's hunts, role (`owner`\|`editor`\|`viewer`), active match counts, and forwarding address (`hunt-<alias>@inbound.<domain>`). |
| `POST /api/hunts` | Authenticated | `{ name, structuredCriteria, freeFormGoals, memoryOverride? }` | Creates `house_hunts`, inserts `owner` into `house_hunt_members`, synthesizes `HouseHuntMemoryDoc` v1 via `LLM_MODEL_REASONING` (stripping `annualGrossIncomeUsd`), provisions default `inbound_email` source. Returns `201`. |
| `POST /api/hunts/preview-memory` | Authenticated | `{ structuredCriteria, freeFormGoals }` | *(Recommended helper for Setup Wizard Step 3)* Synthesizes draft `HouseHuntMemoryDoc` + `renderedPrompt` prior to final hunt creation. |
| `GET /api/hunts/:huntId` | `viewer+` | — | Returns hunt config (`annualGrossIncomeUsd` masked/redacted for non-`owner` roles!), active memory version, collaborators, active sources, and (for `owner` only) pending `house_hunt_invitations`. |
| `PATCH /api/hunts/:huntId/criteria` | `owner` | `Partial<StructuredCriteria>` | Validates and updates `structured_criteria`. Optionally prompts/triggers memory reconciliation. |
| `POST /api/hunts/:huntId/invites` | `owner` | `{ email, role: 'editor'\|'viewer', digestSubscribed?: boolean }` | Stores SHA-256 `token_hash` with 7-day `expires_at` in `house_hunt_invitations` and dispatches invitation email. |
| `POST /api/invites/:token/accept` | Authenticated | — | Validates 7-day expiry & single-use status, inserts caller into `house_hunt_members`, marks invite accepted, and clears `hs_invite_token`. Idempotent (`200`) if `accepted_by_user_id === session.user.id` (auto-consumed during new-user signup). |
| `PATCH /api/hunts/:huntId/members/:memberId` | Self or `owner` | `{ digestSubscribed?: boolean, role?: 'editor'\|'viewer' }` | Non-owners may only toggle their own `digestSubscribed`; only `owner` may change `role`. |
| `DELETE /api/hunts/:huntId/members/:memberId` | `owner` | — | Revokes collaborator membership (immediately invalidating any outstanding email voting links). |

### 2.3 Memory Management & Linear History

| Method & Path | Min Role | Request Body | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts/:huntId/memory/versions` | `viewer+` | — | Linear changelog of all `house_hunt_memory_versions` (`version_num DESC`), including `change_summary`, `diff_ops`, and attributing feedback metadata. |
| `PATCH /api/hunts/:huntId/memory` | `owner` | `{ narrativeSummary, rules, changeSummary? }` | Enforces `<= 40` rules, deterministically compiles `renderedPrompt`, supersedes version `N`, inserts active version `N + 1` in a transaction. |
| `POST /api/hunts/:huntId/memory/:versionId/rollback` | `owner` | — | Clones historical `versionId` forward as a new `active` version `N + 1` without mutating or deleting `1..N`. |

### 2.4 Listing Feed, Manual Ingestion & Feedback

| Method & Path | Min Role | Query / Request Body | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts/:huntId/listings` | `viewer+` | `?status=&tier=&cursor=&limit=20` | Cursor-paginated feed sorted by `(judge_score DESC, id DESC)`, returning extracted features, pros/cons, `verifyWithLandlord`, deadline, and member feedback history. |
| `PATCH /api/hunts/:huntId/listings/:listingId/status` | `editor+` | `{ applicationStatus }` | Transitions workflow status (`new`, `reviewing`, `applied`, `waitlisted`, `passed`, `unavailable`). |
| `POST /api/hunts/:huntId/listings/:listingId/feedback` | `editor+` | `{ rating, commentText?, reportFlag? }` | Saves `listing_feedback` (`source = 'web'`). If `reportFlag` is absent (or `commentText` expresses general preferences), runs Stage 3 Feedback Miner and returns `{ feedback, memoryUpdated, newMemoryVersion? }`. |
| `POST /api/hunts/:huntId/listings/manual` | `editor+` | `{ url?: string, rawText?: string, title?: string }` | Enforces SSRF guardrails on `url`, runs Stage 1 -> Hard Filter -> Stage 2 synchronously, persists (even if `weak` when explicitly requested via optional `forcePersist` flag so user sees why it failed!), and returns full evaluation breakdown. |

### 2.5 Sources, Pipeline Runs & Webhooks

| Method & Path | Auth / Min Role | Request Body | Response & Behavior |
| :--- | :--- | :--- | :--- |
| `GET /api/hunts/:huntId/sources` | `owner` | — | Lists configured `ingestion_sources` and health metadata. |
| `POST /api/hunts/:huntId/sources` | `owner` | `{ adapterType, label, config, enabled }` | Registers a source adapter on the hunt. |
| `PATCH /api/hunts/:huntId/sources/:sourceId` | `owner` | `{ label?, config?, enabled? }` | Updates adapter settings or toggles `enabled`. |
| `POST /api/hunts/:huntId/runs` | `owner` | `{ sourceIds?: string[] }` | Triggers an ad-hoc ingestion + evaluation pipeline run (rate-limited per hunt to prevent accidental spam clicks). |
| `GET /api/hunts/:huntId/runs` | `owner` | `?limit=25` | Returns `pipeline_runs` telemetry (`stats`, `token_usage`, `errors`, duration). |
| `POST /api/webhooks/inbound-email` | Webhook Signature (`x-webhook-secret` or Svix HMAC) | Provider email payload | Verifies cryptographic signature, resolves `hunt-<alias>` to `hunt_id`, enforces daily cap & `provider_message_id` idempotency, inserts `inbound_emails` (or routes digest replies when addressed to `reply+<token>@inbound.<domain>`). Returns `202 Accepted`. |

### 2.6 Zero-Login Email Action Endpoints (7-Day HMAC)

| Method & Path | Auth | Behavior |
| :--- | :--- | :--- |
| `GET /api/email-actions/vote?token=<hmac>` | Signed 7-day HMAC token | **Strictly idempotent / zero DB writes** (safe against Outlook/Proofpoint/Gmail link pre-fetchers). Verifies HMAC-SHA256 `{ huntId, listingId, userId, rating, exp }`. If valid, renders a high-contrast, `>= 18px` HTML confirmation page showing the listing title, chosen rating badge, optional large-text feedback textarea, and a **Confirm Rating** submit button. If expired (`> 7 days`), renders a friendly 1-click Magic Link recovery screen. |
| `POST /api/email-actions/vote` | Signed 7-day HMAC token + form POST | Re-verifies HMAC signature & `exp`, confirms `userId` still holds an active `owner` or `editor` row in `house_hunt_members`, records `listing_feedback` (`source = 'email_link'`), runs Stage 3 Feedback Miner, and renders an accessible confirmation receipt with a link to view the full feed. |
