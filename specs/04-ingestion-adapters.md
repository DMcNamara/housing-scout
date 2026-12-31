# 04 — Ingestion Adapters, Webhook Decomposition & Deduplication Gate

> **Related ADRs:** [ADR-0005](../docs/adr/0005-seen-listings-content-hash-deduplication.md), [ADR-0006](../docs/adr/0006-inbound-email-ingestion-for-major-portals.md)

## 1. Unified `IngestionAdapter` Strategy Interface

Every listing source in `packages/pipeline` implements a uniform contract so new regional housing authorities can be added without modifying pipeline orchestration:

```typescript
export interface RawCandidate {
  externalId: string;            // Stable source-scoped ID or canonical URL
  sourceType: AdapterType;
  url?: string;
  title: string;
  rawText: string;               // Plain-text body (HTML tags stripped, max 32 KB)
  address?: string;
  unitNumber?: string;           // Optional unit/apt designator for dedup disambiguation
  municipality?: string;
  state?: string;                // e.g. 'NY' | 'MA'
  postalCode?: string;           // 5-digit US ZIP code (e.g. '11530', '11102')
  listedRentHint?: number;       // Optional pre-parsed price used in content hashing
  fetchedAt: string;             // ISO-8601 timestamp
}

export interface AdapterExecutionContext {
  huntId: string;
  sourceId: string;
  criteria: Omit<StructuredCriteria, 'eligibility'> & {
    eligibility: Omit<StructuredCriteria['eligibility'], 'annualGrossIncomeUsd'>;
  };
  config: Record<string, unknown>;
  signal: AbortSignal;
}

export interface IngestionAdapter {
  readonly adapterType: AdapterType;
  fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]>;
}
```

---

## 2. Source Adapter Catalog

> **MVP Rollout Note:** v1 ships with `lihp`, `nyc_housing_connect`, `housing_navigator_ma`, and `manual`; `inbound_email` (Cloudflare Email Worker + Gmail forwarding relay + LLM splitter) and `nys_housing` are deferred to v1.1, and PDF brochure parsing is deferred post-MVP.

| `adapterType` | Target Region / Portals | Mechanism | Implementation & Resilience Notes |
| :--- | :--- | :--- | :--- |
| `inbound_email` | Zillow, Realtor.com, Apartment List, Craigslist saved-search alerts, NYC Housing Connect emails | `hunt-<alias>@inbound.<domain>` -> Cloudflare Email Worker (`infra/cloudflare-email-worker/`) -> `POST /api/webhooks/inbound-email` -> `inbound_emails` -> fast LLM email splitter | Auto-provisioned on every hunt; $0 cost; zero anti-bot blocking. Marks `inbound_emails.processed_at` after candidate extraction. |
| `lihp` | Long Island (Nassau & Suffolk Counties) | WordPress REST JSON (`/wp-json/wp/v2/project`) as primary discovery with HTML archive/detail fallback (`lihp.org/rentals/` + `project_tag/active/`) + `cheerio` parser | Primary v1 regional source for Nassau/Suffolk affordable rentals, workforce housing, and 55+ senior lotteries. Skips `project_tag-closed` by default (and prefixes closed notices when included), excludes non-rental categories and nav links, enforces polite rate limiting (`<= 1 req/sec`), and validates `baseUrl` with SSRF guards. |
| `nys_housing` | Long Island + New York Statewide | Direct HTTP/JSON queries against `HousingSearch.ny.gov` endpoints (Playwright fallback in worker image only if required) | Post-MVP expansion (M9). Verify live endpoint structure and access terms before building. Keep Playwright out of `apps/api`. |
| `nyc_housing_connect` | NYC (Manhattan, Bronx, Brooklyn, Queens, Staten Island) | Public anonymous JSON API (`POST /Lottery/SearchLotteries` + `GET /Lottery/GetLotteryAdvertisement` on `a806-housingconnectapi.nyc.gov/HPDPublicAPI/api`) | Live rental lotteries with server-side borough filtering derived from `StructuredCriteria.jurisdictions`, deterministic grouped unit tables, zero income/household transmission, SARA/PBV income-based (`actualRent: 0`) handling, building-only location anchoring (excluding C/O mailing agents), polite delay (`350ms` default), and SSRF guards on `baseUrl`/`portalBaseUrl`. *(NYC Open Data Socrata feeds update monthly and omit per-unit rents, so they are not used for live lottery deadlines.)* |
| `housing_navigator_ma` | Massachusetts (Boston + Greater Boston / statewide) | Public anonymous GraphQL API (`POST https://search.housingnavigatorma.org/graphql`, `buildingSearch` query with deterministic `seed: 1` and geographic bounding boxes) | Derives bounding box from `StructuredCriteria.jurisdictions` (falling back to statewide MA for statewide or unrecognized MA towns), queries `fcfs`/`lottery`/`shortWaitlist` (optional `includeOpenWaitlists`), never transmits income/household/age/voucher data, skips `waitlistClosed`-only properties and `deleted`/`marketRate` unit groups, guards against anomalous rent hints outside `$100–$20,000`, handles `pctOfIncome` (RBI) units, strips HTML, enforces polite delay (`350ms` default), and SSRF-validates `baseUrl`/`portalBaseUrl`. |
| `manual` | Arbitrary listing URL or pasted text | Synchronous `POST /api/hunts/:huntId/listings/manual` | Auto-provisioned on every hunt; supports ad-hoc candidate entry by `editor+` collaborators and end-to-end integration tests. |

