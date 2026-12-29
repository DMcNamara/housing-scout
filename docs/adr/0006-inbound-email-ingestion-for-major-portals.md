# ADR-0006: Inbound Email Forwarding Architecture for Major Portals

- **Status:** Deferred (v1.1 — v1 MVP starts with `lihp` + `manual`)
- **Related Specs:** [`specs/04-ingestion-adapters.md`](../../specs/04-ingestion-adapters.md), [`specs/06-api-contract.md`](../../specs/06-api-contract.md)

## Context

Major private rental aggregators (Zillow, Realtor.com, Apartment List) enforce partner-only APIs and aggressive anti-bot WAFs against datacenter IPs, while consumer Gemini Connectors for Realtor.com and Apartment List cannot be called headlessly from Cloud Run Jobs.

## Decision

Provision every hunt with a dedicated forwarding alias (`hunt-<alias>@inbound.<domain>`) routed primarily via a **Cloudflare Email Worker** (`infra/cloudflare-email-worker/`) to an HMAC-verified webhook (`POST /api/webhooks/inbound-email`), keeping Resend's 100/day free tier reserved strictly for outbound transactional mail. Store incoming messages in `inbound_emails` (relaying Gmail forwarding-confirmation emails directly to the owner), enqueue a `process_inbound_email` job in Postgres `jobs`, and decompose multi-property alert digests into `RawCandidate` records using the fast Gemini model inside `InboundEmailAdapter`.

## Consequences

- $0 incremental scraping infrastructure cost and zero bot-blocking fragility across Zillow, Realtor.com, Apartment List, NYC Housing Connect emails, and Craigslist saved-search alerts.
- Requires 30-day body pruning on processed `inbound_emails` to keep database usage well within Neon's 500 MB free-tier storage cap.
