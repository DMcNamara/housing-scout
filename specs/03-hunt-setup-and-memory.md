# 03 — Hunt Setup Wizard, Preference Memory & Stage 3 Auto-Updating Loop

> **Related ADRs:** [ADR-0008](../docs/adr/0008-auto-updating-versioned-memory-with-rollback.md), [ADR-0009](../docs/adr/0009-ami-heuristic-to-hud-lookup-privacy-boundary.md)

## 1. Three-Step Hunt Setup Wizard

### Step 1 — Structured Boundary Criteria (`StructuredCriteria`)
Captures deterministic, strongly typed search boundaries stored in `house_hunts.structured_criteria`:

```typescript
export interface StructuredCriteria {
  jurisdictions: Array<{
    state: 'NY' | 'MA';
    countyOrBorough?: string;   // e.g. 'Nassau', 'Suffolk', 'Queens', 'Brooklyn', 'Middlesex'
    municipalities?: string[];  // Optional specific towns/cities
  }>;
  maxMonthlyRent: number;       // Gross monthly USD ceiling
  minBedrooms: number;          // 0 = Studio acceptable, 1 = 1BR+, etc.
  pets: {
    required: boolean;
    species?: Array<'dog' | 'cat' | 'other'>;
    maxWeightLbs?: number;
    isServiceOrEsa?: boolean;   // Note: Fair Housing exempts service/ESA animals from pet bans
  };
  accessibility: {
    stepFreeEntranceRequired: boolean;
    elevatorOrGroundFloorRequired: boolean;
    adaBathroomRequired: boolean;
  };
  amenities: {
    laundry: 'in_unit' | 'in_building' | 'any';
    parkingRequired: boolean;
    centralAcPreferred: boolean;
    nearTransitPreferred: boolean;
  };
  eligibility: {
    householdSize: number;      // 1..8
    ageTier: 'unspecified' | 'under_55' | '55_to_61' | '62_to_64' | '65_plus';
    applicantAge?: number;      // Optional exact age (e.g. 70) for non-standard senior thresholds
    annualGrossIncomeUsd?: number; // STRICT PRIVACY: checked locally against `hud_income_limits`; never sent to LLMs!
    estimatedHouseholdAmiPercent?: number; // Fallback only when `annualGrossIncomeUsd` is omitted or outside seeded HUD areas
    voucherPaymentStandardUsd?: number;    // Optional monthly voucher cap when holding Section 8 / CityFHEPS / MRVP
    vouchers: Array<'section_8' | 'mrvp' | 'cityfheps' | 'other'>;
    includeWaitlistsAndLotteries: boolean;
  };
}
```
> **Single Source of Truth for Timezone & Schedule:** `timezone` (validated IANA, default `'America/New_York'`) and `digestTimeLocal` (`'HH:mm'`, default `'08:00'`) are stored **exclusively** on top-level `house_hunts` columns—never duplicated inside `structured_criteria` JSONB.

> **Criteria Changes:** Updating `StructuredCriteria` takes effect on subsequent pipeline runs and newly seen/changed listings; re-evaluating previously rejected `seen_listings` automatically on criteria edits is deferred post-v1.

### Step 2 — Qualitative Free-Form Goals
Open-ended natural language intake (supporting typing or browser voice input) capturing lifestyle and comfort nuances, e.g.:
- *"Quiet residential street, preferably tree-lined and away from major highways."*
- *"Heat and hot water included in rent is very important on a fixed income."*
- *"Close to LIRR station, grocery store, or pharmacy; good natural light."*

### Step 3 — Memory v1 Synthesis & User Preview
- During `POST /api/hunts` (or preview), the backend invokes the reasoning Gemini model (`LLM_MODEL_REASONING`, stripping `annualGrossIncomeUsd` first!) to compile Steps 1 and 2 into `HouseHuntMemoryDoc` (Version 1).
- Generates a deterministic Markdown representation (`renderedPrompt`) displayed to the user in plain English for confirmation or direct rule editing before activating nightly runs.

---

## 2. `HouseHuntMemoryDoc` Contract

