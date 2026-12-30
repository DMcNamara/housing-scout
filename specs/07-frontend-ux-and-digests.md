# 07 — Senior-Accessible Frontend UX & Daily Digest Specification (v1 MVP)

> **Related ADRs:** [ADR-0004](../docs/adr/0004-unified-7-day-token-ttl.md)

## 1. Frontend Architecture (`apps/web`)

- **Stack:** **Vite 8** (Rolldown bundler) + **React 19** + **TypeScript 7 (`7.1+`)** (ESM), **TanStack Router v1** (type-safe routes & search params), **TanStack Query v5** (server state & optimistic status updates), **Tailwind CSS v4** (CSS-first `@import "tailwindcss";` + `@theme {}`, zero `tailwind.config.js`), and React 19 **`shadcn/ui`** primitives (`data-slot` attributes, no `forwardRef` boilerplate) customized for senior ergonomics.
- **Production Serving:** Static assets compiled to `apps/web/dist` and served by Fastify (`@fastify/static`) with SPA fallback for non-`/api` routes, enabling single-container deployment on Cloud Run.

---

## 2. Core User Views & Flows

### 2.1 Sign-In (`/login`)
- **Closed Allowlist Google Sign-In:** Existing members, `BOOTSTRAP_ADMIN_EMAILS`, and owner-added `house_hunt_allowed_emails` only—**no public "Sign Up" flow**.
- Displays a single oversized primary button (`>= 52px` height): **Continue with Google**.
- When rejected with `403 INVITE_REQUIRED`, display a calm, plain-English notice: *"Housing Scout is invite-only. Ask the search owner to add your Google email address."*

