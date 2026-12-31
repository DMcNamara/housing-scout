# 01 — Data Model & Database Schema Specification (PostgreSQL 18 + Drizzle ORM `0.45.x`)

> **Related ADRs:** [ADR-0001](../docs/adr/0001-postgresql-18-native-uuidv7.md), [ADR-0002](../docs/adr/0002-text-check-constraints-over-pgenum.md), [ADR-0003](../docs/adr/0003-split-invitations-table-capability-tokens.md), [ADR-0005](../docs/adr/0005-seen-listings-content-hash-deduplication.md)

> **v1 Schema (14 Tables):** 4 Better Auth identity tables (`users`, `sessions`, `accounts`, `verifications`) + 10 domain tables (`house_hunts`, `house_hunt_members`, `house_hunt_allowed_emails`, `ingestion_sources`, `inbound_emails`, `seen_listings`, `listings`, `listing_feedback`, `pipeline_runs`, `hud_income_limits`). `house_hunt_memory_versions`, `jobs`, `digests`, and `digest_deliveries` are deferred to v1.5/v2.

## 1. Schema Conventions & Helpers

1. **PostgreSQL Engine:** PostgreSQL 18 (`postgres:18-alpine` locally with volume mounted at `/var/lib/postgresql`; Neon Serverless PostgreSQL 18 in cloud environments).
2. **Primary Keys:**
   - **Domain Tables:** Native PostgreSQL 18 `uuidv7()` via a shared Drizzle helper:
     ```typescript
     export const uuidv7Pk = () =>
       uuid('id').primaryKey().default(sql`uuidv7()`);
     ```
   - **Better Auth Identity Tables:** `text('id').primaryKey()` per upstream Better Auth schema conventions.
3. **Categorical Columns (`text` + `CHECK` over `pgEnum`):**
   - Never use PostgreSQL native `CREATE TYPE ... AS ENUM` (`pgEnum`).
   - Declare shared runtime `as const` tuples in `packages/shared`, bind Drizzle columns via `text('col', { enum: TUPLE })`, and attach table-level `CHECK` constraints via a shared `enumCheck(column, TUPLE)` helper.
4. **Timestamps:** All timestamps MUST use `timestamp('...', { withTimezone: true })` (`timestamptz`) defaulting to `now()` on `created_at`.
5. **Foreign-Key Delete Policy (Diamond-Cascade Safe):**
   - `CASCADE`: Pure ownership edges where the child has no standalone meaning (`sessions`/`accounts`/`house_hunt_members` on `users`; every hunt-scoped child table on `house_hunts`; `listing_feedback` on `listings`).
   - `RESTRICT`: Root ownership boundaries with no shared parent cascade (`house_hunts.owner_id -> users.id`).
   - `NO ACTION`: Intra-hunt protective edges (`seen_listings.source_id`, `listings.seen_listing_id`, `listings.memory_version_used_id`). PostgreSQL evaluates `NO ACTION` at statement end, so direct deletion of a referenced sibling row is blocked while full `DELETE FROM house_hunts` diamond cascades still succeed (unlike `RESTRICT`, which checks per-row mid-cascade and aborts).
   - `SET NULL`: Nullable attribution, audit, and circular-pointer columns (`active_memory_version_id`, `source_feedback_id`, `invited_by_user_id`, `accepted_by_user_id`, `created_by_user_id`, `listing_feedback.user_id`).
6. **Migration Naming Convention:** Always generate Drizzle migrations with `--name <descriptive_slug>` (e.g., `0000_initial_schema.sql`) rather than Drizzle Kit's random default slugs.

---

## 2. Shared Categorical Tuples (`packages/shared`)

