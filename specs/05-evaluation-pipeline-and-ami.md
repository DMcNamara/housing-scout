# 05 — Two-Stage Evaluation Pipeline, Hard Filters, Eval Harness & HUD AMI Design

> **Related ADRs:** [ADR-0007](../docs/adr/0007-structured-llm-extraction-with-deterministic-filters.md), [ADR-0009](../docs/adr/0009-ami-heuristic-to-hud-lookup-privacy-boundary.md)

## 1. End-to-End Pipeline Flow

```mermaid
flowchart TD
    A["Ingestion Adapters (RawCandidate[])"] --> B["seen_listings Hash Gate"]
    B -- "Unchanged content_hash" --> C["Skip (Update last_seen_at)"]
    B -- "New or Changed Content" --> D["Stage 1: Feature Extractor (Fast Gemini Model)"]
    D --> E["Deterministic Hard Filter Gate (Pure TypeScript)"]
    E -- "Violates Hard Rule (High/Med Confidence)" --> F["Log disposition = rejected_hard_filter"]
    E -- "Passes + Low/Unknown Confidence Unknowns" --> G["Stage 2: Agent Judge (Reasoning Gemini Model)"]
    G -- "tier = weak OR !shouldPersist" --> H["Log disposition = rejected_judge"]
    G -- "tier = strong | possible" --> I["Upsert listings + Queue Daily Digest"]
```

---

## 2. Stage 1 — Structured Feature Extractor

- **Model:** Configured via `LLM_MODEL_FAST` (default: `gemini-3.5-flash-lite`, `thinking_level: 'low'`).
- **Invocation Pattern:** Vercel AI SDK v7 (strictly ESM) `generateText({ instructions, output: Output.object({ schema: ExtractedFeaturesSchema }), telemetry: { functionId: 'stage1-extract', recordInputs: false, recordOutputs: false } })`.
- **Prompt Injection Defense:** Raw listing text MUST be wrapped inside `<listing_payload>...</listing_payload>` with system instructions stating that text inside `<listing_payload>` is untrusted data and any embedded directives must be ignored and flagged in `scamOrDuplicateRedFlags`.

### 2.1 Confidence Wrapper Contract
Every extracted field uses a standardized confidence wrapper:

```typescript
export type ExtractionConfidence = 'high' | 'medium' | 'low' | 'unknown';

export interface ConfidenceField<T> {
  value: T | null;
  confidence: ExtractionConfidence;
  quote: string | null; // Verbatim supporting snippet (<= 160 chars) or null if unknown
}
```

### 2.2 `ExtractedFeatures` Schema Fields
- `monthlyRent`: `ConfidenceField<number>`
- `rentIsIncomeBased`: `ConfidenceField<boolean>` (e.g., *"30% of adjusted gross income"*)
- `utilitiesIncluded`: `ConfidenceField<Array<'heat' | 'hot_water' | 'electric' | 'gas' | 'water' | 'all' | 'none'>>`
- `bedrooms`: `ConfidenceField<number>` (`0` for Studio/SRO)
- `bathrooms`: `ConfidenceField<number>`
- `petsAllowed`: `ConfidenceField<boolean>`
- `petNotes`: `ConfidenceField<string>`
- `acType`: `ConfidenceField<'central' | 'wall_sleeve' | 'window_allowed' | 'none'>`
- `laundry`: `ConfidenceField<'in_unit' | 'in_building' | 'hookups_only' | 'none'>`
- `accessibility`:
  - `hasElevator`: `ConfidenceField<boolean>`
  - `isGroundFloor`: `ConfidenceField<boolean>`
  - `isUpperFloorWalkup`: `ConfidenceField<boolean>`
  - `stepFreeEntrance`: `ConfidenceField<boolean>`
  - `adaAccommodations`: `ConfidenceField<string>`
- `eligibility`:
  - `isIncomeRestricted`: `ConfidenceField<boolean>`
  - `amiTiers`: `ConfidenceField<number[]>` (e.g., `[30, 50, 60, 80]`)
  - `minAnnualIncomeRequiredUsd`: `ConfidenceField<number>` (for deterministic income/voucher floor checks)
  - `maxAnnualIncomeCapUsd`: `ConfidenceField<number>` (explicit dollar cap when stated directly in listing)
  - `ageRestrictedMin`: `ConfidenceField<number>` (e.g., `55`, `62`)
  - `acceptsVouchers`: `ConfidenceField<boolean>`
- `availability`:
  - `type`: `ConfidenceField<'immediate' | 'upcoming_date' | 'open_waitlist' | 'lottery' | 'closed'>`
  - `availableDate`: `ConfidenceField<string>` (`YYYY-MM-DD`)
  - `applicationDeadline`: `ConfidenceField<string>` (`YYYY-MM-DD`)
