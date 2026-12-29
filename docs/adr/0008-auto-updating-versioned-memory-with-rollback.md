# ADR-0008: Auto-Updating Versioned Preference Memory With Linear 1-Click Rollback

- **Status:** Accepted
- **Related Specs:** [`specs/01-data-model.md`](../../specs/01-data-model.md), [`specs/03-hunt-setup-and-memory.md`](../../specs/03-hunt-setup-and-memory.md)

## Context

Seniors discover true housing priorities iteratively while reviewing real apartments (often via quick voice comments), rather than specifying every nuance upfront in a form. However, unguarded prompt self-modification can accumulate noise, bloat context windows, or introduce unintended constraints.

## Decision

1. Mine user votes and comments in Stage 3 (`MinedFeedbackResult`) using an explicit prompt scoring rubric and auto-apply `memoryDiffOps` **only** when `relevanceScore >= 0.7`, `isFilterable === true`, and `scope` is `'durable_preference'` or `'mixed'`.
2. Enforce a strict **40-rule ceiling** on `HouseHuntMemoryDoc` (compacting soft signals when approaching the cap) and lock **`hard_constraint` mutations strictly to explicit `owner` edits** (Stage 3 auto-mining may only mutate `strong_preference`, `soft_signal`, and `dislike` rules).
3. Persist every mutation inside an atomic PostgreSQL transaction as an immutable linear version (`version_num = N + 1`), implementing 1-click rollback by cloning the target historical version forward as version `N + 1`.

## Consequences

- Search quality improves organically from natural voice/text feedback without manual prompt engineering.
- Full audit trail attributing every preference change to its `source_feedback_id`, with instant, non-destructive recovery if an update over-constrains results.
