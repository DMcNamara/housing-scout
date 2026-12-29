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

| `adapterType` | Target Region / Portals | Mechanism | Implementation & Resilience Notes |
| :--- | :--- | :--- | :--- |
| `inbound_email` | Zillow, Realtor.com, Apartment List, Craigslist alerts, NYC Housing Connect emails | `hunt-<alias>@inbound.<domain>` -> `POST /api/webhooks/inbound-email` -> `inbound_emails` -> fast LLM email splitter | Auto-provisioned on every hunt; $0 cost; zero anti-bot blocking. Marks `inbound_emails.processed_at` after candidate extraction. |
| `lihp` | Long Island (Nassau & Suffolk Counties) | Direct HTTPS `fetch` + `cheerio` HTML parser on `lihp.org/rentals/` and lottery detail pages | Primary source for Nassau/Suffolk affordable rentals, workforce housing, and 55+ senior lotteries. Polite rate limit (`<= 1 req/sec`) + descriptive User-Agent. |
| `nys_housing` | Long Island + New York Statewide | Direct HTTP/JSON queries against `HousingSearch.ny.gov` endpoints (Playwright fallback in worker image only if required) | NYS HCR state-supervised affordable developments and open waitlists. Keep Playwright out of the `apps/api` container target (see `specs/08-observability-security-and-ops.md`). |
| `nyc_housing_connect` | Queens, Brooklyn (NYC Metro) | NYC Open Data (Socrata REST JSON API on `data.cityofnewyork.us`) + `inbound_email` alerts | Critical channel for Senior Affordable Rental Apartments (SARA) and NYC HPD lotteries. Prefer official Socrata JSON dataset over DOM scraping. |
| `housing_navigator_ma` | Massachusetts (Boston + 50-mile radius / statewide) | HTTPS JSON queries against Housing Navigator MA search endpoints | Covers 4,000+ income-restricted MA properties and open lotteries/waitlists. |
| `craigslist` | Long Island, Queens, Brooklyn, Greater Boston | Regional search / feed HTTP GET parser + recommended fallback via Craigslist saved-search email alerts (`inbound_email`) | Captures private-landlord accessory apartments. Note: Craigslist frequently blocks GCP datacenter IPs (`403`); surface clear status in `ingestion_sources.last_error` and guide users to forward Craigslist email alerts if blocked. |
| `manual` | Arbitrary listing URL or pasted text | Synchronous `POST /api/hunts/:huntId/listings/manual` | Supports ad-hoc candidate entry by `editor+` collaborators and end-to-end integration tests. |

---

## 3. Inbound Email Decomposition & Webhook Hardening

1. **Per-Hunt Forwarding Address:** Provisioned automatically at hunt creation as `hunt-<random-10-char-alphanumeric>@inbound.<domain>`.
2. **Webhook Verification (`POST /api/webhooks/inbound-email`):**
   - Must support **both**:
     - **Cloudflare Email Workers:** Shared secret / HMAC header (`x-webhook-secret` / `x-webhook-signature`).
     - **Resend Inbound:** Svix webhook signature verification (`svix-id`, `svix-timestamp`, `svix-signature`) + fetching email body by `email_id` if webhook payload omits raw body.
3. **Abuse & Cost Guardrails:**
   - Reject payloads `> 2 MB`.
   - Enforce a per-hunt daily inbound cap (default `50` emails/hunt/day) to prevent spam-driven LLM token exhaustion.
   - Deduplicate webhook retries via `provider_message_id`.
4. **Multi-Listing Digest Splitting:**
   - Aggregator alert emails (e.g., Zillow "5 New Rentals Match Your Search") often bundle multiple properties in one message.
   - `InboundEmailAdapter` wraps sanitized email text/link pairs inside `<listing_payload>` tags and uses `LLM_MODEL_FAST` (`gemini-3.5-flash-lite`) with `generateText({ output: Output.object({ schema: DecomposedEmailCandidatesSchema }) })` to split one email into `1..N` discrete `RawCandidate` items before the `seen_listings` gate.

---

## 4. Manual URL Ingestion SSRF Protection

When `POST /api/hunts/:huntId/listings/manual` receives `{ url }` instead of `{ rawText }`:
1. Only `https:` URLs on port `443` are permitted.
2. Pre-resolve DNS and reject all private, loopback, link-local, and cloud-metadata IPv4/IPv6 ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16` including `metadata.google.internal`, `::1`, `fc00::/7`, `fe80::/10`) on the initial request **and** across every HTTP redirect hop (max 3 redirects).
3. Enforce a `10s` request timeout and `2 MB` response body cap; strip `<script>`, `<style>`, `<svg>`, and navigation boilerplate before passing text into `<listing_payload>`.

---

## 5. `seen_listings` Deduplication & Change-Detection Gate

Executed prior to Stage 1 Feature Extraction to cut recurring LLM token usage by 80–95%:

1. **Hash Computation:**
   - `canonical_address_hash`: Lowercased, USPS-abbreviated street + normalized 5-digit `postalCode` when available, falling back to normalized `municipality` + `state` when `postalCode` is absent (`sha256`), or `null` if street address is undisclosed.
   - `content_hash`: `sha256` of normalized `(listedRentHint ?? '', title, normalizedBodyText)` after stripping volatile timestamps, tracking query parameters (`utm_*`), and whitespace jitter.
2. **Gate Decision Matrix:**
   - **Exact `(hunt_id, source_id, external_id)` match with identical `content_hash`:** Update `last_seen_at = now()`, increment `stats.skippedSeen`, and **drop immediately** (0 LLM tokens).
   - **Exact `(hunt_id, source_id, external_id)` match with changed `content_hash`:** Re-run Stage 1 -> Hard Filter -> Stage 2 to detect material changes (e.g., rent reduction or waitlist re-opening). If persisted to `listings`, **upsert** on `(hunt_id, seen_listing_id)` while **preserving** existing `listings.application_status` and `listing_feedback`! Only reset `notified_at = NULL` if rent decreased by `>= $50` or availability transitioned from `'closed'` to open/waitlist/lottery.
   - **Cross-Source Match (`canonical_address_hash` matches an existing `listings` row in the same `hunt_id` from a different `source_id`):** Append the new `url` into `listings.alternate_urls` (`jsonb`) without creating a duplicate triage card for the senior user.

---

## 6. Future Optional MCP / Gemini Connector Extensions (Post-v1 Blueprint)

Native consumer Gemini Connectors (Realtor.com, Apartment List) cannot be invoked headlessly from Cloud Run Jobs. Two optional v2 extension paths remain compatible with this architecture:
1. **Option A — Outbound `McpIngestionAdapter`:** Headless Streamable HTTP MCP client inside `packages/pipeline` querying third-party MCP servers with developer free tiers (e.g., Bright Data MCP, RealtyAPI).
2. **Option B — Reverse Bridge (`/mcp` Custom Connector on `apps/api`):** OAuth-protected Streamable HTTP MCP endpoint exposing `get_hunt_criteria(hunt_id)` and `ingest_listings(hunt_id, listings[])`, allowing a user to mount Housing Scout inside consumer Gemini Web and push discovered listings directly into the evaluation pipeline.
