# 00 — Product Overview, Personas & Architecture Boundaries

## 1. Product Vision

**Housing Scout** aggregates fragmented affordable rental listings, municipal/state housing lotteries, open waitlists, and forwarded portal alerts into a calm, senior-accessible daily review feed and morning email digest.

It serves two simultaneous goals:
1. **Primary User Outcome:** Empower a **70-year-old low-income renter** (and trusted family/advocate collaborators) to find eligible, physically accessible, affordable rental housing across **Long Island (Nassau & Suffolk Counties)** and **adjacent NYC boroughs (Queens & Brooklyn)**—with first-class portability to **Massachusetts (within 50 miles of Boston)** or other regional housing authorities.
2. **Engineering Outcome:** Build a distributed system featuring strict subsystem isolation, confidence-aware structured LLM extraction paired with deterministic TypeScript filtering, auto-updating versioned preference memory with 1-click linear rollback, vendor-neutral OpenTelemetry-to-Sentry tracing, synthetic LLM evaluation harnesses (`pnpm test:evals`), and Architecture Decision Records (`docs/adr/`).

---

## 2. Target Personas & Accessibility Standards

### 2.1 Primary Persona — Senior Renter (Age ~70)
- Fixed/low income; navigating overlapping rules across Section 8 / CityFHEPS / MRVP vouchers, 55+/62+ age-restricted developments, LIHP lotteries, and NYC Housing Connect (SARA).
- Needs calm, low-cognitive-load triage (*Interested*, *Maybe*, *Not a Fit*), zero-jargon summaries, prominent lottery deadline callouts, one-tap voice or email voting without password friction, and explicit physical accessibility verification (elevator, step-free entrance, ground floor).

### 2.2 Secondary Persona — Trusted Collaborator (Adult Child / Housing Advocate)
- Acts as `Owner` or `Editor` on the hunt: configures ingestion sources, pastes ad-hoc listings, adds notes, monitors memory updates, and helps track `applied` / `waitlisted` deadlines.

### 2.3 Concrete Senior Accessibility Acceptance Criteria
All UI views (`apps/web`) and email templates (`packages/pipeline` / `apps/api`) MUST satisfy:
- **Typography:** Minimum `18px` (`1.125rem`) body font size, `1.5+` line height, clear visual hierarchy, and `<= 65ch` reading measure on summary cards.
- **Contrast:** Minimum `7:1` contrast ratio (WCAG AAA) for primary body text and badges; never convey status by color alone (pair every badge color with an icon and explicit label).
- **Motor Ergonomics:** Minimum `48x48px` tap/click hit targets with `>= 8px` spacing between adjacent action buttons (*Interested*, *Maybe*, *Not a Fit*).
- **Cognitive Simplicity:** `plainEnglishSummary` capped at `<= 400` characters, avoiding unexplained housing acronyms (always expand or gloss terms like *AMI*, *Waitlist*, *Lottery Deadline*).
- **Zero Ephemeral Pressure:** No auto-dismissing toast messages for important confirmations or errors; zero hover-only tooltips for essential data; direct `tel:` links and printable/external application instructions surfaced clearly.

---

## 3. Infrastructure & Monthly Cost Budget (1–3 Active Hunts)

Housing Scout supports **hybrid deployment**:
1. **Self-Hosted:** Docker Compose (`postgres:18-alpine` + `mailpit` / SMTP + unified app/worker container) on any local machine or Linux VPS.
2. **Cloud-Native (Google Cloud Run):**
   - **Cloud Run Service:** Single container serving compiled `apps/web` static assets alongside the Fastify 5 API (`apps/api`).
   - **Cloud Run Job + Cloud Scheduler:** Ephemeral nightly batch execution (`apps/worker`) running ingestion, deduplication, LLM evaluation, and scheduled digests.

| Infrastructure Component | Target Tier | Estimated Monthly Spend (1–3 Hunts) |
| :--- | :--- | :--- |
| Google Cloud Run Service & Job + Cloud Scheduler | GCP Always-Free Compute Tier | $0.00 / month |
| PostgreSQL 18 Database | Neon Serverless Free Tier (500 MB storage cap) | $0.00 / month |
| Outbound Transactional Email | Resend Free Tier (outbound-only; 3,000/mo, 100/day) | $0.00 / month |
| Gemini LLM APIs (`gemini-3.5-flash-lite` + `gemini-helium`) | ~15 net-new listings/night post-`seen_listings` dedup | ~$0.50–$2.00 / month |
| **Total Operating Cost** | | **~$0.50–$2.00 / month** |

