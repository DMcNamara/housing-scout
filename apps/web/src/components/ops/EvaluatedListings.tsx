import {
  formatLocalDateTime,
  type IngestionSourceDetailDto,
  type ListSeenListingsQuery,
  type SeenListingDto,
} from '@housing-scout/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Fragment, useId, useState } from 'react';
import { listSeenListings } from '../../lib/api.js';
import { isSafeHttpsUrl } from '../../lib/safe-url.js';
import {
  groupExtractedFields,
  summarizeAccess,
  summarizeDeadline,
  summarizeEligibility,
  summarizeUnits,
} from './extracted-fields.js';
import { describeRejectReason, OUTCOME_LABELS } from './labels.js';
import { OpsTable } from './OpsTable.js';

type OutcomeFilter = NonNullable<ListSeenListingsQuery['outcome']>;

const OUTCOME_FILTERS: readonly OutcomeFilter[] = [
  'saved',
  'rejected_hard_filter',
  'rejected_judge',
  'merged',
];

const COLUMNS = [
  'Listing',
  'Source',
  'Outcome',
  'Rent and bedrooms',
  'AMI and age',
  'Elevator or stairs',
  'Deadline',
  'Last seen',
] as const;

const SELECT_CLASS =
  'tap-target mt-1 block max-w-full rounded-xl border-2 border-stone-700 bg-white px-4 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800';
const BUTTON_CLASS =
  'tap-target rounded-xl border-2 border-stone-700 bg-white px-4 py-2 text-base font-semibold text-stone-950 hover:bg-stone-100 disabled:opacity-60 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800';

export interface EvaluatedListingsProps {
  huntId: string;
  sources: IngestionSourceDetailDto[];
  timezone: string;
}

