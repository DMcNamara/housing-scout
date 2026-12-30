import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { AddListingForm } from '../components/AddListingForm.js';
import { fetchHuntDetail } from '../lib/api.js';

export interface AddListingPageProps {
  huntId: string;
}

export function AddListingPage({ huntId }: AddListingPageProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const detailQuery = useQuery({
    queryKey: ['hunt', huntId],
    queryFn: () => fetchHuntDetail(huntId),
  });

  useEffect(() => {
    const name = detailQuery.data?.hunt.name;
    document.title = name
      ? `Add a Listing — ${name} | Housing Scout`
      : 'Add a Listing | Housing Scout';
  }, [detailQuery.data?.hunt.name]);

  if (detailQuery.isLoading) {
    return <p className="text-lg text-stone-800">Loading housing search…</p>;
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div role="alert" className="rounded-2xl border-2 border-red-800 bg-red-50 p-6 text-red-950">
        <h1 className="text-2xl font-bold">Housing search not found</h1>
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
  const canEdit = hunt.role === 'owner' || hunt.role === 'editor';

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-stone-950">Add a Listing</h1>
          <p className="mt-1 text-lg text-stone-800">For: {hunt.name}</p>
        </div>
        <Link
          to="/hunts/$huntId"
          params={{ huntId }}
          className="tap-target inline-flex items-center rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100"
        >
          Back to Feed
        </Link>
      </div>

      {!canEdit ? (
        <div
          role="alert"
          className="rounded-2xl border-2 border-amber-900 bg-amber-50 p-6 text-amber-950"
        >
          <h2 className="text-xl font-bold">View-only access</h2>
          <p className="mt-2 text-lg">
            Ask the search owner to give you Editor access if you would like to add new listings.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border-2 border-stone-300 bg-white p-6">
          <AddListingForm
            huntId={huntId}
            onPersisted={() => {
              void queryClient.invalidateQueries({ queryKey: ['hunt-listings', huntId] });
              void navigate({ to: '/hunts/$huntId', params: { huntId } });
            }}
          />
        </div>
      )}
    </div>
  );
}
