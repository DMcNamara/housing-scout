# ADR-0002: `text` + `CHECK` Constraints Over Native `pgEnum`

- **Status:** Accepted
- **Related Specs:** [`specs/01-data-model.md`](../../specs/01-data-model.md)

## Context

Housing Scout models numerous evolving categorical states (source adapter types, listing application lifecycle states, feedback flags, disposition codes). Native PostgreSQL `ENUM` types (`pgEnum` in Drizzle) complicate schema evolution because `ALTER TYPE ... ADD VALUE` has transactional restrictions and removing or renaming enum values requires multi-step type recreation.

## Decision

Avoid `pgEnum` entirely. Define categorical values once as TypeScript `as const` runtime tuples in `packages/shared`, declare Drizzle columns as `text('col', { enum: TUPLE })`, and enforce database-level integrity via explicit SQL `CHECK` constraints (`enumCheck()`).

## Consequences

- Adding, renaming, or retiring categorical values (such as adding `'unavailable'` to `application_status` or adding new regional `adapter_type`s) is a fast metadata-only `ALTER TABLE ... DROP/ADD CONSTRAINT` migration.
- Single source of truth across Drizzle types, Zod schemas, and database `CHECK` constraints.