```typescript
export type MemoryRuleCategory =
  | 'hard_constraint'
  | 'strong_preference'
  | 'soft_signal'
  | 'dislike';

export interface MemoryRule {
  ruleId: string;               // Stable slug/short ID, e.g. "pref-heat-included"
  category: MemoryRuleCategory;
  statement: string;            // Concise, unambiguous instruction (<= 200 chars)
  rationale?: string;           // Why this matters to the renter
  sourceFeedbackId?: string;    // Attribution link if learned via Stage 3
  updatedAt: string;            // ISO-8601 timestamp
}

export interface HouseHuntMemoryDoc {
  narrativeSummary: string;     // 2-4 sentence plain-English persona & goal overview
  rules: MemoryRule[];          // Strict invariant: rules.length <= 40
}
```

### Deterministic `renderedPrompt` Compilation
`renderedPrompt` MUST be rendered deterministically in TypeScript from `HouseHuntMemoryDoc` (not freehand by an LLM) so diffs and Stage 2 prompts remain predictable:
1. `## Renter Summary` (`narrativeSummary`)
2. `## Hard Constraints` (`hard_constraint`)
3. `## Strong Preferences` (`strong_preference`)
4. `## Positive Soft Signals` (`soft_signal`)
5. `## Dislikes & Penalties` (`dislike`)

---

## 3. Stage 3 — Feedback Miner & Auto-Updating Memory (v1.5)

> In v1, user ratings and comments are persisted in `listing_feedback`, and the hunt `owner` edits `house_hunts.preferences_doc` directly via `PATCH /api/hunts/:huntId/preferences` (which deterministically re-renders `house_hunts.rendered_prompt`). The Stage 3 specification below describes the v1.5 design:

### 3.1 Trigger Conditions
Invoked whenever an `owner` or `editor` submits feedback via:
- Web triage card (`POST /api/hunts/:huntId/listings/:listingId/feedback`)
- Zero-login email confirmation (`POST /api/email-actions/vote`)
- Inbound email reply (`source = 'email_reply'`)

> [!IMPORTANT]
> **Bad-Data Short-Circuit Guardrail:** If `reportFlag` is `'listing_gone'`, `'bad_data'`, or `'scam_suspected'` and `commentText` is empty (or solely describes broken listing availability), update `listings.application_status = 'unavailable'` (if confirmed) and **skip** Stage 3 preference mutation so broken listings do not pollute durable housing preferences.

### 3.2 `MinedFeedbackResult` Output Schema
Evaluated via `generateText({ output: Output.object({ schema: MinedFeedbackResultSchema }) })`:

```typescript
export interface MemoryDiffOp {
  op: 'add' | 'update' | 'remove';
  ruleId: string;
  category?: MemoryRuleCategory;
  statement?: string;
  reasoning: string;
}

export interface MinedFeedbackResult {
  relevanceScore: number;       // 0.0 .. 1.0
  isFilterable: boolean;        // Whether signal generalizes across future listings
  scope: 'this_listing_only' | 'durable_preference' | 'mixed' | 'noise';
  extractedInsights: string[];
  memoryDiffOps: MemoryDiffOp[];
  changeSummary: string;
}
```

#### Prompt Scoring Rubric (`relevanceScore`)
The Stage 3 prompt MUST anchor `relevanceScore` with the following explicit bands and representative examples:

| Score Band | Meaning & Representative Examples |
| :--- | :--- |
| `0.00–0.39` | Noise or reaction specific to this listing only (e.g., *"Photos look dark"*, *"Already rented"*, bare vote with no comment). |
| `0.40–0.69` | Weak or ambiguous hint that does not clearly generalize (e.g., *"Seems a little far"* without naming an area, commute limit, or transit need). |
| `0.70–0.84` | Clear, generalizable soft preference or dislike (e.g., *"Would prefer a quieter street or in-building laundry"*). |
| `0.85–1.00` | Explicit, strongly stated durable requirement or dealbreaker (e.g., *"I cannot walk up stairs anymore, I really need an elevator or first floor"*). |

