# 02 — Authentication, Authorization & Collaborative Sharing Specification

> **Related ADRs:** [ADR-0003](../docs/adr/0003-split-invitations-table-capability-tokens.md), [ADR-0004](../docs/adr/0004-unified-7-day-token-ttl.md)

## 1. Authentication Subsystem (Better Auth)

- **Engine:** Self-hosted `better-auth` persisted directly in PostgreSQL 18 (`users`, `sessions`, `accounts`, `verifications`) — zero third-party identity SaaS lock-in or per-MAU fees.
- **Supported Sign-In Methods:**
  1. **Google OAuth 2.0:** Single-click sign-in via Google account.
  2. **Magic Link Email:** Passwordless login email sent via `EmailSender` (Resend in cloud, Mailpit locally).
- **Magic Link Token Lifespan:** Strict **15-minute TTL** (`900` seconds), single-use, invalidated immediately on consumption.
- **Session Handling:** HTTP-only, `Secure` (in production), `SameSite=Lax` cookie validated on all protected Fastify `/api/*` endpoints.

### 1.1 Closed / Invite-Only Admission Policy
Public web sign-ups from `/login` are **disabled** for both Google OAuth and Magic Link. A caller may authenticate or create a new `users` record **only** if at least one of the following holds:
1. **Existing User:** Normalized email already exists in `users` (returning sign-in).
2. **Bootstrap Admin Allowlist:** Normalized email is listed in `BOOTSTRAP_ADMIN_EMAILS` (comma-separated environment variable used solely to bootstrap initial hunt owner account(s)).
3. **Valid Invitation:** Request carries a valid, unexpired (`expires_at > now()`), unconsumed (`accepted_at IS NULL`) `hs_invite_token` `HttpOnly` cookie (`SameSite=Lax`, `Secure` in production, 15-minute TTL) set by `POST /api/invites/:token/prepare`—preserving **Token-as-Capability** when the invitee signs in with a different Google OAuth email—**or** the normalized email matches an active, unexpired, unaccepted `house_hunt_invitations.invited_email`.

**Dual Enforcement (Preventing Quota Abuse & Account Minting):**
- **Magic Link Pre-Send Gate:** Run the admission check **before** Better Auth writes a `verifications` row or invokes `EmailSender`. Uninvited addresses receive `403 INVITE_REQUIRED` with **zero** rows created and **zero** emails dispatched (protecting Resend free-tier quota).
- **Better Auth `databaseHooks.user.create.before`:** Re-run the exact same admission check right before persisting any new `users` row so uninvited Google OAuth sign-ups (and any other auth entrypoints) abort with `403 INVITE_REQUIRED`.
- **Atomic Auto-Consume (`databaseHooks.user.create.after`):** When a brand-new user is created via an invitation (`hs_invite_token` cookie or matching `invited_email`), atomically lock the invitation row (`FOR UPDATE`), verify `accepted_at IS NULL AND expires_at > now()`, insert the `house_hunt_members` row, set `accepted_at = now()` and `accepted_by_user_id = user.id`, and clear the `hs_invite_token` cookie. This guarantees a single invitation link can never mint multiple user accounts.

---

## 2. Multi-Hunt Role-Based Access Control (RBAC)

Users can own or collaborate on multiple independent `house_hunts`. Every protected `/api/hunts/:huntId/*` endpoint enforces membership via `requireHuntRole(minimumRole)` where role hierarchy is `viewer < editor < owner`.

| Capability | `owner` | `editor` | `viewer` |
| :--- | :---: | :---: | :---: |
| View hunt criteria, evaluated listings, pros/cons & comments | Yes | Yes | Yes |
| View memory changelog & rule history | Yes | Yes | Yes |
| Toggle own `digestSubscribed` preference | Yes | Yes | Yes |
| Vote on listings (*Interested*, *Maybe*, *Not a Fit*) via Web or Email Link | Yes | Yes | **No** |
| Submit voice/text feedback notes (triggers Stage 3 Miner on non-hard preferences) | Yes | Yes | **No** |
| Flag listing as *Listing Gone / Bad Data* | Yes | Yes | **No** |
| Update `application_status` (`new` -> `reviewing` -> `applied` -> `waitlisted` -> `passed`) | Yes | Yes | **No** |
| Manually submit listing URL or pasted text | Yes | Yes | **No** |
| Edit `StructuredCriteria` (`PATCH /api/hunts/:huntId/criteria`) | Yes | **No** | **No** |
| Directly edit, add/remove `hard_constraint` rules, or rollback `HouseHuntMemoryDoc` versions | Yes | **No** | **No** |
| Manage `ingestion_sources` & trigger ad-hoc pipeline runs | Yes | **No** | **No** |
| View pipeline run telemetry, errors & token spend | Yes | **No** | **No** |
| Invite or remove collaborators / edit other members' preferences | Yes | **No** | **No** |