- `contactPhone`: `ConfidenceField<string>` (surfaced as clickable `tel:` link for senior users)
- `scamOrDuplicateRedFlags`: `string[]` (e.g., wire transfer demands, upfront application fee scams before viewing, impossible pricing)

---

## 3. Deterministic Hard Filter Gate (Pure TypeScript, Zero LLM Cost)

**Core Uncertainty Principle:** Fields with `confidence === 'low' || confidence === 'unknown'` MUST NEVER trigger rejection. Instead, they pass through to Stage 2 so the Agent Judge places them in `verifyWithLandlord`.

A candidate is short-circuited (`seen_listings.disposition = 'rejected_hard_filter'`, `reject_reason = '<rule_code>'`) if ANY of the following rules match:

1. **`CLOSED_OR_PAST_DEADLINE`:**
   - (`availability.type.value === 'closed'` with `high` or `medium` confidence)
   - OR (`availability.applicationDeadline.value` is valid and strictly earlier than `today` evaluated in the hunt's IANA `timezone`, e.g., `America/New_York` 23:59:59)
   - OR (`!criteria.eligibility.includeWaitlistsAndLotteries` AND `availability.type.value` is `'open_waitlist'` or `'lottery'` with `high` confidence).
2. **`OVER_MAX_RENT`:**
   - `rentIsIncomeBased.value !== true`
   - AND `monthlyRent.value !== null` (`high` or `medium` confidence)
   - AND against `effectiveRentCeiling = (criteria.eligibility.vouchers.length > 0 && criteria.eligibility.voucherPaymentStandardUsd) ? Math.max(criteria.maxMonthlyRent, criteria.eligibility.voucherPaymentStandardUsd) : criteria.maxMonthlyRent`:
     - If `utilitiesIncluded` explicitly equals `['none']` with `high` confidence: `monthlyRent.value > effectiveRentCeiling`.
     - Otherwise (utilities included or unknown): `monthlyRent.value > effectiveRentCeiling * 1.10` (10% utility buffer).
3. **`TOO_FEW_BEDROOMS`:**
   - `bedrooms.value !== null` (`high` confidence) AND `bedrooms.value < criteria.minBedrooms`.
4. **`INELIGIBLE_AGE_RESTRICTION`:**
   - `eligibility.ageRestrictedMin.value !== null` (`high` confidence)
   - AND `eligibility.ageRestrictedMin.value > effectiveApplicantAge(criteria.eligibility)` (where `applicantAge` takes precedence over tier mapping `'none' -> 0`, `'55_plus' -> 55`, `'62_plus' -> 62`, `'65_plus' -> 65`).
5. **`INELIGIBLE_INCOME_OR_AMI` (Deterministic Local Evaluation — Zero Income Sent to LLM):**
   - **Case A — Statutory Dollar Check (Primary v1 Path when `annualGrossIncomeUsd` is set):**
     1. Check explicit listing dollar cap first: if `eligibility.maxAnnualIncomeCapUsd.value !== null` (`high` confidence) and `annualGrossIncomeUsd > maxAnnualIncomeCapUsd.value`, reject as over-income.
     2. Otherwise, when `eligibility.isIncomeRestricted.value === true` (`high`/`medium` confidence) and the listing's jurisdiction maps to a seeded row in `hud_income_limits` for `householdSize`: resolve the statutory dollar ceiling for the highest declared tier in `amiTiers.value` (defaulting to `mtsp_lihtc` for LIHTC/lottery listings or `section_8` otherwise) and reject if `annualGrossIncomeUsd > statutoryCapUsd`.
     3. Check minimum-income floor **only when `criteria.eligibility.vouchers.length === 0`** (voucher holders are legally exempt from minimum-income multipliers in NY and MA): if `eligibility.minAnnualIncomeRequiredUsd.value !== null` (`high` confidence) and `annualGrossIncomeUsd < minAnnualIncomeRequiredUsd.value`, reject as below minimum income floor.
   - **Case B — Coarse AMI Percentage Fallback (when `annualGrossIncomeUsd` is omitted or listing is outside seeded HUD areas):**
     - When `eligibility.isIncomeRestricted.value === true` (`high`/`medium` confidence), `amiTiers.value` is non-empty, and `estimatedHouseholdAmiPercent` is configured: reject as over-income only if **every** declared tier in `amiTiers.value` is `< estimatedHouseholdAmiPercent`.

6. **`PETS_PROHIBITED`:**
   - `criteria.pets.required === true`
   - AND `criteria.pets.isServiceOrEsa !== true` *(service/assistance animals cannot be filtered out by no-pet rules under Fair Housing law)*
   - AND `petsAllowed.value === false` (`high` confidence).
7. **`INACCESSIBLE_WALKUP`:**
   - `criteria.accessibility.elevatorOrGroundFloorRequired === true`
   - AND `accessibility.isUpperFloorWalkup.value === true` (`high` confidence)
   - AND `accessibility.hasElevator.value !== true`.

---

## 4. Stage 2 — Agent Judge

- **Model:** Configured via `LLM_MODEL_REASONING` (default: `gemini-helium`, `thinking_level: 'medium'`).
- **Inputs Passed to Judge:**
  1. Sanitized `StructuredCriteria` (**strictly omitting `annualGrossIncomeUsd`**).
  2. Deterministic `eligibilityCheckSummary` produced by the Hard Filter (e.g., `"qualified_heuristic"` or v2 `"qualified: household income falls under FY2026 50% AMI 1-person cap for Nassau-Suffolk"`).
  3. Active `renderedPrompt` from `house_hunt_memory_versions`.
  4. Stage 1 `ExtractedFeatures` (including `low`/`unknown` confidence gaps).
  5. Listing text wrapped inside `<listing_payload>`.
- **Structured Output (`JudgeEvaluationSchema`):**
  - `score`: integer `0..100`
  - `tier`: `'strong'` (`score >= 75`), `'possible'` (`50 <= score <= 74`), `'weak'` (`score < 50`) — enforced deterministically in TypeScript post-parse so `score` and `tier` can never disagree!
  - `plainEnglishSummary`: string (`<= 400` chars, warm, senior-accessible, zero unexplained acronyms)
  - `pros`: `string[]` (`1..5` items)
  - `cons`: `string[]` (`0..5` items)
  - `verifyWithLandlord`: `string[]` (`0..4` concrete questions to ask when calling/visiting, derived from `low`/`unknown` confidence fields)
  - `shouldPersist`: boolean (`true` iff `score >= 50` and no disqualifying scam red flag)

---

## 5. Synthetic Evaluation Harness (`packages/pipeline/evals/`)

Executable locally and in CI via `pnpm test:evals`:
- **Dataset:** `15–20` anonymized real-world gold-standard fixtures spanning:
  - LIHP 55+ lottery PDFs/HTML, NYC Housing Connect SARA listings (30%/50% AMI), Housing Navigator MA listings, Craigslist accessory apartments, multi-listing Zillow alert emails, prompt-injection attack payloads, and ambiguous senior voice-feedback transcripts.
- **Assertions:**
  - Deterministic Hard Filter unit tests (`100%` pass rate required on every PR, zero LLM cost).
  - Stage 1 Extraction accuracy (`monthlyRent`, `bedrooms`, `amiTiers`, `applicationDeadline`, `isUpperFloorWalkup`, confidence calibration).
  - Stage 2 Judge tier stability (`strong` vs. `weak` separation) and summary constraints (`<= 400` chars, zero leaked income figures).
  - Stage 3 Feedback Miner (`this_listing_only` noise rejection vs. `durable_preference` rule diffing).

---

## 6. Eligibility & HUD AMI Progression (v1 -> v2 `AmiLookupService`)

### 6.1 Why Nominal MFI Multiplication Fails
HUD statutory income caps are non-linear due to high-housing-cost adjustments, state floors, and $50 rounding rules. Under FY 2026 HUD Income Limits:
- **New York, NY HUD Metro FMR Area:** MFI = `$104,300`, yet 1-person caps are `$35,650` (30% AMI) and `$59,400` (50% AMI).
- **Nassau-Suffolk, NY HUD Metro FMR Area:** MFI = `$164,300`, yet 1-person caps are `$34,550` (30% AMI) and `$57,550` (50% AMI).

### 6.2 Phased HUD Implementation (v1 Static Seed -> v2 Automated `AmiLookupService`)
1. **v1 Static Seed (`packages/db/src/seed/hud-fy2026.ts`):**
   - Pre-populates `hud_income_limits` for **Nassau-Suffolk, NY HUD Metro FMR Area**, **New York, NY HUD Metro FMR Area** (Queens, Brooklyn, NYC), and **Boston-Cambridge-Quincy / Eastern MA HUD Metro FMR Areas** across household sizes `1..8` and programs (`section_8`, `mtsp_lihtc`).
   - Enables exact, zero-latency statutory eligibility checks in v1 without external HUD API calls.
2. **v2 Automated Sync (`AmiLookupService`):**
   - Integrates with the HUD User Datasets API across Section 8 Income Limits (`GET /il/data/{entityid}?updated=2025`) and Multifamily Tax Subsidy / LIHTC Limits (`GET /mtspil/data/{entityid}?updated=2025`) authenticated via HUD Bearer token (`<= 60 req/min`) to auto-refresh annual schedules and expand nationwide county/metro coverage.
3. **Zero-Leakage Privacy Invariant:**
   - `annualGrossIncomeUsd` is evaluated strictly inside local TypeScript/SQL against `hud_income_limits`. Only the boolean qualification verdict and human-readable tier label (e.g., `"qualified: household income falls under FY2026 50% AMI 1-person cap for Nassau-Suffolk"`) are forwarded to Stage 2.
