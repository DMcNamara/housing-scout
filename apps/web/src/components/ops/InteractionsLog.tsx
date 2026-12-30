import { formatLocalDateTime, type OpsSummaryResponse } from '@housing-scout/shared';
import { useId } from 'react';
import { RATING_LABELS, REPORT_FLAG_LABELS } from './labels.js';
import { OpsTable } from './OpsTable.js';

export interface InteractionsLogProps {
  summary: OpsSummaryResponse | undefined;
  isError: boolean;
  timezone: string;
}

const COLUMNS = ['When', 'Person', 'From', 'Listing', 'Response', 'Comment'] as const;

export function InteractionsLog({ summary, isError, timezone }: InteractionsLogProps) {
  const captionId = useId();
  const period = summary?.window === 'all' ? 'all time' : 'last 30 days';
  const feedback = summary?.feedback;

  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-bold text-stone-950">Interactions</h2>
      {isError ? (
        <p role="alert" className="text-lg font-medium text-red-950">
          Interactions are unavailable right now. Please refresh the page to try again.
        </p>
      ) : !feedback ? (
        <p className="text-lg text-stone-800">Loading interactions…</p>
      ) : feedback.recent.length === 0 ? (
        <p className="rounded-2xl border-2 border-stone-300 bg-white p-6 text-lg text-stone-800">
          No ratings, comments, or reports yet ({period}).
        </p>
      ) : (
        <>
          {feedback.total > feedback.recent.length ? (
            <p className="text-lg text-stone-800">
              Showing the latest {feedback.recent.length} of {feedback.total}.
            </p>
          ) : null}
          <OpsTable
            captionId={captionId}
            caption={`Ratings, comments, and reports (${period})`}
            columns={COLUMNS}
          >
            {feedback.recent.map((item) => (
              <tr key={item.id}>
                <th scope="row" className="whitespace-nowrap px-4 py-3 font-semibold">
                  {formatLocalDateTime(item.createdAt, timezone)}
                </th>
                <td data-label="Person" className="px-4 py-3">
                  {item.userName ?? 'Former member'}
                </td>
                <td data-label="From" className="px-4 py-3">
                  {item.source === 'web' ? 'Website' : 'Email link'}
                </td>
                <td data-label="Listing" className="px-4 py-3">
                  {item.listingTitle}
                </td>
                <td data-label="Response" className="px-4 py-3">
                  {[
                    item.rating ? RATING_LABELS[item.rating] : null,
                    item.reportFlag ? REPORT_FLAG_LABELS[item.reportFlag] : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </td>
                <td data-label="Comment" className="whitespace-pre-wrap px-4 py-3">
                  {item.commentText || '—'}
                </td>
              </tr>
            ))}
          </OpsTable>
        </>
      )}
    </section>
  );
}
