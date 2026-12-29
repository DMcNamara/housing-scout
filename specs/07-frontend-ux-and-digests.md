# 07 — Senior-Accessible Frontend UX, Voice Feedback & Daily Digest Specification

> **Related ADRs:** [ADR-0004](../docs/adr/0004-unified-7-day-token-ttl.md)

## 1. Frontend Architecture (`apps/web`)

- **Stack:** **Vite 8** (Rolldown bundler) + **React 19** + **TypeScript 7 (`7.1+`)** (ESM), **TanStack Router v1** (type-safe routes & search params), **TanStack Query v5** (server state & optimistic status updates), **Tailwind CSS v4** (CSS-first `@import "tailwindcss";` + `@theme {}`, zero `tailwind.config.js`), and React 19 **`shadcn/ui`** primitives (`data-slot` attributes, no `forwardRef` boilerplate) customized for senior ergonomics.
- **Production Serving:** Static assets compiled to `apps/web/dist` and served by Fastify (`@fastify/static`) with SPA fallback for non-`/api` routes, enabling single-container deployment on Cloud Run.

---

## 2. Core User Views & Flows

### 2.1 Sign-In & Invitation Acceptance (`/login`, `/invites/:token`)
- **Closed / Invite-Only Sign-In (`/login`):** Existing members and `BOOTSTRAP_ADMIN_EMAILS` only—**no public "Sign Up" or "Create Account" flows**. Displays two oversized primary actions (`>= 52px` height): **Continue with Google** and **Email Me a Sign-In Link** (no password fields to forget).
- When the server rejects an uninvited attempt with `403 INVITE_REQUIRED`, display a calm, plain-English notice: *"Housing Scout is invite-only. Check for a typo, or open the invitation link from your email."*
- Clear explanation after requesting a Magic Link: *"Check your email inbox. Click the button in our email within 15 minutes to open your housing search."*
- **Invitation Acceptance (`/invites/:token`):** On load, calls `POST /api/invites/:token/prepare` (setting the 15-minute `HttpOnly` `hs_invite_token` cookie). If valid, displays *"You've been invited to \<Hunt Name\>"* with the same oversized **Continue with Google** / **Email Me a Sign-In Link** buttons (or a single **Join This Search** button if already signed in). Expired or already-used links (`410 Gone`) display a friendly recovery message asking the user to request a fresh invitation from the hunt owner.

### 2.2 Three-Step Hunt Setup Wizard (`/hunts/new`)
- Single-column layout (`max-width: 680px`), step progress indicator (`Step 1 of 3`), persistent **Back** and **Save & Continue** buttons.
- **Step 1 (Basics & Needs):** Plain-language questions instead of policy jargon:
  - *"Where would you like to live?"* (Preset chips for Nassau County, Suffolk County, Queens, Brooklyn, Greater Boston + custom towns).
  - *"What is the most you want to pay per month?"*
  - *"Do you need an elevator or ground-floor entrance (no stairs)?"*
  - *"Household details for senior & affordable programs"* (Household size, age group, vouchers, optional annual household pre-tax income clearly badged: *"Private — checked on our server only, never shared with AI"*).
- **Step 2 (In Your Own Words):** Large textarea + **Tap to Speak** microphone button with example prompts.
- **Step 3 (Review What Housing Scout Learned):** Displays synthesized `HouseHuntMemoryDoc` rules grouped into plain-English cards (*Must-Haves*, *Strong Preferences*, *Nice-to-Haves*, *Things to Avoid*) with 1-click remove/edit toggles before launching the hunt.

### 2.3 Accessible Listing Triage Feed (`/hunts/:huntId`)
Organized into 4 high-contrast tabs with item count badges:
1. **Needs Review** (`application_status IN ('new', 'reviewing')`)
2. **Interested** (rated `interested` and not yet `applied`/`passed`)
3. **Applied / Waitlisted** (`application_status IN ('applied', 'waitlisted')`, sorted with upcoming lottery deadlines pinned first)
4. **Passed** (`application_status IN ('passed', 'unavailable')` or rated `not_a_fit`)