```typescript
export const HUNT_ROLES = ['owner', 'editor', 'viewer'] as const;
export const INVITE_ROLES = ['editor', 'viewer'] as const;
export const ADAPTER_TYPES = [
  'inbound_email',
  'lihp',
  'nys_housing',
  'nyc_housing_connect',
  'housing_navigator_ma',
  'manual',
] as const;
export const SEEN_DISPOSITIONS = [
  'matched',
  'rejected_hard_filter',
  'rejected_judge',
  'expired',
] as const;
export const JUDGE_TIERS = ['strong', 'possible', 'weak'] as const;
export const APPLICATION_STATUSES = [
  'new',
  'interested',
  'reviewing',
  'applied',
  'waitlisted',
  'passed',
  'unavailable',
] as const;
export const FEEDBACK_RATINGS = ['interested', 'maybe', 'not_a_fit'] as const;
export const FEEDBACK_REPORT_FLAGS = ['listing_gone', 'bad_data', 'scam_suspected'] as const;
export const FEEDBACK_SOURCES = ['web', 'email_link'] as const;
export const PIPELINE_TRIGGERS = ['scheduled', 'manual'] as const;
export const AGE_TIERS = ['unspecified', 'under_55', '55_to_61', '62_to_64', '65_plus'] as const;
export const VOUCHER_TYPES = ['section_8', 'mrvp', 'cityfheps', 'other'] as const;
```

---

## 3. Identity Subsystem Tables (Better Auth Managed)

> [!IMPORTANT]
> **Spec Review Correction (Better Auth Drizzle Schema):** Always pair **Drizzle ORM `0.45.x` stable** (avoiding `1.0.0-rc` churn for v1) with `@better-auth/drizzle-adapter`. Better Auth's Drizzle adapter defaults to singular table names unless configured with `usePlural: true`, and requires `created_at`/`updated_at` on `sessions` and `accounts`, plus OAuth-specific token expiry columns (`access_token_expires_at`, `refresh_token_expires_at`, `id_token`, `scope`) on `accounts`. Always configure `drizzleAdapter(db, { provider: 'pg', usePlural: true })` and verify via `pnpm dlx auth generate` (the legacy `@better-auth/cli` package was deprecated in Better Auth 1.5).

### 3.1 `users`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `text` | `NOT NULL` | `PRIMARY KEY` |
| `name` | `text` | `NOT NULL` | Display name |
| `email` | `text` | `NOT NULL` | `UNIQUE` (lowercased/normalized) |
| `email_verified` | `boolean` | `NOT NULL` | `DEFAULT false` |
| `image` | `text` | `NULL` | OAuth avatar URL |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

### 3.2 `sessions`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `text` | `NOT NULL` | `PRIMARY KEY` |
| `user_id` | `text` | `NOT NULL` | `REFERENCES users(id) ON DELETE CASCADE`, indexed |
| `token` | `text` | `NOT NULL` | `UNIQUE` |
| `expires_at` | `timestamptz` | `NOT NULL` | Session expiration |
| `ip_address` | `text` | `NULL` | Client IP |
| `user_agent` | `text` | `NULL` | Client User-Agent |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` (required by Better Auth) |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` (required by Better Auth) |

### 3.3 `accounts`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `text` | `NOT NULL` | `PRIMARY KEY` |
| `user_id` | `text` | `NOT NULL` | `REFERENCES users(id) ON DELETE CASCADE`, indexed |
| `account_id` | `text` | `NOT NULL` | Provider user ID |
| `provider_id` | `text` | `NOT NULL` | e.g., `'google'` |
| `access_token` | `text` | `NULL` | OAuth access token |
| `refresh_token` | `text` | `NULL` | OAuth refresh token |
| `id_token` | `text` | `NULL` | OIDC ID token (required by Better Auth Google OAuth) |
| `access_token_expires_at` | `timestamptz` | `NULL` | Replaces generic `expires_at` per Better Auth spec |
| `refresh_token_expires_at` | `timestamptz` | `NULL` | Refresh token expiry |
| `scope` | `text` | `NULL` | Granted OAuth scopes |
| `password` | `text` | `NULL` | Unused for Google OAuth |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

