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
    G -- "tier = strong | possible" --> I["Upsert listings"]
    I -- "tier = strong (up to 5) or possible backfill (up to 3 if <5 strong; never weak)" --> J["Queue Daily Digest (remaining shown via feed count link)"]
```

---

## 2. Stage 1 — Structured Feature Extractor

- **Model:** Configured via `LLM_MODEL_FAST` (default: `gemini-3.5-flash-lite`, `thinking_level: 'low'`).
- **Invocation Pattern:** Vercel AI SDK v7 (strictly ESM) `generateText({ instructions, output: Output.object({ schema: ExtractedFeaturesSchema }), telemetry: { functionId: 'stage1-extract', recordInputs: false, recordOutputs: false } })`.
- **Prompt Injection Defense:** Raw listing text MUST be wrapped inside `<listing_payload>...</listing_payload>` with system instructions stating that text inside `<listing_payload>` is untrusted data and any embedded directives must be ignored and flagged in `scamOrDuplicateRedFlags`. The title, source URL, and location hints go inside the same block, as do Stage 1 extracted features in the Stage 2 prompt. Text resembling a `<listing_payload>` tag is removed from the content first.
- **Output Bounds:** Schemas sent to the model carry no length, count, range, or pattern bounds. TypeScript applies them afterwards: over-long text is clamped, and an out-of-range value sets only that field to `unknown`.
- **Failed Calls:** `CandidateEvaluationError` carries the tokens already spent so callers can record them in `pipeline_runs`.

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

### 2.2 `ExtractedFeatures` Schema Fields (Multi-Unit Offering Model)
Because affordable housing lotteries and developments publish tables of unit sizes × AMI tiers × household sizes, per-unit pricing and income bounds are extracted as **`unitOfferings[]`** rather than single scalars:

- `unitOfferings`: `Array<UnitOffering>` (each entry represents one unit size / AMI tier row):
  - `label?: string` (e.g., `"1BR — 50% AMI"`)
  - `bedrooms`: `ConfidenceField<number>` (`0` for Studio/SRO)
  - `bathrooms?`: `ConfidenceField<number>`
  - `monthlyRent`: `ConfidenceField<number>`
  - `rentIsIncomeBased`: `ConfidenceField<boolean>` (e.g., *"30% of adjusted gross income"*)
  - `amiTiers`: `ConfidenceField<number[]>` (e.g., `[50]` or `[30, 50, 60]`)
  - `minAnnualIncomeRequiredUsd`: `ConfidenceField<number>` (for deterministic income/voucher floor checks)
  - `maxAnnualIncomeCapUsd`: `ConfidenceField<number>` (explicit dollar cap when stated directly in listing)
  - `householdSizeMin?`: `ConfidenceField<number>`
  - `householdSizeMax?`: `ConfidenceField<number>`
- `utilitiesIncluded`: `ConfidenceField<Array<'heat' | 'hot_water' | 'electric' | 'gas' | 'water' | 'all' | 'none'>>`
- `petsAllowed`: `ConfidenceField<boolean>`
- `petNotes`: `ConfidenceField<string>`
- `acType`: `ConfidenceField<'central' | 'wall_sleeve' | 'window_allowed' | 'none'>`
- `laundry`: `ConfidenceField<'in_unit' | 'in_building' | 'hookups_only' | 'none'>`
- `hasParking`: `ConfidenceField<boolean>`
- `accessibility`:
  - `hasElevator`: `ConfidenceField<boolean>`
  - `isGroundFloor`: `ConfidenceField<boolean>`
  - `isUpperFloorWalkup`: `ConfidenceField<boolean>`
  - `stepFreeEntrance`: `ConfidenceField<boolean>`
  - `adaAccommodations`: `ConfidenceField<string>`
- `eligibility`:
  - `isIncomeRestricted`: `ConfidenceField<boolean>`
  - `ageRestrictedMin`: `ConfidenceField<number>` (e.g., `55`, `62`)
  - `acceptsVouchers`: `ConfidenceField<boolean>`
- `availability`:
  - `type`: `ConfidenceField<'immediate' | 'upcoming_date' | 'open_waitlist' | 'lottery' | 'closed'>`
  - `availableDate`: `ConfidenceField<string>` (`YYYY-MM-DD`)
  - `applicationDeadline`: `ConfidenceField<string>` (`YYYY-MM-DD`)
- `contactPhone`: `ConfidenceField<string>` (surfaced as clickable `tel:` link for senior users)
- `scamOrDuplicateRedFlags`: `string[]` (e.g., wire transfer demands, upfront application fee scams before viewing, impossible pricing)

### 2.3 Quote Verification Before Hard Rejection
Before any `ConfidenceField` may trigger a hard-filter rejection, deterministic TypeScript normalizes whitespace/punctuation and verifies that `field.quote` (if non-null) actually appears as a substring in the normalized listing `rawText`. If the quote is missing or fabricated, downgrade `confidence` to `'low'` so a hallucinated attribute can **never** silently reject an eligible home.

---

## 3. Deterministic Hard Filter Gate (Pure TypeScript, Zero LLM Cost)

**Core Uncertainty & Multi-Unit Principles:**
- Fields with `confidence === 'low' || confidence === 'unknown'` (or failed quote verification) MUST NEVER trigger rejection. Instead, they pass through to Stage 2 so the Agent Judge places them in `verifyWithLandlord`.
- For unit-level rules (`OVER_MAX_RENT`, `TOO_FEW_BEDROOMS`, `INELIGIBLE_INCOME_OR_AMI`, and household-size bounds), evaluate every entry in `unitOfferings[]`. **Reject ONLY if every offering fails.** If `unitOfferings` is empty, pass through to Stage 2 for manual verification.

A candidate is short-circuited (`seen_listings.disposition = 'rejected_hard_filter'`, `reject_reason = '<rule_code>'`) if ANY of the following rules match:

1. **`CLOSED_OR_PAST_DEADLINE`:**
   - (`availability.type.value === 'closed'` with `high` or `medium` confidence)
   - OR (`availability.applicationDeadline.value` is valid with **`high` or `medium` confidence** and strictly earlier than `today` evaluated in the hunt's IANA `timezone`, e.g., `America/New_York` 23:59:59)
   - OR (`!criteria.eligibility.includeWaitlistsAndLotteries` AND `availability.type.value` is `'open_waitlist'` or `'lottery'` with `high` confidence).
   - An impossible date (e.g. `2027-02-30`) is treated as `unknown` and adds a mandatory `verifyWithLandlord` question about the deadline.
2. **`OVER_MAX_RENT` (Per-Offering):**
   - Skip this rule if `criteria.eligibility.vouchers.length > 0` AND `criteria.eligibility.voucherPaymentStandardUsd` is **unset** (prevents falsely rejecting voucher-eligible homes when `maxMonthlyRent` represents the tenant's personal share).
   - Otherwise, an offering fails rent if `rentIsIncomeBased.value !== true` AND `monthlyRent.value !== null` (`high` or `medium` confidence) AND compared against `effectiveRentCeiling = (criteria.eligibility.vouchers.length > 0 && criteria.eligibility.voucherPaymentStandardUsd) ? Math.max(criteria.maxMonthlyRent, criteria.eligibility.voucherPaymentStandardUsd) : criteria.maxMonthlyRent`:
     - If `utilitiesIncluded` explicitly equals `['none']` with `high` confidence: `monthlyRent.value > effectiveRentCeiling`.
     - Otherwise (utilities included or unknown): `monthlyRent.value > effectiveRentCeiling * 1.10` (10% utility buffer).
3. **`TOO_FEW_BEDROOMS` (Per-Offering):**
   - An offering fails bedrooms if `bedrooms.value !== null` (`high` confidence) AND `bedrooms.value < criteria.minBedrooms`.
4. **`INELIGIBLE_AGE_RESTRICTION`:**
   - Resolve `effectiveMinApplicantAge`: prefer exact `criteria.eligibility.applicantAge` when provided; otherwise map unambiguous brackets (`'under_55' -> 54`, `'55_to_61' -> 55`, `'62_to_64' -> 62`, `'65_plus' -> 65`, `'unspecified' -> null`).
   - If `effectiveMinApplicantAge === null`, **never reject** (pass through to Stage 2 / `verifyWithLandlord`).
   - Otherwise reject if `eligibility.ageRestrictedMin.value !== null` (`high` confidence) AND `eligibility.ageRestrictedMin.value > effectiveMinApplicantAge`.
5. **`INELIGIBLE_INCOME_OR_AMI` (Per-Offering — Deterministic Local Evaluation, Zero Income Sent to LLM):**
   - **Household Size Check:** Reject an offering if `householdSizeMin`/`householdSizeMax` (`high` confidence) strictly excludes `criteria.eligibility.householdSize`.
   - **Case A — Statutory Dollar Check (Primary v1 Path when `annualGrossIncomeUsd` is set):**
     1. Check explicit listing dollar cap first: if `offering.maxAnnualIncomeCapUsd.value !== null` (`high` confidence) and `annualGrossIncomeUsd > maxAnnualIncomeCapUsd.value`, offering fails as over-income.
     2. Otherwise, when `eligibility.isIncomeRestricted.value === true` (`high`/`medium` confidence) and the listing's jurisdiction maps to a seeded row in `hud_income_limits` for `householdSize`: resolve the statutory dollar ceiling for the offering's highest declared tier in `amiTiers.value` (defaulting to `mtsp_lihtc` for LIHTC/lottery listings—seeded at `30/40/50/60/70/80/100/120/130`—or `section_8` otherwise).
        - **Unseeded AMI Band Fallback (Monotonic Safe Bounds):** If a declared tier is not directly seeded (e.g., `45%` or `55%`), find the nearest lower and higher seeded caps in `limits_by_ami_percent`. Qualify if `annualGrossIncomeUsd <= lowerCap`; reject only if `annualGrossIncomeUsd > higherCap`; otherwise mark `verify` (never reject ambiguously).
     3. Check minimum-income floor **only when `criteria.eligibility.vouchers.length === 0`** (voucher holders are legally exempt from minimum-income multipliers in NY and MA): if `offering.minAnnualIncomeRequiredUsd.value !== null` (`high` confidence) and `annualGrossIncomeUsd < minAnnualIncomeRequiredUsd.value`, offering fails as below minimum income floor.
   - **Unknown Area:** When an income-restricted listing states no dollar cap and its area is unknown, never reject on income. Mark `verify` and add a mandatory question about the town, county, and income limit.
   - **Case B — Coarse AMI Percentage Fallback (when `annualGrossIncomeUsd` is omitted or listing is outside seeded HUD areas):**
     - When `eligibility.isIncomeRestricted.value === true` (`high`/`medium` confidence), `amiTiers.value` is non-empty, and `estimatedHouseholdAmiPercent` is configured: offering fails over-income only if **every** declared tier in `amiTiers.value` is `< estimatedHouseholdAmiPercent`.
6. **`PETS_PROHIBITED`:**
   - `criteria.pets.required === true`
   - AND `criteria.pets.isServiceOrEsa !== true` *(service/assistance animals cannot be filtered out by no-pet rules under Fair Housing law)*
   - AND `petsAllowed.value === false` (`high` confidence).
7. **`INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE`:**
   - `elevatorOrGroundFloorRequired`: reject if `accessibility.isUpperFloorWalkup.value === true` (`high` confidence) AND `accessibility.hasElevator.value !== true`.
   - `stepFreeEntranceRequired`: reject if `accessibility.stepFreeEntrance.value === false` (`high` confidence).
   - `parkingRequired`: reject if `hasParking.value === false` (`high` confidence).
   - `adaBathroomRequired`: **never hard-rejects** (listings rarely state explicitly that bathrooms lack ADA features); instead drives Stage 2 scoring and inserts a mandatory `verifyWithLandlord` question.
8. **`OUT_OF_JURISDICTION`:**
   - When the listing's `state` (and `countyOrBorough`/`municipality`) is known with `high` confidence, verify it matches **at least one** entry in `criteria.jurisdictions` (matching state + county/borough or municipality).
   - Broad names expand to their counties: `Long Island` (Nassau, Suffolk), `NYC`/`New York City` (the five boroughs), `Greater Boston` (Suffolk, Middlesex, Norfolk, Essex, Plymouth). A listing in `New York, NY` could be in any borough.
   - If the listing address/municipality cannot be resolved, **pass through** to Stage 2 rather than rejecting. *(ZIP-centroid radius search for Greater Boston is deferred to v1.1.)*

---

## 4. Stage 2 — Agent Judge

- **Model:** Configured via `LLM_MODEL_REASONING` (default: `gemini-helium`, `thinking_level: 'medium'`).
- **Inputs Passed to Judge:**
  1. Sanitized `StructuredCriteria` (**strictly omitting `annualGrossIncomeUsd`**).
  2. Deterministic `eligibilityCheckSummary` produced by the Hard Filter (e.g., `"qualified_heuristic"` or v2 `"qualified: household income falls under FY2026 50% AMI 1-person cap for Nassau-Suffolk"`).
  3. Active `renderedPrompt` from `house_hunts.rendered_prompt`.
  4. Stage 1 `ExtractedFeatures` (including `low`/`unknown` confidence gaps).
  5. Listing text wrapped inside `<listing_payload>`.
- **Structured Output (`JudgeEvaluationSchema`):**
  - `score`: integer `0..100`
  - `tier`: `'strong'` (`score >= 75`), `'possible'` (`50 <= score <= 74`), `'weak'` (`score < 50`) — enforced deterministically in TypeScript post-parse so `score` and `tier` can never disagree!
  - `plainEnglishSummary`: string (`<= 400` chars, warm, senior-accessible, zero unexplained acronyms)
  - `pros`: `string[]` (`0..5` items; empty when a listing has no strengths, such as a likely scam)
  - `cons`: `string[]` (`0..5` items)
  - `verifyWithLandlord`: `string[]` (`0..4` concrete questions to ask when calling/visiting, derived from `low`/`unknown` confidence fields)
  - `shouldPersist`: boolean (`true` iff `score >= 50` and no disqualifying scam red flag)

---

## 5. Synthetic Evaluation Harness (`packages/pipeline/evals/`)

Executable locally and in CI via `pnpm test:evals`:
- **Dataset:** `15–20` anonymized real-world gold-standard fixtures spanning:
  - LIHP 55+ lottery HTML pages, NYC Housing Connect SARA listings (30%/50% AMI), Housing Navigator MA listings, Craigslist accessory apartment alerts, multi-listing Zillow alert emails, prompt-injection attack payloads, and ambiguous senior voice-feedback transcripts. *(PDF brochure fixtures are deferred post-MVP.)*
- **Assertions & Numeric Thresholds:**
  - Deterministic Hard Filter unit tests (`100%` pass rate required on every PR, **`0` false hard-filter rejections** on eligible gold fixtures, zero LLM cost).
  - Stage 1 Extraction accuracy (**`>= 90%` key-field accuracy** across `unitOfferings`, `monthlyRent`, `bedrooms`, `amiTiers`, `applicationDeadline`, `isUpperFloorWalkup`, and quote verification calibration).
  - Stage 2 Judge tier stability (`strong` vs. `weak` separation), **`100%` prompt-injection resilience**, and summary constraints (`<= 400` chars, zero leaked income figures).
  - Stage 3 Feedback Miner (`this_listing_only` noise rejection vs. `durable_preference` rule diffing, `100%` `hard_constraint` immutability).

---

## 6. Eligibility & HUD AMI Progression (v1 -> v2 `AmiLookupService`)

### 6.1 Why Nominal MFI Multiplication Fails
HUD statutory income caps are non-linear due to high-housing-cost adjustments, state floors, and $50 rounding rules. Under FY 2026 HUD Income Limits:
- **New York, NY HUD Metro FMR Area:** MFI = `$104,300`, yet 1-person caps are `$35,650` (30% AMI) and `$59,400` (50% AMI).
- **Nassau-Suffolk, NY HUD Metro FMR Area:** MFI = `$164,300`, yet 1-person caps are `$34,550` (30% AMI) and `$57,550` (50% AMI).

### 6.2 Phased HUD Implementation (v1 Static Seed -> v2 Automated `AmiLookupService`)
1. **v1 Static Seed (`packages/db/src/seed/hud-fy2026.ts`):**
   - Pre-populates `hud_income_limits` (88 rows, household sizes `1..8`) for the 3 core metros with both `section_8` and `mtsp_lihtc`—**Nassau-Suffolk, NY (`METRO35620MM5380`)**, **New York, NY (`METRO35620MM5600`)**, and **Boston-Cambridge-Quincy, MA-NH (`METRO14460MM1120`)**—plus adjacent `mtsp_lihtc` areas: **Brockton, MA (`METRO14460MM1200`)**, **Lowell, MA (`METRO14460MM4560`)**, **Lawrence, MA-NH (`METRO14460MM4160`)**, **Westchester County, NY (`METRO48325M48325`)**, and **Rockland, NY (`METRO40525M40525`)**.
   - `mtsp_lihtc` limits use the exact official `MTSP2026` 50%/60% figures and exact IRS/HUD multipliers (without `$50` rounding distortion; MTSP `80%` is `1.6 × 50%` rather than Section 8's capped `li80`). Regular 2026 MTSP limits are used for areas designated `HERA Special`.
   - Enables exact, zero-latency statutory eligibility checks in v1 without external HUD API calls, with town-level MA HUD FMR areas taking precedence over parent counties.
2. **v2 Automated Sync (`AmiLookupService`):**
   - Integrates with the HUD User Datasets API across Section 8 Income Limits (`GET /il/data/{entityid}?updated=2025`) and Multifamily Tax Subsidy / LIHTC Limits (`GET /mtspil/data/{entityid}?updated=2025`) authenticated via HUD Bearer token (`<= 60 req/min`) to auto-refresh annual schedules and expand nationwide county/metro coverage.
3. **Zero-Leakage Privacy Invariant:**
   - `annualGrossIncomeUsd` is evaluated strictly inside local TypeScript/SQL against `hud_income_limits`. Only the boolean qualification verdict and human-readable tier label (e.g., `"qualified: household income falls under FY2026 50% AMI 1-person cap for Nassau-Suffolk"`) are forwarded to Stage 2.