#### Listing Card Anatomy
- **Header:** Clear title, town/borough, source badge (e.g., *Long Island Housing Partnership*, *NYC Housing Connect*, *Zillow Alert*), and match badge (*Strong Match — 88/100* or *Possible Match — 64/100*).
- **Urgency Callout Banner:** High-contrast alert banner whenever `application_deadline` exists (e.g., *"Lottery Deadline: Apply by Friday, Jan 15 (6 days left)"*).
- **Key Facts Strip:** Monthly rent (or *"30% of Income"*), bedrooms, elevator/stairs status, utilities included, age/income program summary.
- **Plain-English Summary:** `<= 400` characters at `18px+` font size.
- **Why It Fits (`pros`) & Watch Out For (`cons`):** Concise bulleted lists.
- **Questions to Ask the Landlord (`verifyWithLandlord`):** Checkbox-style printable/callable checklist + direct clickable `tel:` phone button when extracted and **Open Original Listing** button.
- **Triage Action Bar (`editor+` only):**
  - Three large `>= 48px` buttons: **Interested**, **Maybe**, **Not a Fit**.
  - Optional secondary action: **Report: Listing Gone / Incorrect Info**.
  - **Tell Us Why (Optional Text + Voice):** Expands smoothly after or alongside voting; notifies the user gently when feedback teaches Housing Scout a new preference (*"Got it — we updated your search preferences. [Undo]"*).

### 2.4 Voice Transcription Progressive Enhancement
- Uses native browser `SpeechRecognition || webkitSpeechRecognition` when supported.
- **Senior UX Guardrails:**
  - Explicit visual state: idle (**Tap to Speak**) -> active (**Listening... Tap Done When Finished** with live transcript preview) -> editable text box before submitting (never auto-submits raw speech without letting the user read/edit it!).
  - Graceful fallback on unsupported browsers (e.g., Firefox or restricted WebViews): hides broken mic widget and displays a helpful hint on mobile/tablet (*"Tip: You can tap the microphone icon on your screen keyboard to dictate"*).

### 2.5 Memory History & 1-Click Rollback (`/hunts/:huntId/memory`)
- Shows current active rules (`N / 40 rules active`) and a timeline of every version (`v1`, `v2`, ...), what feedback comment triggered it, added/removed rules highlighted in green/red with `+`/`-` prefixes, and a **Restore This Version** button (`owner` only).

### 2.6 Manual Paste / URL Drawer & Pipeline Console
- **Add a Listing (`/hunts/:huntId/add`):** Paste a URL or copy-pasted listing text for immediate evaluation.
- **Pipeline Observability Dashboard (`/hunts/:huntId/ops` — `owner` only):** Displays forwarding email address with 1-click copy, adapter health status, recent `pipeline_runs` stats (fetched -> skipped by `seen_listings` -> extracted -> hard-filtered -> matched), token counts, and estimated monthly USD cost.

---

## 3. Daily Digest Email & Zero-Login Actions

### 3.1 Delivery Schedule & DST-Safe Timezone Rules
- Each hunt defines `timezone` (validated IANA timezone, default `'America/New_York'`), `digest_time_local` (`'HH:mm'` 24-hour clock, default `'08:00'`), and `last_digest_sent_local_date` (`YYYY-MM-DD`).
- Using Node 26 `Temporal` / `Intl.DateTimeFormat` in `hunt.timezone`, a hunt is eligible for digest delivery when `currentLocalTime >= hunt.digest_time_local` AND (`hunt.last_digest_sent_local_date IS NULL` OR `hunt.last_digest_sent_local_date < currentLocalDate`). This guarantees morning digests always arrive at 8:00 AM local time across both EST and EDT without 1-hour DST drift or double-delivery.
- Sent to every hunt member with `digest_subscribed = true` whenever `>= 1` unnotified `strong` listing (`notified_at IS NULL`) exists.
- Marks included listings `notified_at = now()` and updates `house_hunts.last_digest_sent_local_date = currentLocalDate` inside one transaction upon dispatch.
- All rendered dates and lottery deadlines in both the web feed and React Email templates are formatted explicitly in `hunt.timezone` with timezone abbreviation (e.g., *"Friday, Jan 15, 2027 — Apply by 11:59 PM ET"*).
- Optional quiet-week heartbeat: 1 summary email per week if `0` new strong matches arrived so the senior knows Housing Scout is still actively watching.

### 3.2 React Email Template Requirements
- Table-based / email-client-safe HTML rendered via unified **`react-email` v6** (`import { Html, Body, Button, Tailwind, render } from 'react-email'`, with native Tailwind v4 support; tested against Gmail, Apple Mail on iPad/iPhone, and Yahoo Mail).
- Top 1–5 `strong` matches per digest (plus count link if more await in the web feed).
- Minimum `18px` body text, high-contrast deadline banners, `verifyWithLandlord` bullets, and three full-width/large pill action buttons per listing (*Interested*, *Maybe*, *Not a Fit*) pointing to `GET /api/email-actions/vote?token=<7-day-hmac>`.
- Footer includes 1-click *"Pause daily emails"* preference link.
