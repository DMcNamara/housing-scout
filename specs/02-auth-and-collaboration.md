# 02 — Authentication, Authorization & Collaborative Sharing Specification (v1 MVP)

> **Related ADRs:** [ADR-0003](../docs/adr/0003-split-invitations-table-capability-tokens.md), [ADR-0004](../docs/adr/0004-unified-7-day-token-ttl.md)

## 1. Authentication Subsystem (Better Auth — Google OAuth Only)

- **Engine:** Self-hosted `better-auth` persisted directly in PostgreSQL 18 (`users`, `sessions`, `accounts`, `verifications`) — zero third-party identity SaaS lock-in or per-MAU fees.
- **Supported Sign-In Method (v1):**
  - **Google OAuth 2.0 only:** Single-click sign-in via Google account.
- **Session Handling:** HTTP-only, `Secure` (in production), `SameSite=Lax` cookie validated on all protected Fastify `/api/*` endpoints.

### 1.1 Closed Allowlist Admission Policy
Public web sign-ups from `/login` are **disabled**. A caller may create a new `users` record **only** if at least one of the following holds:
1. **Existing User:** Normalized email already exists in `users` (returning sign-in).
2. **Bootstrap Admin Allowlist:** Normalized email is listed in `BOOTSTRAP_ADMIN_EMAILS` (comma-separated environment variable used solely to bootstrap initial hunt owner account(s)).
3. **Owner-Managed Hunt Allowlist:** Normalized Google email matches a row in `house_hunt_allowed_emails`.

**Enforcement Hooks:**
- **`databaseHooks.user.create.before`:** Checks the normalized email against `BOOTSTRAP_ADMIN_EMAILS` and `house_hunt_allowed_emails`. Unlisted emails abort with `403 INVITE_REQUIRED` with **zero** `users` rows created.
- **`databaseHooks.user.create.after`:** Queries any matching rows in `house_hunt_allowed_emails` for `user.email.toLowerCase()`, inserts them into `house_hunt_members` (`ON CONFLICT (hunt_id, user_id) DO NOTHING`), and deletes the consumed `house_hunt_allowed_emails` rows.

---

## 2. Multi-Hunt Role-Based Access Control (RBAC)

Users can own or collaborate on multiple independent `house_hunts`. Every protected `/api/hunts/:huntId/*` endpoint enforces membership via `requireHuntRole(minimumRole)` where role hierarchy is `viewer < editor < owner`.

| Capability | `owner` | `editor` | `viewer` |
| :--- | :---: | :---: | :---: |
| View hunt criteria, evaluated listings, pros/cons & comments | Yes | Yes | Yes |
| View preferences summary | Yes | Yes | Yes |
| Toggle own `digestSubscribed` preference | Yes | Yes | Yes |
| Vote on listings (*Interested*, *Maybe*, *Not a Fit*) via Web or Email Link | Yes | Yes | **No** |
| Submit text feedback notes (saved in `listing_feedback`) | Yes | Yes | **No** |
| Flag listing as *Listing Gone / Bad Data* | Yes | Yes | **No** |
| Update `application_status` (`new` -> `interested` -> `reviewing` -> `applied` -> `waitlisted` -> `passed`) | Yes | Yes | **No** |
| Manually submit listing URL or pasted text | Yes | Yes | **No** |
| Edit `StructuredCriteria` (`PATCH /api/hunts/:huntId/criteria`) | Yes | **No** | **No** |
| Edit `preferences_doc` (`PATCH /api/hunts/:huntId/preferences`) | Yes | **No** | **No** |
| Manage `ingestion_sources` & trigger ad-hoc pipeline runs | Yes | **No** | **No** |
| View pipeline run telemetry, errors & token spend | Yes | **No** | **No** |
| Add/remove collaborators & allowlisted emails | Yes | **No** | **No** |

---

## 3. Collaborator Management (Email Allowlist Pattern)

1. **Adding a Collaborator (`POST /api/hunts/:huntId/members` — `owner` only):**
   - Accepts `{ email, role: 'editor' | 'viewer', digestSubscribed?: boolean }`.
   - Normalizes `email` (trimmed, lowercased).
   - If a `users` row already exists for that email, inserts directly into `house_hunt_members` (`ON CONFLICT (hunt_id, user_id) DO NOTHING`).
   - Otherwise inserts into `house_hunt_allowed_emails` (`ON CONFLICT (hunt_id, email) DO UPDATE SET role, digest_subscribed`). When that collaborator signs in with Google using that email, they are automatically joined to the hunt.
   - Optionally sends a plain-English notification email via Resend pointing to `/login` (*"You've been added to \<Hunt Name\> — sign in with Google"*).
2. **Revocation:**
   - Removing a member deletes their row from `house_hunt_members` (or `house_hunt_allowed_emails` if pending).
   - Because zero-login email voting (`POST /api/email-actions/vote`) re-queries `house_hunt_members` on every request, revoking a collaborator or demoting them to `viewer` **immediately** invalidates any outstanding 7-day digest action links they received.

---

## 4. Acceptance Criteria

- **Given** `helper@gmail.com` is added to `house_hunt_allowed_emails` as `editor`, **when** they sign in with Google as `helper@gmail.com`, **then** `user.create.after` promotes them into `house_hunt_members` with role `editor` and removes the pending allowlist row.
- **Given** an unlisted email (`stranger@gmail.com` not in `users`, not in `BOOTSTRAP_ADMIN_EMAILS`, not in `house_hunt_allowed_emails`), **when** they attempt Google OAuth sign-in from `/login`, **then** `user.create.before` blocks creation with `403 INVITE_REQUIRED` and zero `users` rows are created.
- **Given** a pending email in `house_hunt_allowed_emails`, **when** the daily digest job runs, **then** zero digest emails are sent to that email until they sign in.
- **Given** a `viewer` member, **when** they call `PATCH /api/hunts/:huntId/members/:theirMemberId` with `{ digestSubscribed: false }`, **then** the update succeeds (`200`), **whereas** calling `POST /api/hunts/:huntId/listings/:listingId/feedback` returns `403 Forbidden`.