---

## 3. Inbound Email Decomposition & Webhook Hardening

1. **Per-Hunt Forwarding Address:** Provisioned automatically at hunt creation as `hunt-<random-10-char-alphanumeric>@inbound.<domain>`.
2. **Primary Cloud Inbound Provider (Cloudflare Email Worker):**
   - Resend's free tier counts **both** sent and received mail toward its **100 emails/day** limit, so two active hunts at the 50/day inbound cap could exhaust daily quota and block outbound digest and notification emails.
   - Use **`infra/cloudflare-email-worker/`** (Cloudflare Email Routing -> Email Worker -> HMAC-signed `POST /api/webhooks/inbound-email`) as the primary cloud inbound path, keeping Resend strictly for outbound transactional mail.
   - Webhook handler accepts **Cloudflare Email Workers** (`x-webhook-secret` / `x-webhook-signature`), with optional Resend Svix verification (`svix-id`, `svix-timestamp`, `svix-signature`) supported only for fallback/dev compatibility.
3. **Gmail Forwarding Verification Support:**
   - When setting up automatic forwarding in Gmail, Google sends a confirmation code email (e.g., from `forwarding-noreply@google.com`) to `hunt-<alias>@inbound.<domain>` before forwarding activates.
   - Detect forwarding-confirmation messages in `POST /api/webhooks/inbound-email` (outside the LLM splitter), extract and relay the confirmation email/link to the hunt `owner` (and optionally surface it in the Ops/Forwarding setup banner) so forwarding setup never silently stalls.
4. **Abuse & Cost Guardrails:**
   - Reject payloads `> 2 MB`.
   - Enforce a per-hunt daily inbound cap (default `50` emails/hunt/day in `house_hunts.timezone`) to prevent spam-driven LLM token exhaustion.
   - Deduplicate webhook retries via `provider_message_id`.
   - Enqueue a `process_inbound_email` job in the Postgres `jobs` table and trigger `apps/worker` before returning `202 Accepted` (never rely on unawaited in-process work after response on Cloud Run).
5. **Multi-Listing Digest Splitting:**
   - Aggregator alert emails (e.g., Zillow "5 New Rentals Match Your Search") often bundle multiple properties in one message.
   - `InboundEmailAdapter` wraps sanitized email text/link pairs inside `<listing_payload>` tags and uses `LLM_MODEL_FAST` (`gemini-3.5-flash-lite`) with `generateText({ output: Output.object({ schema: DecomposedEmailCandidatesSchema }) })` to split one email into `1..N` discrete `RawCandidate` items before the `seen_listings` gate.

---

## 4. Manual URL Ingestion SSRF Protection

