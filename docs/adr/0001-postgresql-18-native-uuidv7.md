# ADR-0001: PostgreSQL 18 + Native `uuidv7()` Primary Keys

- **Status:** Accepted
- **Related Specs:** [`specs/01-data-model.md`](../../specs/01-data-model.md), [`specs/08-observability-security-and-ops.md`](../../specs/08-observability-security-and-ops.md)

## Context

Housing Scout requires non-enumerable primary keys for security across multi-hunt resources (`house_hunts`, `listings`, `listing_feedback`) while avoiding B-tree page-split fragmentation and random-I/O penalties caused by random `uuidv4` keys. We also deploy to Neon Serverless Postgres in production and Docker Compose locally.

## Decision

1. Target **PostgreSQL 18** (`postgres:18-alpine` locally; Neon PostgreSQL 18 in cloud), aligning with Neon's default engine without adopting unstable pre-release engines.
2. Use PostgreSQL 18's built-in **`uuidv7()`** function via a shared Drizzle helper (`uuidv7Pk()`) across all domain tables, while keeping Better Auth identity tables on `text('id').primaryKey()` per upstream requirements.
3. Mount local Docker Compose persistent volumes at **`/var/lib/postgresql`** (not `/var/lib/postgresql/data`, matching PostgreSQL 18 container layout).

## Consequences

- Time-ordered UUIDv7 keys preserve B-tree insert locality and enable natural cursor pagination (`(judge_score DESC, id DESC)`) with zero external ULID/UUID JS generation needed on inserts.
- Developers must use `/var/lib/postgresql` in `docker-compose.yml` to avoid container startup volume errors on PostgreSQL 18.
