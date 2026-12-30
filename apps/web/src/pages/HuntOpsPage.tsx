import {
  type AdapterType,
  formatLocalDateTime,
  type IngestionLastStatus,
  type IngestionSourceDetailDto,
} from '@housing-scout/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import {
  ApiError,
  fetchHuntDetail,
  listHuntRuns,
  listHuntSources,
  triggerHuntRun,
  updateHuntSource,
} from '../lib/api.js';

export interface HuntOpsPageProps {
  huntId: string;
}

const ADAPTER_LABELS: Record<AdapterType, string> = {
  lihp: 'Long Island Housing Partnership (LIHP)',
  manual: 'Manual Paste & URL Submissions',
  inbound_email: 'Forwarded Email Alerts (v1.1)',
  nys_housing: 'NY Housing Search (v1.1)',
  nyc_housing_connect: 'NYC Housing Connect (v1.1)',
  housing_navigator_ma: 'Housing Navigator MA (v1.1)',
};

const RUNNABLE_SCHEDULED_ADAPTERS: ReadonlySet<AdapterType> = new Set(['lihp']);

const SOURCE_STATUS_DISPLAY: Record<
  IngestionLastStatus | 'never',
  { label: string; className: string }
> = {
  ok: {
    label: 'Healthy',
    className: 'border-emerald-900 bg-emerald-50 text-emerald-950',
  },
  partial: {
    label: 'Partial',
    className: 'border-amber-900 bg-amber-50 text-amber-950',
  },
  error: {
    label: 'Error',
    className: 'border-red-900 bg-red-50 text-red-950',
  },
  never: {
    label: 'Not Run Yet',
    className: 'border-stone-500 bg-stone-100 text-stone-900',
  },
};

function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return 'Running…';
  if (durationMs < 1000) return `${durationMs} ms`;
  const seconds = (durationMs / 1000).toFixed(1);
  return `${seconds} s`;
}

function formatUsd(amount: number): string {
  return `$${amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2)}`;
}

