import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect } from 'react';
import { listHunts } from '../lib/api.js';

const ROLE_LABELS = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
} as const;

export function HuntsListPage() {
  useEffect(() => {
    document.title = 'Your Housing Searches | Housing Scout';
  }, []);

  const huntsQuery = useQuery({
    queryKey: ['hunts'],
    queryFn: listHunts,
  });

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-stone-950">
            Your Housing Searches
          </h1>
          <p className="mt-2 max-w-[60ch] text-lg text-stone-900">
            Affordable rental apartments, senior lotteries, and open waitlists organized in plain
            English.
          </p>
        </div>

        <Link
          to="/hunts/new"
          className="tap-target inline-flex items-center justify-center rounded-xl bg-blue-900 px-6 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
        >
          Start a New Housing Search
        </Link>
      </div>

      {huntsQuery.isLoading ? (
        <p className="text-lg text-stone-800">Loading your housing searches…</p>
      ) : huntsQuery.isError ? (
        <div
          role="alert"
          className="rounded-2xl border-2 border-red-800 bg-red-50 p-6 text-lg font-medium text-red-950"
        >
          We could not load your housing searches. Please refresh the page and try again.
        </div>
      ) : huntsQuery.data && huntsQuery.data.hunts.length === 0 ? (
        <section className="rounded-2xl border-2 border-stone-300 bg-white p-8">
          <h2 className="text-2xl font-bold text-stone-950">No housing searches yet</h2>
          <p className="mt-3 max-w-[60ch] text-lg text-stone-900">
            Answer a few plain-English questions about location, monthly rent, stairs, and comfort
            preferences. It takes about 3 minutes.
          </p>
          <Link
            to="/hunts/new"
            className="tap-target mt-6 inline-flex items-center justify-center rounded-xl bg-blue-900 px-6 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          >
            Set Up My First Search
          </Link>
        </section>
      ) : (
        <ul className="space-y-4">
          {huntsQuery.data?.hunts.map((hunt) => (
            <li key={hunt.id} className="rounded-2xl border-2 border-stone-300 bg-white p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-2xl font-bold text-stone-950">{hunt.name}</h2>
                    <span className="rounded-full border-2 border-stone-700 bg-stone-50 px-3 py-0.5 text-base font-semibold text-stone-900">
                      {ROLE_LABELS[hunt.role]}
                    </span>
                  </div>
                  <p className="mt-2 text-lg text-stone-800">
                    {hunt.matchCounts.needsReview} waiting for review · {hunt.matchCounts.strong}{' '}
                    strong matches · {hunt.matchCounts.possible} possible matches
                  </p>
                  <p className="mt-1 text-base text-stone-700">
                    Daily email window starts at {hunt.digestTimeLocal} ({hunt.timezone})
                  </p>
                </div>

                <div className="flex flex-wrap gap-3">
                  <Link
                    to="/hunts/$huntId"
                    params={{ huntId: hunt.id }}
                    className="tap-target inline-flex items-center rounded-xl bg-blue-900 px-5 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                  >
                    Open Search
                  </Link>
                  <Link
                    to="/hunts/$huntId/preferences"
                    params={{ huntId: hunt.id }}
                    className="tap-target inline-flex items-center rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                  >
                    Preferences & People
                  </Link>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
