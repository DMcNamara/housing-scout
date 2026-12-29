# ADR-0005: Lightweight `seen_listings` Content-Hash Deduplication Gate

- **Status:** Accepted
- **Related Specs:** [`specs/01-data-model.md`](../../specs/01-data-model.md), [`specs/04-ingestion-adapters.md`](../../specs/04-ingestion-adapters.md)

## Context

Affordable housing portals (`lihp.org`, `HousingSearch.ny.gov`, `Housing Navigator MA`, `NYC Housing Connect`) return largely static catalogs night after night, where the same 100–300 open waitlists or rental developments reappear for weeks. Re-running LLM extraction on unchanged listings every night wastes 80–95% of tokens, yet skipping purely by `external_id` misses crucial rent reductions or waitlist re-openings.

## Decision

Maintain a lightweight `seen_listings` gate tracking `(hunt_id, source_id, external_id)`, `canonical_address_hash`, and a normalized SHA-256 `content_hash`. Unchanged hashes short-circuit before Stage 1 (`0` LLM tokens); changed hashes re-enter the pipeline and upsert `listings` without overwriting user `application_status`.

## Consequences

- Reduces steady-state Gemini API expenditure by 80–95% (~$0.50–$2.00/month for 1–3 active hunts).
- Automatically catches material price drops and waitlist status changes while supporting cross-source canonical address merging.