export function HuntOpsPage({ huntId }: HuntOpsPageProps) {
  const queryClient = useQueryClient();
  const runsCaptionId = useId();

  const [runningNow, setRunningNow] = useState(false);
  const [runNotice, setRunNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [togglingSourceId, setTogglingSourceId] = useState<string | null>(null);
  const [sourceNotice, setSourceNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const detailQuery = useQuery({
    queryKey: ['hunt', huntId],
    queryFn: () => fetchHuntDetail(huntId),
  });

  const isOwner = detailQuery.data?.hunt.role === 'owner';

  const sourcesQuery = useQuery({
    queryKey: ['hunt-sources', huntId],
    queryFn: () => listHuntSources(huntId),
    enabled: isOwner,
  });

  const runsQuery = useQuery({
    queryKey: ['hunt-runs', huntId],
    queryFn: () => listHuntRuns(huntId, 25),
    enabled: isOwner,
  });

  useEffect(() => {
    const name = detailQuery.data?.hunt.name;
    document.title = name
      ? `Sources & Runs — ${name} | Housing Scout`
      : 'Sources & Runs | Housing Scout';
  }, [detailQuery.data?.hunt.name]);

  async function invalidateOpsQueries() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['hunt-sources', huntId] }),
      queryClient.invalidateQueries({ queryKey: ['hunt-runs', huntId] }),
      queryClient.invalidateQueries({ queryKey: ['hunt-listings', huntId] }),
      queryClient.invalidateQueries({ queryKey: ['hunt', huntId] }),
    ]);
  }

  async function handleRunNow() {
    setRunningNow(true);
    setRunNotice(null);
    try {
      const result = await triggerHuntRun(huntId);
      const { stats, errors } = result.run;
      const summary = `Checked ${stats.fetched} listing${stats.fetched === 1 ? '' : 's'}, skipped ${stats.skippedSeen} unchanged, saved ${stats.persistedStrong} strong and ${stats.persistedPossible} possible match${stats.persistedPossible === 1 ? '' : 'es'}.`;
      setRunNotice({
        kind: errors.length > 0 ? 'error' : 'success',
        text:
          errors.length > 0
            ? `${summary} (${errors.length} issue${errors.length === 1 ? '' : 's'} logged below.)`
            : summary,
      });
      await invalidateOpsQueries();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setRunNotice({
          kind: 'error',
          text: 'A source check is already running for this search. Please wait a moment and refresh.',
        });
      } else {
        setRunNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Unable to start a source check right now.',
        });
      }
    } finally {
      setRunningNow(false);
    }
  }

  async function handleToggleSource(source: IngestionSourceDetailDto) {
    setTogglingSourceId(source.id);
    setSourceNotice(null);
    try {
      await updateHuntSource(huntId, source.id, { enabled: !source.enabled });
      setSourceNotice({
        kind: 'success',
        text: !source.enabled
          ? `Enabled "${source.label}".`
          : `Paused "${source.label}". Future automatic checks will skip it.`,
      });
      await invalidateOpsQueries();
    } catch (err) {
      setSourceNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update that source.',
      });
    } finally {
      setTogglingSourceId(null);
    }
  }

  if (detailQuery.isLoading) {
    return <p className="text-lg text-stone-800">Loading sources and run history…</p>;
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div role="alert" className="rounded-2xl border-2 border-red-800 bg-red-50 p-6 text-red-950">
        <h1 className="text-2xl font-bold">Housing search not found</h1>
        <p className="mt-2 text-lg">You do not have access to this housing search.</p>
        <Link
          to="/"
          className="tap-target mt-4 inline-flex items-center rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950"
        >
          Back to Your Searches
        </Link>
      </div>
    );
  }

  const { hunt } = detailQuery.data;

  if (!isOwner) {
    return (
      <div className="space-y-4 rounded-2xl border-2 border-stone-300 bg-white p-6">
        <h1 className="text-2xl font-bold text-stone-950">Owner access required</h1>
        <p className="text-lg text-stone-800">
          Only the search owner can manage sources and pipeline runs.
        </p>
        <Link
          to="/hunts/$huntId"
          params={{ huntId }}
          className="tap-target inline-flex items-center rounded-xl bg-blue-900 px-5 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
        >
          Back to {hunt.name}
        </Link>
      </div>
    );
  }

  const sources = sourcesQuery.data?.sources ?? [];
  const runs = runsQuery.data?.runs ?? [];
  const budget = runsQuery.data?.monthlyBudget;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            to="/hunts/$huntId"
            params={{ huntId }}
            className="text-lg font-semibold text-blue-950 underline underline-offset-4 hover:text-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          >
            Back to {hunt.name}
          </Link>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-stone-950">
            Sources & Pipeline Runs
          </h1>
          <p className="mt-1 text-lg text-stone-800">
            Manage where Housing Scout checks for listings, see recent runs, and monitor monthly AI
            review costs.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void handleRunNow();
          }}
          disabled={runningNow}
          className="tap-target inline-flex items-center rounded-xl bg-emerald-900 px-6 py-3 text-lg font-bold text-white hover:bg-emerald-800 disabled:opacity-60 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-emerald-900"
        >
          {runningNow ? 'Checking Sources…' : 'Run Sources Now'}
        </button>
      </div>

      {runNotice ? (
        <div
          role={runNotice.kind === 'error' ? 'alert' : 'status'}
          className={`rounded-xl border-2 p-4 text-lg font-medium ${
            runNotice.kind === 'error'
              ? 'border-red-900 bg-red-50 text-red-950'
              : 'border-emerald-900 bg-emerald-50 text-emerald-950'
          }`}
        >
          {runNotice.text}
        </div>
      ) : null}

      {/* Monthly AI Spend */}
      <section className="rounded-2xl border-2 border-stone-300 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-bold text-stone-950">Monthly AI Spend</h2>
          {budget ? (
            <span
              className={`rounded-full border-2 px-4 py-1 text-base font-bold ${
                budget.allowed
                  ? 'border-emerald-900 bg-emerald-50 text-emerald-950'
                  : 'border-red-900 bg-red-50 text-red-950'
              }`}
            >
              {budget.allowed ? 'Within Budget' : 'Budget Limit Reached'}
            </span>
          ) : null}
        </div>

        {runsQuery.isLoading ? (
          <p className="mt-3 text-lg text-stone-800">Loading monthly spend…</p>
        ) : budget ? (
          <dl className="mt-4 grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border-2 border-stone-200 bg-stone-50 p-4">
              <dt className="text-base font-semibold text-stone-800">Estimated Spent</dt>
              <dd className="mt-1 text-2xl font-bold text-stone-950">
                {formatUsd(budget.spentUsd)}
              </dd>
            </div>
            <div className="rounded-xl border-2 border-stone-200 bg-stone-50 p-4">
              <dt className="text-base font-semibold text-stone-800">Monthly Limit</dt>
              <dd className="mt-1 text-2xl font-bold text-stone-950">
                {formatUsd(budget.budgetUsd)}
              </dd>
            </div>
            <div className="rounded-xl border-2 border-stone-200 bg-stone-50 p-4">
              <dt className="text-base font-semibold text-stone-800">Remaining</dt>
              <dd className="mt-1 text-2xl font-bold text-stone-950">
                {formatUsd(budget.remainingUsd)}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-3 text-lg text-stone-800">Spend summary is unavailable right now.</p>
        )}
      </section>

      {/* Listing Sources */}
      <section className="space-y-4">
        <h2 className="text-2xl font-bold text-stone-950">Listing Sources</h2>

        {sourceNotice ? (
          <div
            role={sourceNotice.kind === 'error' ? 'alert' : 'status'}
            className={`rounded-xl border-2 p-4 text-lg font-medium ${
              sourceNotice.kind === 'error'
                ? 'border-red-900 bg-red-50 text-red-950'
                : 'border-emerald-900 bg-emerald-50 text-emerald-950'
            }`}
          >
            {sourceNotice.text}
          </div>
        ) : null}

        {sourcesQuery.isLoading ? (
          <p className="text-lg text-stone-800">Loading listing sources…</p>
        ) : sources.length === 0 ? (
          <p className="rounded-2xl border-2 border-stone-300 bg-white p-6 text-lg text-stone-800">
            No listing sources are configured yet.
          </p>
        ) : (
          <ul className="space-y-4">
            {sources.map((source) => {
              const isManual = source.adapterType === 'manual';
              const isRunnableScheduled = RUNNABLE_SCHEDULED_ADAPTERS.has(source.adapterType);
              const statusInfo = SOURCE_STATUS_DISPLAY[source.lastStatus ?? 'never'];
              return (
                <li key={source.id} className="rounded-2xl border-2 border-stone-300 bg-white p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-3">
                        <h3 className="text-xl font-bold text-stone-950">{source.label}</h3>
                        {isManual ? (
                          <span className="rounded-full border-2 border-stone-500 bg-stone-100 px-3 py-0.5 text-base font-bold text-stone-900">
                            Manual On-Demand
                          </span>
                        ) : !isRunnableScheduled ? (
                          <span className="rounded-full border-2 border-amber-900 bg-amber-50 px-3 py-0.5 text-base font-bold text-amber-950">
                            Coming in v1.1
                          </span>
                        ) : (
                          <span
                            className={`rounded-full border-2 px-3 py-0.5 text-base font-bold ${statusInfo.className}`}
                          >
                            {statusInfo.label}
                          </span>
                        )}
                        {!isManual && !source.enabled ? (
                          <span className="rounded-full border-2 border-stone-500 bg-stone-200 px-3 py-0.5 text-base font-bold text-stone-900">
                            Paused
                          </span>
                        ) : null}
                      </div>
                      <p className="text-lg text-stone-800">
                        Type: <strong>{ADAPTER_LABELS[source.adapterType]}</strong>
                      </p>
                      {isManual ? (
                        <p className="text-base text-stone-800">
                          Runs when you paste a listing or link from Add a Listing.
                        </p>
                      ) : (
                        <p className="text-base text-stone-800">
                          Last checked:{' '}
                          <strong>
                            {source.lastRunAt
                              ? formatLocalDateTime(source.lastRunAt, hunt.timezone)
                              : 'Never'}
                          </strong>
                        </p>
                      )}
                      {source.lastError ? (
                        <p
                          role="alert"
                          className="mt-2 rounded-xl border-2 border-red-900 bg-red-50 px-4 py-2 text-base font-medium text-red-950"
                        >
                          Last error: {source.lastError}
                        </p>
                      ) : null}
                    </div>

                    {isRunnableScheduled ? (
                      <button
                        type="button"
                        disabled={togglingSourceId === source.id}
                        onClick={() => {
                          void handleToggleSource(source);
                        }}
                        className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-2 text-lg font-semibold text-stone-950 hover:bg-stone-100 disabled:opacity-60 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                      >
                        {source.enabled ? 'Pause Source' : 'Enable Source'}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Recent Pipeline Runs */}
      <section className="space-y-4">
        <h2 className="text-2xl font-bold text-stone-950">Recent Pipeline Runs</h2>

        {runsQuery.isLoading ? (
          <p className="text-lg text-stone-800">Loading recent runs…</p>
        ) : runs.length === 0 ? (
          <p className="rounded-2xl border-2 border-stone-300 bg-white p-6 text-lg text-stone-800">
            No pipeline runs recorded yet. Select <strong>Run Sources Now</strong> to check your
            sources.
          </p>
        ) : (
          <section
            // biome-ignore lint/a11y/noNoninteractiveTabindex: WCAG scrollable-region keyboard access per responsive-table guidance
            tabIndex={0}
            aria-labelledby={runsCaptionId}
            className="ops-table-wrapper rounded-2xl border-2 border-stone-300 bg-white"
          >
            <table className="ops-table text-left text-base text-stone-950">
              <caption
                id={runsCaptionId}
                className="border-b-2 border-stone-200 bg-stone-50 px-4 py-3 text-left text-lg font-bold text-stone-950"
              >
                Pipeline runs for {hunt.name} ({hunt.timezone})
              </caption>
              <thead className="bg-stone-100 text-stone-950">
                <tr>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Started
                  </th>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Trigger
                  </th>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Duration
                  </th>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Fetched / Skipped
                  </th>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Matches (Strong / Possible)
                  </th>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Tokens & Cost
                  </th>
                  <th scope="col" className="border-b-2 border-stone-300 px-4 py-3 font-bold">
                    Errors
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const totalTokens = run.tokenUsage.promptTokens + run.tokenUsage.completionTokens;
                  return (
                    <tr key={run.id} className="border-b border-stone-200 last:border-b-0">
                      <th scope="row" className="whitespace-nowrap px-4 py-3 font-semibold">
                        {formatLocalDateTime(run.startedAt, hunt.timezone)}
                      </th>
                      <td data-label="Trigger" className="px-4 py-3 capitalize">
                        {run.trigger}
                      </td>
                      <td data-label="Duration" className="whitespace-nowrap px-4 py-3">
                        {formatDuration(run.durationMs)}
                      </td>
                      <td data-label="Fetched / Skipped" className="whitespace-nowrap px-4 py-3">
                        {run.stats.fetched} fetched · {run.stats.skippedSeen} unchanged
                      </td>
                      <td
                        data-label="Matches (Strong / Possible)"
                        className="whitespace-nowrap px-4 py-3"
                      >
                        {run.stats.persistedStrong} strong · {run.stats.persistedPossible} possible
                      </td>
                      <td data-label="Tokens & Cost" className="whitespace-nowrap px-4 py-3">
                        {totalTokens.toLocaleString('en-US')} tokens ·{' '}
                        {formatUsd(run.tokenUsage.estimatedCostUsd)}
                      </td>
                      <td data-label="Errors" className="px-4 py-3">
                        {run.errors.length === 0 ? (
                          <span className="font-medium text-emerald-950">None</span>
                        ) : (
                          <details>
                            <summary className="cursor-pointer font-bold text-red-950 underline">
                              {run.errors.length} error{run.errors.length === 1 ? '' : 's'}
                            </summary>
                            <ul className="mt-2 space-y-1 text-sm text-red-950">
                              {run.errors.map((err) => (
                                <li
                                  key={`${run.id}-${err.sourceId ?? 'src'}-${err.externalId ?? 'ext'}-${err.stage}-${err.code}-${err.message}`}
                                >
                                  <strong>{err.code}</strong>: {err.message}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        )}
      </section>
    </div>
  );
}
