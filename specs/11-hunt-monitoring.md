# 11 — Hunt Monitoring & Debugging (M8)

> **Related specs:** [`01`](./01-data-model.md) §4.5 and §4.10, [`04`](./04-ingestion-adapters.md) §5, [`06`](./06-api-contract.md) §2.4, [`07`](./07-frontend-ux-and-digests.md) §2.5, [`09`](./09-milestones-and-tasks.md) M8

## 1. Purpose & Scope

The hunt `owner` can open `/hunts/:huntId/ops` and answer four questions without querying the database:

| Question | Answered by |
| :--- | :--- |
| When did sources run, how many listings came back, and how many were saved? | Stats strip, runs table |
| Why were listings rejected? | Rejection breakdown, per run and per listing |
| Were the key fields extracted correctly? | Evaluated listings table |
| How are people responding, on the site and by email? | Interactions log |

**Footprint:** one migration (five nullable columns on `seen_listings`), additional keys in `pipeline_runs.stats`, two read-only endpoints, and an extended ops page. M8 adds no tables, scheduled jobs, or LLM calls.

**Deferred until real usage shows a need:**

| Deferred item | What the owner cannot see until then |
| :--- | :--- |
| `hunt_activity_events` table | Status changes made without a vote, per-recipient digest results, when someone unsubscribed, criteria and preference edits |
| `pipeline_run_items` table | Exactly which listings a past run touched. Runs show counts; listings show only their latest evaluation |
| `raw_text_snapshot` for rejected listings | The source text of a rejected listing whose page is gone, or that was pasted without a link. Field quotes are still kept |
| Alerts, charts, quote highlighting, *Re-evaluate* and *Force-Save* actions | — |

---

## 2. Data Capture

### 2.1 `seen_listings` Snapshot Columns

| Column | Type | Null | Contents |
| :--- | :--- | :--- | :--- |
| `title` | `text` | `NULL` | Listing title as evaluated |
| `url` | `text` | `NULL` | Source URL; null for text pasted without a link |
| `extracted_features` | `jsonb` | `NULL` | Stage 1 `ExtractedFeatures` **after** quote verification, so confidence values match what the hard filters used |
| `judge_score` | `integer` | `NULL` | Stage 2 score, `CHECK (judge_score >= 0 AND judge_score <= 100)`; null when Stage 2 did not run |
| `judge_summary` | `text` | `NULL` | Stage 2 plain-English summary, which explains why the judge rejected or saved the listing |

The columns describe the **latest evaluation**, whether the listing was saved or rejected. Every evaluation sets all five together, so a stale score never sits beside a new rejection.

| Write path | `title`, `url` | `extracted_features` | `judge_score`, `judge_summary` |
| :--- | :--- | :--- | :--- |
| Saved, or rejected by the judge | Set | Set | Set |
| Rejected by a hard filter | Set | Set | `NULL` |
| Merged into another listing (`MERGED_CROSS_SOURCE`) | Set | `NULL` | `NULL` |
| Unchanged `content_hash` | Set only where currently null | Untouched | Untouched |
| Evaluation failed | No row is written; the failure appears in `pipeline_runs.errors` | — | — |

Both writers follow this table: `runHuntIngestion` (`packages/pipeline/src/ingestion/run-hunt.ts`) and `POST /api/hunts/:huntId/listings/manual` (`apps/api/src/routes/listings.ts`).

**Migration:** generate with `--name add_seen_listings_evaluation_snapshot`, then backfill in the same migration:
1. Rows with a linked `listings` row copy its `title`, `url`, and `extracted_features`, plus `judge_score` and `judge_summary` when `disposition = 'matched'`.
2. Rows whose `reject_reason` matches `JUDGE_SCORE_<n>` set `judge_score` to `<n>`.

Older rejected rows have no stored features or judge summary to recover. Their title and URL fill in on the next run that sees them, and the rest fills in only if the listing changes.

**Storage:** a snapshot is estimated at 2–6 KB. At the planned ~15 new listings a night that is roughly 10–35 MB a year, within the Neon 500 MB limit without pruning.

### 2.2 `pipeline_runs.stats` Keys

