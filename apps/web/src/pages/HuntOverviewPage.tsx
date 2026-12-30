import type {
  ApplicationStatus,
  FeedbackRating,
  FeedbackReportFlag,
  JudgeTier,
  ListingCardDto,
  ListingTabCounts,
  ListingTriageTab,
} from '@housing-scout/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { AddListingDrawer } from '../components/AddListingDrawer.js';
import { ListingCard } from '../components/ListingCard.js';
import {
  fetchHuntDetail,
  listHuntListings,
  submitListingFeedback,
  updateHuntMember,
  updateListingStatus,
} from '../lib/api.js';

export interface HuntOverviewPageProps {
  huntId: string;
  currentUserId: string;
}

const TABS: ReadonlyArray<{
  id: ListingTriageTab;
  label: string;
  countKey: keyof ListingTabCounts;
  emptyTitle: string;
  emptyBody: string;
}> = [
  {
    id: 'needs_review',
    label: 'Needs Review',
    countKey: 'needsReview',
    emptyTitle: 'No new listings waiting for review',
    emptyBody:
      'Add a listing by pasting its text or link, and it will appear here with a plain-English summary.',
  },
  {
    id: 'interested',
    label: 'Interested',
    countKey: 'interested',
    emptyTitle: 'No saved favorites yet',
    emptyBody:
      'Tap Interested or Maybe on any listing in Needs Review to keep it here for follow-up.',
  },
  {
    id: 'applied_waitlisted',
    label: 'Applied / Waitlisted',
    countKey: 'appliedWaitlisted',
    emptyTitle: 'No applications or waitlists tracked yet',
    emptyBody:
      'When you apply or join a waitlist, mark the listing here so upcoming deadlines stay pinned at the top.',
  },
  {
    id: 'passed',
    label: 'Passed',
    countKey: 'passed',
    emptyTitle: 'No passed or reported listings',
    emptyBody: 'Listings marked Not a Fit or reported unavailable will move here.',
  },
];

const EMPTY_COUNTS: ListingTabCounts = {
  needsReview: 0,
  interested: 0,
  appliedWaitlisted: 0,
  passed: 0,
};