When `POST /api/hunts/:huntId/listings/manual` receives `{ url }` instead of `{ rawText }`:
1. Only `https:` URLs on port `443` are permitted.
2. **DNS-Rebinding-Safe Resolution & Connect-Time IP Pinning:** Resolve DNS, validate the resolved IP(s), and **pin the validated IP at TCP connect time** via a custom `undici` `Agent` `lookup` callback so a short-TTL DNS record cannot rebind to a private IP between check and connect. Reject all non-public IPv4/IPv6 ranges across the initial request **and** every redirect hop (max 3 redirects):
   - IPv4: `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10` (CGNAT), `127.0.0.0/8`, `169.254.0.0/16` (including `metadata.google.internal`), `172.16.0.0/12`, `192.168.0.0/16`.
   - IPv6: `::/128`, `::1/128`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 (`::ffff:0:0/96`) checked against the IPv4 rules above.
3. Enforce a `10s` total timeout (covering DNS lookup, connect, redirects, and body) and `2 MB` response body cap; strip `<script>`, `<style>`, `<svg>`, and navigation boilerplate before passing text into `<listing_payload>`.
4. **Listing Location:** `detectListingLocation()` reads the location from the listing's own text for both URLs and pastes. Only state-qualified places (`Astoria, NY`) and single-county NY ZIP codes count, and every match must agree. It never falls back to `StructuredCriteria.jurisdictions`: when the location is unclear, HUD limits and `OUT_OF_JURISDICTION` are skipped.

---

## 5. `seen_listings` Deduplication & Change-Detection Gate

Executed prior to Stage 1 Feature Extraction to cut recurring LLM token usage by 80–95%:

1. **Hash Computation:**
   - `canonical_address_hash`: Lowercased, USPS-abbreviated street + **normalized unit/apt number** (when present, so distinct apartments inside one building are never merged) + normalized 5-digit `postalCode` when available, falling back to normalized `municipality` + `state` when `postalCode` is absent (`sha256`), or `null` if street address is undisclosed.
   - `content_hash`: `sha256` of normalized `(listedRentHint ?? '', title, normalizedBodyText)` after stripping volatile timestamps, tracking query parameters (`utm_*`), and whitespace jitter.
2. **Gate Decision Matrix:**
   - **Exact `(hunt_id, source_id, external_id)` match with identical `content_hash`:** Update `last_seen_at = now()`, increment `stats.skippedSeen`, fill `title` and `url` where they are null, and **drop immediately** (0 LLM tokens). *(Automatic re-evaluation of unchanged `seen_listings` after hunt criteria edits is deferred post-v1; criteria edits take effect on subsequent runs for new/changed listings.)*
   - **Exact `(hunt_id, source_id, external_id)` match with changed `content_hash`:** Re-run Stage 1 -> Hard Filter -> Stage 2 to detect material changes (e.g., rent reduction or waitlist re-opening). If persisted to `listings`, **upsert** on `(hunt_id, seen_listing_id)` while **preserving** existing `listings.application_status` and `listing_feedback`! Only reset `notified_at = NULL` if rent decreased by `>= $50` or availability transitioned from `'closed'` to open/waitlist/lottery.
   - **Cross-Source / Multi-Alert Match (`canonical_address_hash` matches an existing `listings` row in the same `hunt_id` with a different `seen_listing_id`):** Append the new `url` into `listings.alternate_urls` (`jsonb`) without creating a duplicate triage card for the senior user. Checking distinct `seen_listing_id` (rather than only distinct `source_id`) deduplicates Zillow and Realtor.com alerts that share `inbound_email`.

---

## 6. Future Optional MCP / Gemini Connector Extensions (Post-v1 Blueprint)

Native consumer Gemini Connectors (Realtor.com, Apartment List) cannot be invoked headlessly from Cloud Run Jobs. Two optional v2 extension paths remain compatible with this architecture:
1. **Option A — Outbound `McpIngestionAdapter`:** Headless Streamable HTTP MCP client inside `packages/pipeline` querying third-party MCP servers with developer free tiers (e.g., Bright Data MCP, RealtyAPI).
2. **Option B — Reverse Bridge (`/mcp` Custom Connector on `apps/api`):** OAuth-protected Streamable HTTP MCP endpoint exposing `get_hunt_criteria(hunt_id)` and `ingest_listings(hunt_id, listings[])`, allowing a user to mount Housing Scout inside consumer Gemini Web and push discovered listings directly into the evaluation pipeline.