---

## 3. Collaborative Invitations (7-Day Capability Token Pattern)

Pending invites live in `house_hunt_invitations` rather than nullable rows in `house_hunt_members`:

1. **Issuance (`POST /api/hunts/:huntId/invites` — `owner` only):**
   - Accepts `{ email, role: 'editor' | 'viewer', digestSubscribed?: boolean }`.
   - Generates 32 bytes of CSPRNG entropy encoded as URL-safe base64 (`rawToken`).
   - Persists only `token_hash = sha256(rawToken)` in `house_hunt_invitations` with `expires_at = now() + 7 days`.
   - Sends an accessible invitation email containing `https://<app-origin>/invites/<rawToken>`.
2. **Pre-Auth Preparation (`POST /api/invites/:token/prepare` — Public, rate-limited):**
   - Computes `sha256(token)` and verifies an invitation exists with `expires_at > now()` and `accepted_at IS NULL` (`404` if unknown, `410 Gone` if expired or already consumed).
   - Sets the short-lived `HttpOnly` `hs_invite_token` cookie (`SameSite=Lax`, `Secure` in production, **15-minute TTL**) authorizing the invitee to pass the invite-only admission gate during Google OAuth or Magic Link sign-up even if their OAuth email differs from `invited_email`.
   - Returns non-sensitive preview metadata `{ huntName, inviterName, role }` (no criteria, income, or listing data).
3. **Consumption (`POST /api/invites/:token/accept` — authenticated user):**
   - Used by already-existing users (and safely **idempotent** if `accepted_by_user_id === session.user.id` because `databaseHooks.user.create.after` already consumed the invite during brand-new account signup).
   - Requires an active Better Auth session (if unauthenticated, UI calls `prepare` first and prompts Google OAuth or Magic Link, preserving `/invites/:token` as the post-login redirect).
   - Computes `sha256(token)` and selects matching row in `house_hunt_invitations` `FOR UPDATE`.
   - Rejects with:
     - `404` if hash does not exist.
     - `410 Gone` if `expires_at <= now()` or (`accepted_at IS NOT NULL` and `accepted_by_user_id !== session.user.id`).
   - **Token-as-Capability Semantics:** Acceptance succeeds even if the authenticated user's `users.email` differs from `invited_email` (e.g., an invite sent to a senior's work/Yahoo address accepted after signing in with their Gmail account).
   - Inserts into `house_hunt_members` (`ON CONFLICT (hunt_id, user_id) DO NOTHING` — never demoting an existing `owner` or `editor`), sets `accepted_at = now()` and `accepted_by_user_id = session.user.id`, and clears `hs_invite_token`.
4. **Revocation:**
   - Removing a member deletes their row from `house_hunt_members`.
   - Because zero-login email voting (`POST /api/email-actions/vote`) re-queries `house_hunt_members` on every request, revoking a collaborator or demoting them to `viewer` **immediately** invalidates any outstanding 7-day digest action links they received.

---

## 4. Acceptance Criteria

- **Given** a pending invitation created 6 days ago for `helper@example.com`, **when** the recipient signs in via Google OAuth as `helper.personal@gmail.com` and calls `POST /api/invites/:token/accept`, **then** they become a `house_hunt_members` participant with the invited role and a second call with the same token returns `410 Gone`.
- **Given** an unaccepted invitation in `house_hunt_invitations`, **when** the daily digest job runs, **then** zero digest emails are sent to `invited_email`.
- **Given** a `viewer` member, **when** they call `PATCH /api/hunts/:huntId/members/:theirMemberId` with `{ digestSubscribed: false }`, **then** the update succeeds (`200`), **whereas** calling `POST /api/hunts/:huntId/listings/:listingId/feedback` returns `403 Forbidden`.
- **Given** an uninvited stranger (`stranger@example.com` not in `users`, not in `BOOTSTRAP_ADMIN_EMAILS`, no valid `hs_invite_token` cookie, no matching active invitation), **when** they attempt Magic Link or Google OAuth sign-in from `/login`, **then** the API returns `403 INVITE_REQUIRED`, **zero** `users` or `verifications` rows are inserted, and **zero** emails are dispatched.
- **Given** an email listed in `BOOTSTRAP_ADMIN_EMAILS` with an empty `users` table, **when** that owner signs in via Magic Link or Google OAuth, **then** account creation succeeds and they can create the first hunt and issue invitations.
- **Given** a single valid invitation link consumed during brand-new account signup (`user.create.after`), **when** a second unauthenticated person visits the same `/invites/:token` link and tries to create a second account, **then** `POST /api/invites/:token/prepare` returns `410 Gone` and `user.create.before` blocks creation with `403 INVITE_REQUIRED`.