export function HuntOverviewPage({ huntId, currentUserId }: HuntOverviewPageProps) {
  const queryClient = useQueryClient();
  const baseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [activeTab, setActiveTab] = useState<ListingTriageTab>('needs_review');
  const [tierFilter, setTierFilter] = useState<JudgeTier | 'all'>('all');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [savingDigest, setSavingDigest] = useState(false);
  const [digestFeedback, setDigestFeedback] = useState<string | null>(null);
  const [feedNotice, setFeedNotice] = useState<string | null>(null);

  const [extraState, setExtraState] = useState<{
    key: string;
    items: ListingCardDto[];
    cursor: string | null;
  }>({ key: '', items: [], cursor: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailedKey, setLoadMoreFailedKey] = useState<string | null>(null);

  const feedQueryKey = `${huntId}:${activeTab}:${tierFilter}`;
  const extraPages = extraState.key === feedQueryKey ? extraState.items : [];
  const extraCursor = extraState.key === feedQueryKey ? extraState.cursor : null;

  const detailQuery = useQuery({
    queryKey: ['hunt', huntId],
    queryFn: () => fetchHuntDetail(huntId),
  });

  const listingsQuery = useQuery({
    queryKey: ['hunt-listings', huntId, activeTab, tierFilter],
    queryFn: () =>
      listHuntListings(huntId, {
        tab: activeTab,
        ...(tierFilter !== 'all' ? { tier: tierFilter } : {}),
        limit: 20,
      }),
    enabled: Boolean(detailQuery.data),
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
  const canEdit = hunt.role === 'owner' || hunt.role === 'editor';

  const firstPageItems = listingsQuery.data?.listings ?? [];
  const displayedIds = new Set(firstPageItems.map((l) => l.id));
  const combinedListings = [
    ...firstPageItems,
    ...extraPages.filter((l) => !displayedIds.has(l.id)),
  ];
  const currentNextCursor =
    extraCursor !== null ? extraCursor : (listingsQuery.data?.nextCursor ?? null);
  const tabCounts = listingsQuery.data?.tabCounts ?? EMPTY_COUNTS;
  const activeTabMeta = TABS.find((t) => t.id === activeTab) ?? {
    id: 'needs_review' as const,
    label: 'Needs Review',
    countKey: 'needsReview' as const,
    emptyTitle: 'No new listings waiting for review',
    emptyBody:
      'Add a listing by pasting its text or link, and it will appear here with a plain-English summary.',
  };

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

  async function invalidateFeed() {
    setExtraState({ key: feedQueryKey, items: [], cursor: null });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['hunt-listings', huntId] }),
      queryClient.invalidateQueries({ queryKey: ['hunts'] }),
    ]);
  }

  async function handleSubmitFeedback(
    listingId: string,
    payload: {
      rating?: FeedbackRating | null;
      reportFlag?: FeedbackReportFlag | null;
      commentText?: string | null;
    },
  ) {
    const res = await submitListingFeedback(huntId, listingId, payload);
    setFeedNotice(`Updated "${res.listing.title}".`);
    await invalidateFeed();
  }

  async function handleUpdateStatus(listingId: string, applicationStatus: ApplicationStatus) {
    const res = await updateListingStatus(huntId, listingId, { applicationStatus });
    setFeedNotice(`Moved "${res.listing.title}" to ${applicationStatus.replace('_', ' ')}.`);
    await invalidateFeed();
  }

  async function handleLoadMore() {
    if (!currentNextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreFailedKey(null);
    try {
      const nextPage = await listHuntListings(huntId, {
        tab: activeTab,
        ...(tierFilter !== 'all' ? { tier: tierFilter } : {}),
        cursor: currentNextCursor,
        limit: 20,
      });
      setExtraState((prev) => ({
        key: feedQueryKey,
        items:
          prev.key === feedQueryKey
            ? [...prev.items, ...nextPage.listings]
            : [...nextPage.listings],
        cursor: nextPage.nextCursor ?? '',
      }));
    } catch {
      setLoadMoreFailedKey(feedQueryKey);
    } finally {
      setLoadingMore(false);
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + TABS.length) % TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = TABS.length - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      const targetTab = TABS[nextIndex];
      if (targetTab) {
        setActiveTab(targetTab.id);
        tabRefs.current[nextIndex]?.focus();
      }
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-stone-950">{hunt.name}</h1>
          <p className="mt-2 text-lg text-stone-800">
            Your role: <strong className="capitalize">{hunt.role}</strong> · Daily email window:{' '}
            <strong>{hunt.digestTimeLocal}</strong> ({hunt.timezone})
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          {canEdit ? (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="tap-target inline-flex items-center rounded-xl bg-emerald-900 px-6 py-3 text-lg font-bold text-white hover:bg-emerald-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-emerald-900"
            >
              Add a Listing
            </button>
          ) : null}

          <Link
            to="/hunts/$huntId/preferences"
            params={{ huntId }}
            className="tap-target inline-flex items-center rounded-xl bg-blue-900 px-6 py-3 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          >
            Preferences & Collaborators
          </Link>

          {hunt.role === 'owner' ? (
            <Link
              to="/hunts/$huntId/ops"
              params={{ huntId }}
              className="tap-target inline-flex items-center rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              Sources & Runs
            </Link>
          ) : null}
        </div>
      </div>

      {/* Compact Collapsible Search Details (preserves M3 controls without crowding feed) */}
      <details className="rounded-2xl border-2 border-stone-300 bg-white p-5">
        <summary className="tap-target cursor-pointer text-xl font-bold text-stone-950">
          Search Summary, Email Settings & Sources
        </summary>
        <div className="mt-4 space-y-5 border-t-2 border-stone-200 pt-4">
          <section>
            <h2 className="text-xl font-bold text-stone-950">Plain-English Summary</h2>
            <p className="mt-2 max-w-[65ch] text-lg leading-relaxed text-stone-950">
              {hunt.preferencesDoc.narrativeSummary}
            </p>
          </section>

          {myMember ? (
            <section>
              <h2 className="text-xl font-bold text-stone-950">Your Daily Email Preference</h2>
              <div className="mt-2 flex items-center gap-3">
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

          <section>
            <h2 className="text-xl font-bold text-stone-950">Connected Sources</h2>
            <ul className="mt-2 space-y-1 text-lg text-stone-900">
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
        </div>
      </details>

      {/* Accessible 4-Tab Listing Triage Feed */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-bold text-stone-950">Listing Feed</h2>

          <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
            <legend className="visually-hidden">Filter by match strength</legend>
            {(
              [
                { value: 'all', label: 'All Matches' },
                { value: 'strong', label: 'Strong' },
                { value: 'possible', label: 'Possible' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={tierFilter === option.value}
                onClick={() => setTierFilter(option.value)}
                className={`tap-target rounded-xl border-2 px-4 py-2 text-base font-semibold focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 ${
                  tierFilter === option.value
                    ? 'border-blue-900 bg-blue-900 text-white'
                    : 'border-stone-600 bg-white text-stone-950 hover:bg-stone-100'
                }`}
              >
                {option.label}
              </button>
            ))}
          </fieldset>
        </div>

        <div
          role="tablist"
          aria-label="Listing review stages"
          className="flex overflow-x-auto border-b-2 border-stone-300"
        >
          {TABS.map((tab, index) => {
            const isSelected = activeTab === tab.id;
            const tabId = `${baseId}-tab-${tab.id}`;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                id={tabId}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                className={`tap-target flex shrink-0 items-center gap-2 whitespace-nowrap px-5 py-3 text-lg font-bold focus-visible:outline-4 focus-visible:outline-offset-[-4px] focus-visible:outline-blue-800 ${
                  isSelected
                    ? 'text-blue-950'
                    : 'text-stone-700 hover:bg-stone-100 hover:text-stone-950'
                }`}
              >
                <span>{tab.label}</span>{' '}
                <span className="inline-flex min-w-8 items-center justify-center rounded-full border border-stone-600 bg-stone-100 px-2 py-0.5 text-base font-bold text-stone-950">
                  {tabCounts[tab.countKey]}
                </span>
              </button>
            );
          })}
        </div>

        {feedNotice ? (
          <p
            role="status"
            className="rounded-xl border-2 border-emerald-900 bg-emerald-50 px-4 py-3 text-lg font-semibold text-emerald-950"
          >
            {feedNotice}
          </p>
        ) : null}

        <div
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${activeTab}`}
          tabIndex={combinedListings.length === 0 ? 0 : undefined}
        >
          <div className="space-y-5 pt-2">
            {listingsQuery.isLoading ? (
              <p className="text-lg text-stone-800">Loading listings…</p>
            ) : listingsQuery.isError ? (
              <div
                role="alert"
                className="rounded-2xl border-2 border-red-900 bg-red-50 p-6 text-red-950"
              >
                <p className="text-lg font-semibold">
                  We could not load your listings right now. Please try refreshing the page.
                </p>
              </div>
            ) : combinedListings.length === 0 ? (
              <div className="rounded-2xl border-2 border-dashed border-stone-500 bg-white p-8 text-center">
                <h3 className="text-xl font-bold text-stone-950">{activeTabMeta.emptyTitle}</h3>
                <p className="mx-auto mt-2 max-w-[55ch] text-lg text-stone-800">
                  {activeTabMeta.emptyBody}
                </p>
                {canEdit && activeTab === 'needs_review' ? (
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(true)}
                    className="tap-target mt-5 inline-flex items-center rounded-xl bg-emerald-900 px-6 py-3 text-lg font-bold text-white hover:bg-emerald-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-emerald-900"
                  >
                    Add Your First Listing
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {combinedListings.map((listing) => (
                  <ListingCard
                    key={listing.id}
                    listing={listing}
                    huntTimezone={hunt.timezone}
                    canEdit={canEdit}
                    onSubmitFeedback={handleSubmitFeedback}
                    onUpdateStatus={handleUpdateStatus}
                  />
                ))}

                {loadMoreFailedKey === feedQueryKey ? (
                  <p role="alert" className="text-center text-lg font-semibold text-red-950">
                    We could not load more listings. Please try again.
                  </p>
                ) : null}

                {currentNextCursor ? (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => {
                        void handleLoadMore();
                      }}
                      className="tap-target rounded-xl border-2 border-blue-900 bg-white px-6 py-3 text-lg font-bold text-blue-950 hover:bg-blue-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
                    >
                      {loadingMore ? 'Loading More…' : 'Load More Listings'}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </section>

      {canEdit ? (
        <AddListingDrawer
          open={drawerOpen}
          huntId={huntId}
          onClose={() => setDrawerOpen(false)}
          onPersisted={(result) => {
            setActiveTab('needs_review');
            setTierFilter('all');
            setFeedNotice(`Added "${result.listing.title}" to Needs Review.`);
            void invalidateFeed();
          }}
        />
      ) : null}
    </div>
  );
}
