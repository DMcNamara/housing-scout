# ADR-0003: Split `house_hunt_invitations` Table With Capability Tokens

- **Status:** Accepted
- **Related Specs:** [`specs/01-data-model.md`](../../specs/01-data-model.md), [`specs/02-auth-and-collaboration.md`](../../specs/02-auth-and-collaboration.md)

## Context

Owners invite family helpers or housing advocates via email before those collaborators necessarily have a `users` account, and recipients frequently sign in via Google OAuth using a different email address than the one where they received the invitation.

## Decision

1. Isolate pending invitations in a dedicated `house_hunt_invitations` table (`role IN ('editor', 'viewer')`, SHA-256 `token_hash`, 7-day `expires_at`, single-use `accepted_at`) rather than storing nullable `user_id` rows in `house_hunt_members`.
2. Treat the 7-day token as a **capability token**: `POST /api/invites/:token/prepare` sets a short-lived `HttpOnly` `hs_invite_token` cookie (15-min TTL) so any invited user can pass the closed invite-only Better Auth sign-up gate (`databaseHooks.user.create.before` + Magic Link pre-send check) and accept the invitation regardless of whether their OAuth email matches `invited_email`.
3. Atomically consume the invitation inside `databaseHooks.user.create.after` when it mints a brand-new `users` row so a single invite link can never create multiple accounts.

## Consequences

- `house_hunt_members.user_id` remains strictly `NOT NULL` with clean `UNIQUE (hunt_id, user_id)` semantics.
- Unaccepted invitees never accidentally receive automated daily housing digests.
- Zero friction when a collaborator clicks an invite sent to one email address and signs in with another Google account.