| Key | Type | Meaning |
| :--- | :--- | :--- |
| `rejectedJudge` | integer | Listings Stage 2 rejected (score below 50, or a scam or prompt-injection flag) |
| `persistedWeak` | integer | Weak-tier listings saved through `forcePersist` |
| `rejectionsByCode` | `Record<string, integer>` | Count per `HARD_FILTER_RULE_CODES` value, plus `JUDGE_REJECTED` for all judge rejections |
| `adapterTypes` | `AdapterType[]` | Sources attempted in the run; `['manual']` for a pasted listing |

- **Saved** always means `persistedStrong + persistedPossible + persistedWeak`.
- `rejectionsByCode` counts the **first** failing rule, the same rule stored in `reject_reason`. Its values sum to `rejectedHardFilter + rejectedJudge`.
- `adapterTypes` separates a pasted listing from **Run Sources Now**, since both record `trigger = 'manual'`.
- Runs recorded before M8 lack these keys. The API omits them rather than reporting `0`, and the UI shows *Not recorded*.

---

## 3. API Contract

Both endpoints use `requireAuth` and `requireHuntRole('owner')`, perform no writes, and define their Zod schemas in `packages/shared`. `GET /api/hunts/:huntId/runs` keeps its shape and returns the §2.2 keys as optional `stats` fields.

### 3.1 `GET /api/hunts/:huntId/ops/summary?window=30d|all`

`window` defaults to `30d`: today and the 29 preceding calendar days in `house_hunts.timezone`. It applies to `runs` and `feedback`. `listings` and `digest` always describe current state.

```typescript
{
  window: '30d' | 'all';
  runs: {
    total: number;
    scheduled: number;
    manual: number;
    withErrors: number;
    lastStartedAt: string | null;
    fetched: number;
    skippedSeen: number;
    extracted: number;
    rejectedHardFilter: number;
    rejectedJudge: number;
    saved: number;
    rejectionsByCode: Array<{ code: string; count: number }>; // highest count first
    withoutBreakdown: number; // runs in the window recorded before M8
  };
  listings: {
    tracked: number;        // seen_listings rows, excluding merged duplicates
    tabCounts: ListingTabCounts;
  };
  digest: {
    lastSentLocalDate: string | null;
    subscriberCount: number;
  };
  feedback: {
    total: number;
    bySource: { web: number; email_link: number };
    byRating: { interested: number; maybe: number; not_a_fit: number };
    byReportFlag: { listing_gone: number; bad_data: number; scam_suspected: number };
    recent: Array<{         // newest first, at most 100
      id: string;
      createdAt: string;
      userName: string | null; // null when the account was deleted
      source: 'web' | 'email_link';
      listingId: string;
      listingTitle: string;
      rating: FeedbackRating | null;
      reportFlag: FeedbackReportFlag | null;
      commentText: string | null;
    }>;
  };
}
```

Run counts are **listing checks**, not distinct homes: a listing seen on 30 nights adds 30 to `fetched`. `listings.tracked` is the distinct count.

### 3.2 `GET /api/hunts/:huntId/ops/seen-listings`

**Query:** `outcome?`, `sourceId?`, `cursor?`, `limit` (1–50, default 25).

| `outcome` | Rows returned |
| :--- | :--- |
| omitted | All |
| `saved` | `disposition = 'matched'`, excluding merged duplicates |
| `rejected_hard_filter` | `disposition = 'rejected_hard_filter'` |
| `rejected_judge` | `disposition = 'rejected_judge'` |
| `merged` | `reject_reason = 'MERGED_CROSS_SOURCE'` |

```typescript
{
  items: Array<{
    id: string;
    sourceId: string;
    sourceLabel: string;
    title: string | null;
    url: string | null;
    outcome: 'saved' | 'rejected_hard_filter' | 'rejected_judge' | 'merged' | 'expired';
    rejectReason: string | null;
    judgeScore: number | null;
    judgeSummary: string | null;
    extractedFeatures: ExtractedFeatures | null;
    listingId: string | null;                    // set when a listings row exists
    applicationStatus: ApplicationStatus | null;
    firstSeenAt: string;
    lastSeenAt: string;
  }>;
  nextCursor: string | null;
}
```