### 3.4 `verifications`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `text` | `NOT NULL` | `PRIMARY KEY` |
| `identifier` | `text` | `NOT NULL` | OAuth state / verification target, indexed |
| `value` | `text` | `NOT NULL` | Hashed/verification token |
| `expires_at` | `timestamptz` | `NOT NULL` | Verification token expiration |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

---

## 4. Domain Subsystem Tables

### 4.1 `house_hunts`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `owner_id` | `text` | `NOT NULL` | `REFERENCES users(id) ON DELETE RESTRICT` |
| `name` | `text` | `NOT NULL` | e.g., `"Mom's Long Island Search"` |
| `structured_criteria` | `jsonb` | `NOT NULL` | Validated by `StructuredCriteriaSchema` (includes `annualGrossIncomeUsd` isolated from LLMs) |
| `preferences_doc` | `jsonb` | `NOT NULL` | Validated `HouseHuntMemoryDoc` (max 40 rules; manually edited by `owner` in v1) |
| `rendered_prompt` | `text` | `NOT NULL` | Deterministic Markdown compiled from `preferences_doc` |
| `timezone` | `text` | `NOT NULL` | `DEFAULT 'America/New_York'` (validated IANA timezone used across all deadline, rate-limit, and digest calculations) |
| `digest_time_local` | `text` | `NOT NULL` | `DEFAULT '08:00'` (`CHECK (digest_time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')`, DST-safe local delivery time) |
| `last_digest_sent_local_date` | `date` | `NULL` | Calendar date (in `timezone`) of last delivered daily digest; prevents duplicate sends across DST shifts or retries |
| `inbound_alias` | `text` | `NOT NULL` | `UNIQUE`, `CHECK (inbound_alias ~ '^hunt-[a-z0-9]{10}$')` (DB default `'hunt-' \|\| substr(md5(gen_random_uuid()::text), 1, 10)`); used as local-part of per-hunt forwarding address |
| `is_active` | `boolean` | `NOT NULL` | `DEFAULT true` |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

### 4.2 `house_hunt_members`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `user_id` | `text` | `NOT NULL` | `REFERENCES users(id) ON DELETE CASCADE` |
| `role` | `text` | `NOT NULL` | `CHECK (role IN ('owner', 'editor', 'viewer'))` |
| `digest_subscribed` | `boolean` | `NOT NULL` | `DEFAULT true` |
| `joined_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

- **Constraints:** `UNIQUE (hunt_id, user_id)`

### 4.3 `house_hunt_allowed_emails` (Owner-Managed Google OAuth Allowlist)
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `email` | `text` | `NOT NULL` | Lowercased Google account email authorized to join this hunt |
| `role` | `text` | `NOT NULL` | `CHECK (role IN ('editor', 'viewer'))` |
| `digest_subscribed` | `boolean` | `NOT NULL` | `DEFAULT true` (seeded onto membership on first Google sign-in) |
| `invited_by_user_id` | `text` | `NULL` | `REFERENCES users(id) ON DELETE SET NULL` |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

- **Constraints:** `UNIQUE (hunt_id, email)`

### 4.4 `ingestion_sources`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `adapter_type` | `text` | `NOT NULL` | `CHECK` against `ADAPTER_TYPES` |
| `label` | `text` | `NOT NULL` | Human-friendly source name |
| `config` | `jsonb` | `NOT NULL` | Adapter-specific filter/region config (`DEFAULT '{}'`) |
| `enabled` | `boolean` | `NOT NULL` | `DEFAULT true` |
| `last_run_at` | `timestamptz` | `NULL` | Last adapter execution timestamp |
| `last_status` | `text` | `NULL` | `'ok' | 'partial' | 'error'` |
| `last_error` | `text` | `NULL` | Sanitized error diagnostic |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

### 4.4b `inbound_emails`
Durable queue and audit table for forwarded saved-search alert emails (`POST /api/webhooks/inbound-email`) consumed by `InboundEmailAdapter`:

| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `provider` | `text` | `NOT NULL` | `CHECK (provider IN ('cloudflare', 'resend'))` |
| `provider_message_id` | `text` | `NOT NULL` | Upstream message ID (`UNIQUE (hunt_id, provider_message_id)` for retry dedup) |
| `from_address` | `text` | `NOT NULL` | Sender address |
| `to_address` | `text` | `NOT NULL` | Primary recipient address |
| `subject` | `text` | `NOT NULL` | Email subject |
| `text_body` | `text` | `NULL` | Plain-text body (cleared after 30 days) |
| `html_body` | `text` | `NULL` | HTML body (cleared after 30 days) |
| `status` | `text` | `NOT NULL` | `DEFAULT 'pending'`, `CHECK (status IN ('pending', 'processed', 'forwarding_confirmation', 'failed', 'pruned'))` |
| `confirmation_url` | `text` | `NULL` | Verified Google forwarding confirmation URL (when `status = 'forwarding_confirmation'`) |
| `confirmation_code` | `text` | `NULL` | Extracted Gmail confirmation code |
| `candidates_extracted` | `integer` | `NOT NULL` | `DEFAULT 0` |
| `error_message` | `text` | `NULL` | Sanitized diagnostic when `status = 'failed'` |
| `received_local_date` | `date` | `NOT NULL` | Local date in `house_hunts.timezone` for daily cap accounting |
| `received_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `processed_at` | `timestamptz` | `NULL` | Set when splitting/evaluation finishes or confirmation is relayed |
| `pruned_at` | `timestamptz` | `NULL` | Set when 30-day retention prunes `text_body` and `html_body` |

