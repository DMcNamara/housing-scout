# ADR-0007: Confidence-Aware Structured LLM Extraction + Deterministic Hard Filters

- **Status:** Accepted
- **Related Specs:** [`specs/05-evaluation-pipeline-and-ami.md`](../../specs/05-evaluation-pipeline-and-ami.md)

## Context

Housing listings are noisy, inconsistent prose, making regex-only parsing brittle, while pure single-prompt LLM scoring is opaque, costly, and prone to hallucinated rejections when an attribute (such as elevator access or pet policy) is simply omitted from the listing.

## Decision

Split evaluation into three explicit stages:
1. **Stage 1 (Fast Gemini Model):** Extract multi-unit offerings (`unitOfferings[]`) and listing attributes wrapped in `{ value, confidence: 'high' | 'medium' | 'low' | 'unknown', quote }` via Vercel AI SDK `generateText({ output: Output.object({ schema }) })`.
2. **Deterministic Hard Filter Gate (Pure TypeScript):** Verify each supporting `quote` substring appears in `rawText` before any rejection (downgrading missing quotes to `'low'`). Reject candidates only when absolute rules fail with `high`/`medium` confidence—and for unit-level rules, only when **every** offering in `unitOfferings[]` fails. **Never** reject `'low'` or `'unknown'` confidence attributes, passing them onward for `verifyWithLandlord` checklists.
3. **Stage 2 (Reasoning Gemini Model):** Score surviving candidates (`0..100`) against active versioned preference memory and generate a `<= 400`-character senior-friendly summary.

## Consequences

- Eliminates training-data requirements while keeping every rejection auditable in `seen_listings.reject_reason`.
- Prevents silent false negatives on sparse listings where accessibility or utility details must be verified by calling the landlord.
