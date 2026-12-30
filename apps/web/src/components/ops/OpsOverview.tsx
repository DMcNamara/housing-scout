import {
  formatLocalDateTime,
  type OpsSummaryResponse,
  type OpsSummaryWindow,
} from '@housing-scout/shared';
import { rejectionLabel } from './labels.js';

export interface OpsOverviewProps {
  summary: OpsSummaryResponse | undefined;
  isError: boolean;
  window: OpsSummaryWindow;
  onWindowChange: (window: OpsSummaryWindow) => void;
  timezone: string;
}

const WINDOW_OPTIONS: ReadonlyArray<{ value: OpsSummaryWindow; label: string }> = [
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
];

function StatGroup({
  title,
  note,
  stats,
}: {
  title: string;
  note?: string;
  stats: ReadonlyArray<[label: string, value: string | number]>;
}) {
  return (
    <div className="rounded-xl border-2 border-stone-200 bg-stone-50 p-4">
      <h3 className="text-xl font-bold text-stone-950">{title}</h3>
      {note ? <p className="mt-1 text-base text-stone-800">{note}</p> : null}
      <dl className="mt-3 space-y-2 text-lg text-stone-950">
        {stats.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt>{label}</dt>
            <dd className="text-right font-bold">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function OpsOverview({
  summary,
  isError,
  window,
  onWindowChange,
  timezone,
}: OpsOverviewProps) {
  return (
    <section className="space-y-4 rounded-2xl border-2 border-stone-300 bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-bold text-stone-950">Overview</h2>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Time period</legend>
          {WINDOW_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={window === option.value}
              onClick={() => onWindowChange(option.value)}
              className={`tap-target rounded-xl border-2 px-4 py-2 text-lg font-semibold focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 ${
                window === option.value
                  ? 'border-blue-900 bg-blue-900 text-white'
                  : 'border-stone-700 bg-white text-stone-950 hover:bg-stone-100'
              }`}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
      </div>

      {isError ? (
        <p role="alert" className="text-lg font-medium text-red-950">
          The overview is unavailable right now. Please refresh the page to try again.
        </p>
      ) : !summary ? (
        <p className="text-lg text-stone-800">Loading overview…</p>
      ) : (
        <OverviewContent summary={summary} timezone={timezone} />
      )}
    </section>
  );
}

function OverviewContent({ summary, timezone }: { summary: OpsSummaryResponse; timezone: string }) {
  const { runs, listings, digest, feedback } = summary;
  const flags = feedback.byReportFlag;
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <StatGroup
          title="Runs"
          stats={[
            ['Total', runs.total],
            ['Scheduled', runs.scheduled],
            ['Started by a person', runs.manual],
            ['With errors', runs.withErrors],
            [
              'Last run',
              runs.lastStartedAt ? formatLocalDateTime(runs.lastStartedAt, timezone) : 'None',
            ],
          ]}
        />
        <StatGroup
          title="Listing checks"
          note="A home seen on several runs is counted each time."
          stats={[
            ['Fetched', runs.fetched],
            ['Unchanged', runs.skippedSeen],
            ['Evaluated', runs.extracted],
            ['Rejected by rules', runs.rejectedHardFilter],
            ['Rejected by AI review', runs.rejectedJudge],
            ['Saved', runs.saved],
          ]}
        />
        <StatGroup
          title="Homes"
          note="Current totals for the whole search."
          stats={[
            ['Different homes seen', listings.tracked],
            ['Needs Review', listings.tabCounts.needsReview],
            ['Interested', listings.tabCounts.interested],
            ['Applied / Waitlisted', listings.tabCounts.appliedWaitlisted],
            ['Passed', listings.tabCounts.passed],
          ]}
        />
        <StatGroup
          title="Responses"
          stats={[
            ['From the website', feedback.bySource.web],
            ['From email links', feedback.bySource.email_link],
            ['Problems reported', flags.listing_gone + flags.bad_data + flags.scam_suspected],
            ['Last daily email', digest.lastSentLocalDate ?? 'None sent'],
            ['People getting daily emails', digest.subscriberCount],
          ]}
        />
      </div>

      <div>
        <h3 className="text-xl font-bold text-stone-950">Why listings were rejected</h3>
        {runs.rejectionsByCode.length === 0 ? (
          <p className="mt-2 text-lg text-stone-800">No rejection reasons recorded.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-lg text-stone-950">
            {runs.rejectionsByCode.map(({ code, count }) => (
              <li key={code}>
                <strong>{count}</strong> · {rejectionLabel(code)}
              </li>
            ))}
          </ul>
        )}
        {runs.withoutBreakdown > 0 ? (
          <p className="mt-2 text-base text-stone-800">
            {runs.withoutBreakdown === 1
              ? '1 older run did not record reasons or AI review rejections.'
              : `${runs.withoutBreakdown} older runs did not record reasons or AI review rejections.`}
          </p>
        ) : null}
      </div>
    </>
  );
}