- **Constraints & Indexes:**
  - `UNIQUE (hunt_id, provider_message_id)`
  - Index on `(hunt_id, status, received_at)`
  - Index on `(hunt_id, received_local_date)`
  - Partial index on `(processed_at) WHERE pruned_at IS NULL`

### 4.5 `seen_listings`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `source_id` | `uuid` | `NOT NULL` | `REFERENCES ingestion_sources(id) ON DELETE NO ACTION` (disable via `enabled = false` instead of hard-deleting sources with history; hunt cascade still succeeds) |
| `external_id` | `text` | `NOT NULL` | Adapter-scoped deterministic listing ID / canonical URL |
| `canonical_address_hash` | `text` | `NULL` | Normalized address SHA-256 hash (indexed with `hunt_id` for cross-source dedup) |
| `content_hash` | `text` | `NOT NULL` | SHA-256 of normalized price + availability + description |
| `disposition` | `text` | `NOT NULL` | `CHECK (disposition IN ('matched', 'rejected_hard_filter', 'rejected_judge', 'expired'))` |
| `reject_reason` | `text` | `NULL` | Machine/human diagnostic code when rejected |
| `title` | `text` | `NULL` | Listing title at the latest evaluation |
| `url` | `text` | `NULL` | Source URL at the latest evaluation |
| `extracted_features` | `jsonb` | `NULL` | Quote-verified Stage 1 `ExtractedFeatures` from the latest evaluation, saved or rejected |
| `judge_score` | `integer` | `NULL` | Latest Stage 2 score, `CHECK (judge_score >= 0 AND judge_score <= 100)`; null when Stage 2 did not run |
| `judge_summary` | `text` | `NULL` | Latest Stage 2 plain-English summary, saved or rejected |
| `first_seen_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `last_seen_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

- **Constraints & Indexes:**
  - `UNIQUE (hunt_id, source_id, external_id)`
  - Index on `(hunt_id, canonical_address_hash)`
- **Snapshot Columns (M8):** Write rules and backfill are in [`11`](./11-hunt-monitoring.md) §2.1.