- Order by `id DESC` (`uuidv7()`, so newest first). `last_seen_at` changes on every run and would make pages shift.
- `outcome` reflects the latest evaluation. A listing saved earlier and rejected later returns its rejection together with its `listingId` and `applicationStatus`.
- Validate `extracted_features` per row. A row that fails the current schema returns `null` features instead of failing the page.
- A `sourceId` from another hunt returns no rows.

---

## 4. Ops Page (`/hunts/:huntId/ops`)

Sections appear in this order. The existing spend, source, pause, and **Run Sources Now** controls are unchanged. All times use `house_hunts.timezone`.

1. **Overview:** a *Last 30 days / All time* switch above four groups:
   - **Runs:** total, scheduled, manual, with errors, last run.
   - **Listing checks:** Fetched → Unchanged → Evaluated → Rejected by rules → Rejected by AI review → Saved, followed by rejection reasons in plain English with counts.
   - **Homes:** distinct homes tracked and the four triage tab counts.
   - **Responses:** votes by web and email, report flags, last digest date, digest subscribers.
2. **Monthly AI Spend** and **Listing Sources**.
3. **Pipeline runs:** adds *Sources*, *Evaluated*, *Rejected (Rules / AI)*, and *Saved* columns. A native `<details>` control in the rejected cell lists reasons and counts. The table loads 25 runs, and **Show More Runs** loads up to 100.
4. **Evaluated listings:** outcome and source filters above a paginated table.
   - **Columns:** title (linked to the source URL), source, outcome with score or reason, rent and bedrooms, AMI and minimum age, elevator or walk-up, deadline, last seen.
   - Values with `low` or `unknown` confidence carry a visible text label, never color alone.
   - A **Check Details** button expands every extracted field with its value, confidence, and verbatim quote, listing each entry in `unitOfferings[]` separately. It also shows the judge summary when there is one.
   - Rows without features show *Details not recorded*. Merged rows show *Duplicate of another listing*.
5. **Interactions:** time, person, *Website* or *Email link*, listing title, rating or report flag, and comment. When more than 100 exist, state *Showing the latest 100 of N*.

**Display rules**
- Each section loads and fails independently, so one failed request leaves the others usable.
- Render titles, quotes, comments, and reasons as text, never HTML. Link only `https:` URLs, with `rel="noopener noreferrer"`.
- **Run Sources Now** refreshes the overview, runs, and evaluated listings.
- The page follows the accessibility standard in `AGENTS.md` and reuses the responsive `ops-table` pattern.

---

## 5. Privacy

- `seen_listings` snapshots, reject reasons, and both endpoints are owner-only. Reject reasons can imply a household's income band, so no `editor` or `viewer` response includes them.
- `annualGrossIncomeUsd` never appears in snapshots, `stats`, or either response.
- Snapshots, quotes, and comments are never written to logs, OpenTelemetry attributes, or Sentry.

---

## 6. Verification

| Area | Required test |
| :--- | :--- |
| Migration | Backfill fills matched rows from `listings`, parses `JUDGE_SCORE_<n>`, and leaves other rejected rows null |
| Capture | Each row of the §2.1 write-path table, for the worker and for manual ingest where the path applies |
| Re-evaluation | A saved listing that later fails a hard filter gets new features and null judge columns, and keeps its `application_status` |
| Hash gate | An unchanged listing still makes `0` LLM calls, including when its missing title and URL are filled |
| Stats | `rejectionsByCode` sums to `rejectedHardFilter + rejectedJudge`; a force-saved weak listing counts as saved |
| Older runs | A run without the new keys returns `200`, omits them, and increments `withoutBreakdown` |
| Window | A run on each side of the 30-day local-midnight boundary, including across a clock change |
| Access | `editor` and `viewer` get `403`, non-members get `404`, and data from another hunt never appears |
| Pagination | Pages have no gaps or repeats when `last_seen_at` changes between requests |
| Privacy | A distinctive income value appears in neither response, no snapshot, and no `stats` value |
| UI | Filters, expanded details, missing data, and a failed section, with zero serious or critical `vitest-axe` violations |
