# ADR-0004: Unified 7-Day Lifespan for Invitations and Signed Email Actions

- **Status:** Accepted
- **Related Specs:** [`specs/02-auth-and-collaboration.md`](../../specs/02-auth-and-collaboration.md), [`specs/06-api-contract.md`](../../specs/06-api-contract.md), [`specs/07-frontend-ux-and-digests.md`](../../specs/07-frontend-ux-and-digests.md)

## Context

A 70-year-old renter may read a morning housing digest a few days after delivery, and password/login walls drastically reduce feedback completion. Conversely, corporate and webmail security scanners pre-fetch `GET` links inside emails, and revoked collaborators must not retain voting privileges via stale emails.

## Decision

1. Enforce a unified **7-day TTL** (`604,800` seconds) across both collaborator invitations and HMAC-SHA256 zero-login email voting tokens (`{ huntId, listingId, userId, rating, exp }`), while keeping Magic Link login tokens at a strict **15-minute TTL**.
2. Keep `GET /api/email-actions/vote` strictly idempotent (zero database writes), rendering a large-font confirmation form that submits via `POST /api/email-actions/vote`.
3. Re-query `house_hunt_members` on `POST` to verify active `owner` or `editor` status before persisting feedback.

## Consequences

- Seniors get a comfortable full week to vote directly from email without logging in, and expired links degrade gracefully to a 1-click Magic Link recovery screen.
- Enterprise email link scanners cannot cast phantom votes or mutate preference memory.
- Revoking or demoting a collaborator takes effect immediately across already-sent emails.