### 4.8 `listings`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `seen_listing_id` | `uuid` | `NOT NULL` | `REFERENCES seen_listings(id) ON DELETE NO ACTION`, `UNIQUE (hunt_id, seen_listing_id)` (blocks accidental pruning while hunt cascade still succeeds) |
| `source_type` | `text` | `NOT NULL` | `CHECK` against `ADAPTER_TYPES` |
| `url` | `text` | `NULL` | Primary external listing URL |
| `alternate_urls` | `jsonb` | `NOT NULL` | `DEFAULT '[]'` (secondary URLs merged during cross-source deduplication) |
| `title` | `text` | `NOT NULL` | Listing headline |
| `address` | `text` | `NULL` | Street address (if disclosed) |
| `municipality` | `text` | `NULL` | Town / village / borough |
| `state` | `text` | `NULL` | Two-letter state code (`'NY'`, `'MA'`) |
| `postal_code` | `text` | `NULL` | Normalized 5-digit US ZIP / postal code (e.g., `'11530'`, `'11102'`) |
| `raw_text` | `text` | `NOT NULL` | Normalized plain-text snapshot |
| `extracted_features` | `jsonb` | `NOT NULL` | Validated Stage 1 `ExtractedFeatures` |
| `judge_score` | `integer` | `NOT NULL` | `CHECK (judge_score >= 0 AND judge_score <= 100)` |
| `judge_tier` | `text` | `NOT NULL` | `CHECK (judge_tier IN ('strong', 'possible', 'weak'))` |
| `judge_summary` | `text` | `NOT NULL` | Plain-English summary (`<= 400` chars) |
| `judge_pros` | `jsonb` | `NOT NULL` | `string[]` (`<= 5` items) |
| `judge_cons` | `jsonb` | `NOT NULL` | `string[]` (`<= 5` items) |
| `verify_with_landlord` | `jsonb` | `NOT NULL` | `string[]` (`<= 4` items) |
| `application_status` | `text` | `NOT NULL` | `DEFAULT 'new'`, `CHECK` against `APPLICATION_STATUSES` |
| `application_deadline` | `timestamptz` | `NULL` | Extracted lottery / waitlist deadline |
| `notified_at` | `timestamptz` | `NULL` | Set when included in an outbound daily digest |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

- **Indexes:**
  - `(hunt_id, application_status, judge_score DESC, id DESC)` for cursor-paginated feed queries
  - Partial index `(hunt_id, judge_tier) WHERE notified_at IS NULL` for daily digest assembly

