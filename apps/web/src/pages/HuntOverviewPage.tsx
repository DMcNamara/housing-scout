import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { fetchHuntDetail, updateHuntMember } from '../lib/api.js';

export interface HuntOverviewPageProps {
  huntId: string;
  currentUserId: string;
}

export function HuntOverviewPage({ huntId, currentUserId }: HuntOverviewPageProps) {
  const queryClient = useQueryClient();
  const [savingDigest, setSavingDigest] = useState(false);
  const [digestFeedback, setDigestFeedback] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['hunt', huntId],
    queryFn: () => fetchHuntDetail(huntId),
  });

  useEffect(() => {
    const name = detailQuery.data?.hunt.name;
    document.title = name ? `${name} | Housing Scout` : 'Housing Search | Housing Scout';
  }, [detailQuery.data?.hunt.name]);

  if (detailQuery.isLoading) {
    return <p className="text-lg text-stone-800">Loading housing search…</p>;
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div role="alert" className="rounded-2xl border-2 border-red-800 bg-red-50 p-6 text-red-950">
        <h1 className="text-2xl font-bold">Housing search not found</h1>
        <p className="mt-2 text-lg">
          You may not have access to this search, or the link may be out of date.
        </p>
        <Link
          to="/"
          className="tap-target mt-4 inline-flex items-center rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950"
        >
          Back to Your Searches
        </Link>
      </div>
    );
  }

  const { hunt, members, sources } = detailQuery.data;
  const myMember = members.find((m) => m.userId === currentUserId);

  async function toggleMyDigest(checked: boolean) {
    if (!myMember) return;
    setSavingDigest(true);
    setDigestFeedback(null);
    try {
      await updateHuntMember(huntId, myMember.id, { digestSubscribed: checked });
      setDigestFeedback(
        checked ? 'Daily emails are now turned on for you.' : 'Daily emails are paused for you.',
      );
      await queryClient.invalidateQueries({ queryKey: ['hunt', huntId] });
    } catch (err) {
      setDigestFeedback(err instanceof Error ? err.message : 'Unable to update email preference.');
    } finally {
      setSavingDigest(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-stone-950">{hunt.name}</h1>
          <p className="mt-2 text-lg text-stone-800">
            Your role: <strong className="capitalize">{hunt.role}</strong> · Daily email window:{' '}
            <strong>{hunt.digestTimeLocal}</strong> ({hunt.timezone})
          </p>
        </div>

        <Link
          to="/hunts/$huntId/preferences"
          params={{ huntId }}
          className="tap-target inline-flex items-center rounded-xl bg-blue-900 px-6 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
        >
          Preferences & Collaborators
        </Link>
      </div>

      <section className="rounded-2xl border-2 border-blue-900 bg-blue-50/50 p-6">
        <h2 className="text-2xl font-bold text-stone-950">Plain-English Summary</h2>
        <p className="mt-3 max-w-[65ch] text-lg leading-relaxed text-stone-950">
          {hunt.preferencesDoc.narrativeSummary}
        </p>
      </section>

      {myMember ? (
        <section className="rounded-2xl border-2 border-stone-300 bg-white p-6">
          <h2 className="text-xl font-bold text-stone-950">Your Daily Email Preference</h2>
          <div className="mt-3 flex items-center gap-3">
            <input
              id="overview-my-digest"
              type="checkbox"
              checked={myMember.digestSubscribed}
              disabled={savingDigest}
              onChange={(e) => {
                void toggleMyDigest(e.target.checked);
              }}
              className="h-6 w-6 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
            <label htmlFor="overview-my-digest" className="text-lg font-medium text-stone-950">
              Send me daily apartment matches for this search
            </label>
          </div>
          {digestFeedback ? (
            <p role="status" className="mt-2 text-base font-medium text-emerald-950">
              {digestFeedback}
            </p>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-2xl border-2 border-stone-300 bg-white p-6">
        <h2 className="text-xl font-bold text-stone-950">Connected Sources</h2>
        <ul className="mt-3 space-y-2 text-lg text-stone-900">
          {sources.map((source) => (
            <li key={source.id} className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{source.label}</span>
              <span className="text-base text-stone-700">
                ({source.enabled ? 'Enabled' : 'Paused'})
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border-2 border-stone-300 bg-white p-6">
        <h2 className="text-xl font-bold text-stone-950">Listing Feed</h2>
        <p className="mt-2 text-lg text-stone-800">
          Your ranked apartment feed and manual URL/paste submission tools arrive in Milestone 5.
          Your search criteria, preferences, and collaborators are saved and ready.
        </p>
      </section>
    </div>
  );
}