---

## 4. Monorepo Architecture & Package Boundaries

Managed via **`pnpm` v12 workspaces** (installed directly, no Corepack; strictly ESM `"type": "module"` across all packages) on **Node.js 26 Active LTS** (`>=26.0.0`, `.nvmrc`):

```mermaid
flowchart TD
    WEB["apps/web (Vite + React 19 SPA)"]
    API["apps/api (Fastify 5 + Better Auth)"]
    WORKER["apps/worker (Nightly CLI / Cloud Run Job)"]
    PIPELINE["packages/pipeline (Adapters + Hard Filter + LLM + Evals)"]
    DB["packages/db (Drizzle ORM + PostgreSQL 18)"]
    SHARED["packages/shared (Zod Schemas + Enum Tuples + Types)"]

    WEB --> SHARED
    API --> SHARED
    API --> DB
    API --> PIPELINE
    WORKER --> SHARED
    WORKER --> DB
    WORKER --> PIPELINE
    PIPELINE --> SHARED
    PIPELINE --> DB
    DB --> SHARED
```

### Dependency Rules
1. `packages/shared` has **zero** internal workspace dependencies and **zero** Node-only runtime imports (must be safe to import in browser bundles).
2. `packages/db` depends only on `packages/shared` and `drizzle-orm` (`0.45.x` stable) / Postgres driver.
3. `packages/pipeline` encapsulates all ingestion adapters, HTML/email parsers, deterministic Hard Filter logic, and Vercel AI SDK calls; neither `apps/web` nor `packages/db` may import `@ai-sdk/*`.
4. `apps/api` and `apps/worker` share business logic through `packages/pipeline` and `packages/db` rather than importing from each other.

---

## 5. Out of Scope for v1 MVP

- Automated form submission / auto-applying to housing lotteries (legal/attestation risk; users always apply themselves).
- Native mobile iOS/Android apps (responsive mobile/tablet web + actionable HTML email digests cover senior workflows without App Store friction).
- **Magic Link auth & 7-day capability invitation tokens:** v1 uses **Google OAuth 2.0 only** with an owner-managed email allowlist (`house_hunt_allowed_emails`).
- **Inbound email forwarding (`Cloudflare Email Worker`) & additional regional adapters:** v1 MVP proves **1 primary source (`lihp`) + `manual`** end-to-end before adding `inbound_email` and NY/MA adapters in v1.1.
- **Email-reply parsing (`reply+<token>@inbound.<domain>`) & `digests`/`digest_deliveries` outbox tables:** v1 digests rely on the three large one-tap voting buttons (*Interested*, *Maybe*, *Not a Fit*).
- **Stage 3 auto-updating memory, version history & rollback (deferred to v1.5):** Votes and comments are stored in `listing_feedback`; the hunt owner edits `preferences_doc` manually in v1.
- **Postgres `jobs` queue & Cloud Run Jobs API trigger:** v1 runs `apps/worker` on Cloud Scheduler guarded by per-hunt `pg_try_advisory_lock`.
- **Custom Web Speech API voice widget:** Use built-in mobile/tablet OS keyboard dictation mics (with a one-line UI hint).
- **ZIP-centroid radius search:** v1 matches state/county/municipality; radius search is deferred until Greater Boston expansion.
- Live nationwide HUD Datasets API sync in v1 (v1 seeds static FY 2026 HUD Income Limit rows for our target NY/LI and Greater Boston metro areas in `hud_income_limits`; automated nationwide annual API synchronization via `AmiLookupService` is scheduled for v2).
- **Re-evaluating previously seen/rejected listings when hunt criteria change** (desired eventual post-v1 feature; in v1, changes to criteria take effect only on subsequent pipeline runs and newly seen/changed listings).
- **PDF listing/lottery brochure parsing** (deferred past MVP).
- **Craigslist automated scraping** (prohibited by Craigslist terms of service and blocked on datacenter IPs; supported strictly via future `inbound_email` saved-search alerts).