### 2.2 Three-Step Hunt Setup Wizard (`/hunts/new`)
- Single-column layout (`max-width: 680px`), step progress indicator (`Step 1 of 3`), persistent **Back** and **Save & Continue** buttons.
- **Step 1 (Basics & Needs):** Plain-language questions instead of policy jargon:
  - *"Where would you like to live?"* (Preset chips for Nassau County, Suffolk County, Queens, Brooklyn, Greater Boston + custom towns).
  - *"What is the most you want to pay per month?"* *(Helper copy for voucher holders: enter your voucher payment standard separately below if known; leaving it blank skips the rent ceiling filter so you don't miss voucher-eligible units.)*
  - *"Do you need an elevator or ground-floor entrance (no stairs)?"*
  - *"Household details for senior & affordable programs"* (Household size, unambiguous age bracket `unspecified / under_55 / 55_to_61 / 62_to_64 / 65_plus` or optional exact age, vouchers, optional annual household pre-tax income clearly badged: *"Private — checked on our server only, never shared with AI"*).
- **Step 2 (In Your Own Words):** Large textarea with example prompts and a one-line dictation hint (*"Tip: On a phone or tablet, tap the microphone icon on your keyboard to dictate"*). *(Custom Web Speech API widget deferred past v1.)*
- **Step 3 (Review Your Preferences):** Displays synthesized `preferences_doc` rules grouped into plain-English cards (*Must-Haves*, *Strong Preferences*, *Nice-to-Haves*, *Things to Avoid*) with edit/remove controls before launching the hunt.

### 2.3 Accessible Listing Triage Feed (`/hunts/:huntId`)
Organized into 4 **mutually exclusive** high-contrast tabs driven directly by `application_status` (with item count badges):
1. **Needs Review** (`application_status = 'new'`)
2. **Interested** (`application_status IN ('interested', 'reviewing')`)
3. **Applied / Waitlisted** (`application_status IN ('applied', 'waitlisted')`, sorted with upcoming lottery deadlines pinned first)
4. **Passed** (`application_status IN ('passed', 'unavailable')`)

> **Collaborator Votes vs. Workflow Status:** The most recent `editor+` triage click updates `application_status`, while every member's individual vote badge remains visible on the card so disagreements between family members stay transparent.

#### Listing Card Anatomy
- **Confidence Rule:** Only `high`/`medium`-confidence values appear as facts. `low` and `unknown` values show a "confirm with landlord" prompt, an unverified phone number is hidden, and an unverified deadline shows as *Possible Deadline* with a request to confirm it.
- **Header:** Clear title, town/borough, source badge (e.g., *Long Island Housing Partnership*), and match badge (*Strong Match — 88/100* or *Possible Match — 64/100*).
- **Urgency Callout Banner:** High-contrast alert banner whenever `application_deadline` exists (e.g., *"Lottery Deadline: Apply by Friday, Jan 15 (6 days left)"*).
- **Scam / Red-Flag Warning Banner:** High-contrast alert banner whenever `extracted_features.scamOrDuplicateRedFlags` is non-empty.
- **Key Facts Strip:** Monthly rent (or *"30% of Income"*, or range across `unitOfferings[]`), bedrooms, elevator/stairs status, utilities included, parking, age/income program summary.
- **Plain-English Summary:** `<= 400` characters at `18px+` font size.
- **Why It Fits (`pros`) & Watch Out For (`cons`):** Concise bulleted lists.
- **Questions to Ask the Landlord (`verifyWithLandlord`):** Checkbox-style printable/callable checklist + direct clickable `tel:` phone button when extracted and **Open Original Listing** button.
- **Triage Action Bar (`editor+` only):**
  - Three large `>= 48px` buttons: **Interested**, **Maybe**, **Not a Fit**.
  - Optional secondary action: **Report: Listing Gone / Incorrect Info** (submits `reportFlag` with `rating: null`).
  - **Tell Us Why (Optional Note):** Large textarea saved in `listing_feedback` (with OS keyboard mic dictation hint).

### 2.4 Preferences Editor (`/hunts/:huntId/preferences` — `owner` only)
- Simple editor for `house_hunts.preferences_doc` (`<= 40` rules) and **Collaborators** email allowlist (`house_hunt_allowed_emails`). *(Automated Stage 3 memory mining, changelog history, and 1-click rollback are deferred to v1.5.)*

### 2.5 Manual Paste / URL Drawer & Pipeline Console
- **Add a Listing (`/hunts/:huntId/add`):** Paste a URL or copy-pasted listing text for immediate evaluation.
- **Pipeline Observability Dashboard (`/hunts/:huntId/ops` — `owner` only):** Displays source health status, recent `pipeline_runs` stats, token counts, estimated monthly USD cost, rejection reasons, evaluated listings with extracted fields, and member interactions. Layout and display rules are in [`11`](./11-hunt-monitoring.md) §4.

---

## 3. Daily Digest Email & Zero-Login Actions

### 3.1 Delivery Schedule & DST-Safe Timezone Rules
- Each hunt defines `timezone` (validated IANA timezone, default `'America/New_York'`), `digest_time_local` (`'HH:mm'` 24-hour clock, default `'08:00'`), and `last_digest_sent_local_date` (`YYYY-MM-DD`).
- Shared date helpers in `packages/shared/src/timezone.ts` use Node 26 native `Temporal` when available and fall back cleanly to `Intl.DateTimeFormat` when `globalThis.Temporal` is absent (protecting older iPads/iOS Safari versions without adding a heavy polyfill bundle).
- A hunt is eligible for digest delivery when local time falls inside the **bounded 2-hour delivery window** (`digest_time_local <= localTime < digest_time_local + 2h`, wrapping past midnight for late digest times such as `23:30` -> `23:30`–`01:30` the following local day) AND (`last_digest_sent_local_date IS NULL` OR `last_digest_sent_local_date < windowStartLocalDate`, where `windowStartLocalDate` is the local calendar date on which the active delivery window started so wrapped digests never double-send across midnight or skip the next night).
- **Included Listings (Max 5 Total, Never Bad Fits):** Queries every eligible listing still undigested at the moment of sending (`application_status IN ('new', 'reviewing') AND notified_at IS NULL`, ordered by `judge_score DESC, id DESC`). Late or wrapped digests do **not** cut listings off at `digest_time_local` or at midnight; status, tier, and display-cap filters still apply. Listings whose confirmed application deadline has passed in `hunt.timezone` are left out of both the selection and the remaining count:
  1. Include up to **5** `strong` matches (`judge_tier = 'strong'`).
  2. If fewer than 5 `strong` matches exist (`strongCount < 5`), backfill with up to **`min(3, 5 - strongCount)`** `possible` matches (`judge_tier = 'possible'`), clearly labeled as *Possible Match* / *Worth a Closer Look*.
  3. **Never** include `weak` matches (bad fits).
  4. Send the daily digest whenever at least 1 `strong` or `possible` listing is selected; reference any remaining unnotified matches in a footer count link (e.g., *"Plus 3 more matches waiting in your feed"*).
- **Simple Dispatch (v1):** Sends emails via Resend to each subscribed member (logging any per-recipient failure cleanly), then marks included listings `notified_at = now()` and updates `house_hunts.last_digest_sent_local_date = windowStartLocalDate`. Each send carries a Resend idempotency key built from hunt, user, and `windowStartLocalDate`, so a retry after a failed state update does not deliver twice. Recipient addresses are redacted from logged send errors. *(Full `digests`/`digest_deliveries` outbox and `reply+<token>` email-reply parsing are deferred past v1.)*
- All rendered dates and lottery deadlines in both the web feed and React Email templates are formatted explicitly in `hunt.timezone` with timezone abbreviation (e.g., *"Friday, Jan 15, 2027 — Apply by 11:59 PM EST"*).

### 3.2 React Email Template Requirements
- Table-based / email-client-safe HTML rendered via unified **`react-email` v6** (`import { Html, Body, Button, Tailwind, render } from 'react-email'`, with native Tailwind v4 support; tested against Gmail, Apple Mail on iPad/iPhone, and Yahoo Mail).
- Up to 5 `strong` matches per digest; if fewer than 5 `strong` matches are available, backfill with up to `min(3, 5 - strongCount)` `possible` matches (clearly badged as *Possible Match*, never including `weak`/bad-fit listings), plus a count link if more matches await in the web feed.
- Minimum `18px` body text, high-contrast deadline banners, `verifyWithLandlord` bullets, and three full-width/large pill action buttons per listing (*Interested*, *Maybe*, *Not a Fit*) pointing to `GET /api/email-actions/vote?token=<7-day-hmac>`.
- Footer includes zero-login, scanner-safe *"Pause daily emails"* link (`GET`/`POST /api/email-actions/unsubscribe?token=<7-day-hmac>`) plus RFC 8058 `List-Unsubscribe-Post` header.
