# ADR-0009: AMI Heuristic-to-HUD Lookup Progression & Strict Income Privacy Boundary

- **Status:** Accepted
- **Related Specs:** [`specs/03-hunt-setup-and-memory.md`](../../specs/03-hunt-setup-and-memory.md), [`specs/05-evaluation-pipeline-and-ami.md`](../../specs/05-evaluation-pipeline-and-ami.md), [`specs/10-spec-review-and-open-decisions.md`](../../specs/10-spec-review-and-open-decisions.md)

## Context

HUD Area Median Income (AMI) limits do not scale linearly from regional Median Family Income (e.g., FY 2026 Nassau-Suffolk MFI is `$164,300` while 1-person 50% AMI is `$57,550`; NYC MFI is `$104,300` while 1-person 50% AMI is `$59,400`). Additionally, household pre-tax income (`annualGrossIncomeUsd`) is sensitive personal financial data that should never be transmitted to third-party LLM providers or telemetry logs.

## Decision

1. **Strict Privacy Boundary:** Strip `annualGrossIncomeUsd` from all LLM prompts, non-owner API payloads, and telemetry spans. Perform all dollar-cap comparisons strictly inside local deterministic TypeScript/SQL, passing only a sanitized qualification label to Stage 2.
2. **Phased HUD Accuracy (v1 Static Seed -> v2 Automated Sync):** Seed `hud_income_limits` in **v1** with static FY 2026 HUD Section 8 and LIHTC income schedules for Nassau-Suffolk, NYC Metro (Queens/Brooklyn), and Greater Boston (using `estimatedHouseholdAmiPercent` only as a fallback when `annualGrossIncomeUsd` is omitted or outside seeded regions), then automate annual synchronization and nationwide county expansion in **v2** via `AmiLookupService` (`GET /il/data` and `GET /mtspil/data`).

## Consequences

- Zero leakage of sensitive senior financial figures to external model APIs.
- Accurate statutory eligibility checks across NY, Long Island, and Massachusetts HUD Metro FMR Areas with zero runtime HUD API latency.