### 3.3 Auto-Update Safety Guardrails & 40-Rule Compaction Policy
1. **Threshold Gate:** `memoryDiffOps` are applied automatically **if and only if**:
   - `relevanceScore >= 0.7`
   - `isFilterable === true`
   - `scope` is `'durable_preference'` or `'mixed'`
   - `memoryDiffOps.length > 0` and every referenced `ruleId` for `'update' | 'remove'` exists in the current active `HouseHuntMemoryDoc`.
2. **Strict `hard_constraint` Lock (`Owner`-Only Invariant):** Stage 3 auto-mining MUST NEVER add, modify, remove, or promote any rule to `hard_constraint` (regardless of whether the feedback author is an `editor` or `owner`).
   - If the LLM proposes `op: 'add'` OR `op: 'update'` with `category: 'hard_constraint'`, deterministic post-processing clamps `category` to `'strong_preference'` and stores a suggested promotion prompt in `mined_signals.extractedInsights` (surfaced to the `owner` as an optional *"Promote to Must-Have?"* banner on `/hunts/:huntId/memory`).
   - If the LLM proposes `op: 'update'` or `op: 'remove'` targeting an existing `hard_constraint` `ruleId`, deterministic post-processing drops that diff op and records an advisory insight in `mined_signals.extractedInsights`.
   - Post-apply invariant assertion: verify that the set of `hard_constraint` rules (IDs and statements) before and after Stage 3 application is **byte-identical**.
3. **Strict 40-Rule Ceiling:**
   - Active `rules.length` MUST NEVER exceed `40`.
   - When active rules reach `>= 36`, the Stage 3 prompt explicitly instructs the miner to **consolidate overlapping `soft_signal` or `dislike` rules** using `update` + `remove` ops before adding net-new rules.
   - If applying `memoryDiffOps` would still exceed `40` rules, deterministic post-processing evicts the oldest `soft_signal` rule (never evicting `hard_constraint` or `strong_preference`), recording the eviction in `diff_ops`.
4. **Atomic Version Transaction (Parent-Row Lock):**
   - Lock the **parent `house_hunts` row** (`SELECT id, active_memory_version_id FROM house_hunts WHERE id = $1 FOR UPDATE`)—never `WHERE status = 'active' FOR UPDATE`, because under PostgreSQL `READ COMMITTED` a second concurrent transaction waiting on the old active row would re-read zero rows once the first transaction marks it `'superseded'`.
   - Fetch the current `active` memory version by `active_memory_version_id`, re-validate `memoryDiffOps` against that current version (dropping stale ops targeting removed `ruleId`s), and re-check the 40-rule cap.
   - Mark prior version `status = 'superseded'`.
   - Insert version `version_num = prior.version_num + 1` with `status = 'active'`, `source_feedback_id`, `diff_ops`, and re-rendered `rendered_prompt`.
   - Update `house_hunts.active_memory_version_id` to the new version's UUID.
5. **1-Click Linear Rollback (`POST /api/hunts/:huntId/memory/:versionId/rollback`):**
   - Never rewrites or deletes history.
   - Marks current `active` version as `'reverted'` (or `'superseded'`), clones the target historical `memory_doc` and `rendered_prompt` forward as version `N + 1` (`status = 'active'`, `change_summary = 'Rolled back to version K'`), and updates `house_hunts.active_memory_version_id`.

---

## 4. Acceptance Criteria

- **Given** a comment *"This specific apartment's photos look dark, pass"* (`scope = 'this_listing_only'`, `isFilterable = false`, `relevanceScore = 0.35`), **when** Stage 3 runs, **then** `mined_signals` is saved on `listing_feedback` and **no** new `house_hunt_memory_versions` record is created.
- **Given** a voice note *"I cannot walk up stairs anymore, I really need an elevator or first floor apartment"* (`scope = 'durable_preference'`, `isFilterable = true`, `relevanceScore = 0.95`), **when** Stage 3 runs, **then** version `N + 1` is atomically committed as `active`, version `N` becomes `superseded`, and `house_hunts.active_memory_version_id` points to `N + 1`.
- **Given** an Owner clicks **Rollback to v2** while on `v5`, **when** the rollback completes, **then** `v6` is created with `v2`'s exact rules and `v3..v5` remain preserved in the linear audit changelog.