### 4.9 `listing_feedback`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `listing_id` | `uuid` | `NOT NULL` | `REFERENCES listings(id) ON DELETE CASCADE` |
| `user_id` | `text` | `NULL` | `REFERENCES users(id) ON DELETE SET NULL` (preserves collaborative notes & Stage 3 audit trail if a collaborator deletes their account) |
| `rating` | `text` | `NULL` | `CHECK (rating IN ('interested', 'maybe', 'not_a_fit'))`; nullable when submitting a pure `report_flag` (`CHECK (rating IS NOT NULL OR report_flag IS NOT NULL)`) |
| `report_flag` | `text` | `NULL` | `CHECK` against `FEEDBACK_REPORT_FLAGS` (`'listing_gone'`, `'bad_data'`, `'scam_suspected'`) |
| `comment_text` | `text` | `NULL` | Typed qualitative feedback (supports OS keyboard dictation) |
| `source` | `text` | `NOT NULL` | `CHECK (source IN ('web', 'email_link'))` |
| `created_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

### 4.10 `pipeline_runs`
| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hunt_id` | `uuid` | `NOT NULL` | `REFERENCES house_hunts(id) ON DELETE CASCADE` |
| `trigger` | `text` | `NOT NULL` | `CHECK (trigger IN ('scheduled', 'manual'))` |
| `started_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |
| `completed_at` | `timestamptz` | `NULL` | Null while running |
| `stats` | `jsonb` | `NOT NULL` | `{ fetched, skippedSeen, extracted, rejectedHardFilter, judged, persistedStrong, persistedPossible }`, plus `rejectedJudge`, `persistedWeak`, `rejectionsByCode`, and `adapterTypes` on runs from M8 onward ([`11`](./11-hunt-monitoring.md) §2.2) |
| `token_usage` | `jsonb` | `NOT NULL` | `{ promptTokens, completionTokens, estimatedCostUsd, byStage }` |
| `errors` | `jsonb` | `NOT NULL` | `DEFAULT '[]'` (adapter/stage error records) |

### 4.11 `hud_income_limits` (Seeded in v1 for NY/LI/MA; Auto-Synced in v2)
Stores statutory annual household income limits (in USD) so deterministic AMI eligibility runs locally in TypeScript/SQL with zero runtime API latency and zero LLM exposure of `annualGrossIncomeUsd`:

| Column | Type | Null | Constraints / Notes |
| :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL` | `PRIMARY KEY DEFAULT uuidv7()` |
| `hud_area_entity_id` | `text` | `NOT NULL` | HUD Metro FMR / County entity ID (e.g., Nassau-Suffolk, NYC Metro, Boston-Cambridge-Quincy) |
| `area_name` | `text` | `NOT NULL` | Human-readable HUD area title |
| `state` | `text` | `NOT NULL` | `'NY'`, `'MA'`, etc. |
| `counties_or_municipalities` | `jsonb` | `NOT NULL` | Normalized jurisdiction names mapped to this HUD area |
| `fiscal_year` | `integer` | `NOT NULL` | e.g., `2026` |
| `program` | `text` | `NOT NULL` | `CHECK (program IN ('section_8', 'mtsp_lihtc'))` |
| `household_size` | `integer` | `NOT NULL` | `CHECK (household_size >= 1 AND household_size <= 8)` |
| `median_family_income_usd` | `integer` | `NOT NULL` | Nominal area MFI (reference only; never multiplied linearly!) |
| `limits_by_ami_percent` | `jsonb` | `NOT NULL` | Statutory dollar caps keyed by AMI band, e.g., `{ "30": 34530, "40": 46040, "50": 57550, "60": 69060, "70": 80570, "80": 92080, "100": 115100, "120": 138120, "130": 149630 }` (MTSP/LIHTC seeds `30/40/50/60/70/80/100/120/130` using exact official `MTSP2026` 50%/60% limits and IRS/HUD ratios; Section 8 seeds `30/50/80`) |
| `updated_at` | `timestamptz` | `NOT NULL` | `DEFAULT now()` |

- **Constraints:** `UNIQUE (hud_area_entity_id, fiscal_year, program, household_size)`
- **v1 Static Seed:** Pre-populated via deterministic seed data in `packages/db/src/seed/hud-fy2026.ts` (88 rows) covering the 3 core metros (`section_8` + `mtsp_lihtc`: Nassau-Suffolk, New York/Queens/Brooklyn, Boston-Cambridge-Quincy `METRO14460MM1120`) plus adjacent Eastern MA (`Brockton`, `Lowell`, `Lawrence`) and Lower Hudson NY (`Westchester`, `Rockland`) `mtsp_lihtc` areas.

## 5. Storage Retention Policy (Neon 500 MB Guardrail)

To keep 1–3 active hunts safely under Neon's 500 MB Free Tier limit over multi-year usage:
1. `listings.raw_text` is normalized plain text (HTML tags, scripts, and inline styles stripped prior to persistence, capped at `32 KB` per listing).
2. `apps/worker` prunes `inbound_emails.html_body` and `inbound_emails.text_body` 30 days after `processed_at`, setting `pruned_at` and updating `'processed'` rows to `'pruned'` while keeping `'failed'` and `'forwarding_confirmation'` terminal statuses.
