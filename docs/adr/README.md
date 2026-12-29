# Architecture Decision Records (ADRs)

This directory codifies key architectural, data-modeling, security, and operational decisions for **Housing Scout**.

| ADR | Title | Status |
| :--- | :--- | :--- |
| [0001](./0001-postgresql-18-native-uuidv7.md) | PostgreSQL 18 + Native `uuidv7()` Primary Keys | Accepted |
| [0002](./0002-text-check-constraints-over-pgenum.md) | `text` + `CHECK` Constraints Over Native `pgEnum` | Accepted |
| [0003](./0003-split-invitations-table-capability-tokens.md) | Split `house_hunt_invitations` Table With Capability Tokens | Accepted |
| [0004](./0004-unified-7-day-token-ttl.md) | Unified 7-Day Lifespan for Invitations and Signed Email Actions | Accepted |
| [0005](./0005-seen-listings-content-hash-deduplication.md) | Lightweight `seen_listings` Content-Hash Deduplication Gate | Accepted |
| [0006](./0006-inbound-email-ingestion-for-major-portals.md) | Inbound Email Forwarding Architecture for Major Portals | Accepted |
| [0007](./0007-structured-llm-extraction-with-deterministic-filters.md) | Confidence-Aware Structured LLM Extraction + Deterministic Hard Filters | Accepted |
| [0008](./0008-auto-updating-versioned-memory-with-rollback.md) | Auto-Updating Versioned Preference Memory With Linear 1-Click Rollback | Accepted |
| [0009](./0009-ami-heuristic-to-hud-lookup-privacy-boundary.md) | AMI Heuristic-to-HUD Lookup Progression & Strict Income Privacy Boundary | Accepted |
| [0010](./0010-opentelemetry-first-tracing-to-sentry.md) | OpenTelemetry-First Distributed Tracing Routed to Sentry v11 | Accepted |