export function EvaluatedListings({ huntId, sources, timezone }: EvaluatedListingsProps) {
  const captionId = useId();
  const [outcome, setOutcome] = useState<OutcomeFilter | ''>('');
  const [sourceId, setSourceId] = useState('');

  const query = useInfiniteQuery({
    queryKey: ['hunt-seen-listings', huntId, outcome, sourceId],
    queryFn: ({ pageParam }) =>
      listSeenListings(huntId, {
        outcome: outcome || undefined,
        sourceId: sourceId || undefined,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-bold text-stone-950">Evaluated Listings</h2>
      <p className="text-lg text-stone-800">
        Compare what was read from each listing with the original page.
      </p>
      <div className="flex flex-wrap gap-4">
        <label className="min-w-0 max-w-full text-lg font-semibold text-stone-950">
          Outcome
          <select
            value={outcome}
            onChange={(event) => setOutcome(event.target.value as OutcomeFilter | '')}
            className={SELECT_CLASS}
          >
            <option value="">All outcomes</option>
            {OUTCOME_FILTERS.map((value) => (
              <option key={value} value={value}>
                {OUTCOME_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 max-w-full text-lg font-semibold text-stone-950">
          Source
          <select
            value={sourceId}
            onChange={(event) => setSourceId(event.target.value)}
            className={SELECT_CLASS}
          >
            <option value="">All sources</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {query.isLoading ? (
        <p className="text-lg text-stone-800">Loading evaluated listings…</p>
      ) : query.isError && items.length === 0 ? (
        <p role="alert" className="text-lg font-medium text-red-950">
          Evaluated listings are unavailable right now. Please refresh the page to try again.
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-2xl border-2 border-stone-300 bg-white p-6 text-lg text-stone-800">
          No listings match these choices.
        </p>
      ) : (
        <>
          <OpsTable
            captionId={captionId}
            caption="Listings checked, newest first"
            columns={COLUMNS}
          >
            {items.map((item) => (
              <ListingRows key={item.id} item={item} timezone={timezone} />
            ))}
          </OpsTable>
          {query.isFetchNextPageError ? (
            <p role="alert" className="text-lg font-medium text-red-950">
              Could not load more listings. Please try again.
            </p>
          ) : null}
          {query.hasNextPage ? (
            <button
              type="button"
              disabled={query.isFetchingNextPage}
              onClick={() => {
                void query.fetchNextPage();
              }}
              className={BUTTON_CLASS}
            >
              {query.isFetchingNextPage ? 'Loading…' : 'Show More Listings'}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="space-y-1">
      {lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static list; two units can read identically
        <li key={index}>{line}</li>
      ))}
    </ul>
  );
}

function ListingRows({ item, timezone }: { item: SeenListingDto; timezone: string }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const title = item.title ?? 'Title not recorded';
  const { extractedFeatures: features } = item;
  const reason = item.outcome === 'merged' ? null : describeRejectReason(item.rejectReason);
  const missing = item.outcome === 'merged' ? '—' : 'Not recorded';

  return (
    <Fragment>
      <tr>
        <th scope="row" className="min-w-48 px-4 py-3 font-semibold">
          {isSafeHttpsUrl(item.url) ? (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-950 underline underline-offset-4"
            >
              {title}
            </a>
          ) : (
            title
          )}
        </th>
        <td data-label="Source" className="px-4 py-3">
          {item.sourceLabel}
        </td>
        <td data-label="Outcome" className="min-w-48 px-4 py-3">
          <strong>{OUTCOME_LABELS[item.outcome]}</strong>
          {item.judgeScore !== null ? <div>Score {item.judgeScore} of 100</div> : null}
          {reason ? <div>{reason}</div> : null}
          {features ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? detailsId : undefined}
              aria-label={`${open ? 'Hide Details' : 'Check Details'} for ${title}`}
              onClick={() => setOpen(!open)}
              className={`mt-2 ${BUTTON_CLASS}`}
            >
              {open ? 'Hide Details' : 'Check Details'}
            </button>
          ) : item.outcome === 'merged' ? null : (
            <div>Details not recorded</div>
          )}
        </td>
        <td data-label="Rent and bedrooms" className="min-w-40 px-4 py-3">
          {features ? <Lines lines={summarizeUnits(features)} /> : missing}
        </td>
        <td data-label="AMI and age" className="px-4 py-3">
          {features ? <Lines lines={summarizeEligibility(features)} /> : missing}
        </td>
        <td data-label="Elevator or stairs" className="px-4 py-3">
          {features ? <Lines lines={summarizeAccess(features)} /> : missing}
        </td>
        <td data-label="Deadline" className="whitespace-nowrap px-4 py-3">
          {features ? summarizeDeadline(features) : missing}
        </td>
        <td data-label="Last seen" className="px-4 py-3">
          {formatLocalDateTime(item.lastSeenAt, timezone)}
        </td>
      </tr>
      {features && open ? (
        <tr id={detailsId}>
          <td colSpan={COLUMNS.length} className="bg-stone-50 px-4 py-4">
            <ListingDetails item={item} features={features} />
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

function ListingDetails({
  item,
  features,
}: {
  item: SeenListingDto;
  features: NonNullable<SeenListingDto['extractedFeatures']>;
}) {
  return (
    <div className="ops-table-details space-y-5">
      {item.judgeSummary ? (
        <p className="text-lg">
          <strong>AI review:</strong> {item.judgeSummary}
        </p>
      ) : null}
      {features.scamOrDuplicateRedFlags.length > 0 ? (
        <div className="text-lg">
          <strong>Warning signs found:</strong>
          <Lines lines={features.scamOrDuplicateRedFlags} />
        </div>
      ) : null}
      {groupExtractedFields(features).map((group) => (
        <div key={group.key}>
          <h3 className="text-lg font-bold">{group.heading}</h3>
          <dl className="mt-2 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {group.rows.map((field) => (
              <div key={field.key} className="rounded-xl border-2 border-stone-200 bg-white p-3">
                <dt className="font-semibold">{field.label}</dt>
                <dd>
                  <span className="text-lg font-bold">{field.value}</span>
                  <span className="block">Confidence: {field.confidence}</span>
                  {field.quote ? <q className="block break-words">{field.quote}</q> : null}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
