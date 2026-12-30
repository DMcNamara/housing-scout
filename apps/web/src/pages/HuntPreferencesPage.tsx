import type { HouseHuntMemoryDoc } from '@housing-scout/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useEffect, useState } from 'react';
import { CollaboratorsManager } from '../components/CollaboratorsManager.js';
import {
  CriteriaFormFields,
  type CriteriaFormState,
  criteriaStateFromHunt,
  validateAndBuildCriteria,
} from '../components/CriteriaFormFields.js';
import { PreferencesEditor } from '../components/PreferencesEditor.js';
import { fetchHuntDetail, updateHuntCriteria, updateHuntPreferences } from '../lib/api.js';

export interface HuntPreferencesPageProps {
  huntId: string;
  currentUserId: string;
}

export function HuntPreferencesPage({ huntId, currentUserId }: HuntPreferencesPageProps) {
  const queryClient = useQueryClient();

  const detailQuery = useQuery({
    queryKey: ['hunt', huntId],
    queryFn: () => fetchHuntDetail(huntId),
  });

  const [draftPreferences, setDraftPreferences] = useState<HouseHuntMemoryDoc | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsStatus, setPrefsStatus] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);

  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [draftCriteria, setDraftCriteria] = useState<CriteriaFormState | null>(null);
  const [criteriaErrors, setCriteriaErrors] = useState<Record<string, string>>({});
  const [savingCriteria, setSavingCriteria] = useState(false);
  const [criteriaStatus, setCriteriaStatus] = useState<string | null>(null);
  const [criteriaApiError, setCriteriaApiError] = useState<string | null>(null);

  useEffect(() => {
    if (detailQuery.data) {
      document.title = `Preferences — ${detailQuery.data.hunt.name} | Housing Scout`;
      setDraftPreferences((prev) => prev ?? detailQuery.data.hunt.preferencesDoc);
      setDraftCriteria((prev) => prev ?? criteriaStateFromHunt(detailQuery.data.hunt));
    }
  }, [detailQuery.data]);

  async function refreshHunt() {
    await queryClient.invalidateQueries({ queryKey: ['hunt', huntId] });
    await queryClient.invalidateQueries({ queryKey: ['hunts'] });
  }

  async function handleSavePreferences(event: FormEvent) {
    event.preventDefault();
    if (!draftPreferences) return;
    setPrefsStatus(null);
    setPrefsError(null);
    setSavingPrefs(true);
    try {
      const result = await updateHuntPreferences(huntId, draftPreferences);
      setDraftPreferences(result.preferencesDoc);
      setPrefsStatus('Your preferences were saved.');
      await refreshHunt();
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSavingPrefs(false);
    }
  }

  async function handleSaveCriteria(event: FormEvent) {
    event.preventDefault();
    if (!draftCriteria) return;
    setCriteriaStatus(null);
    setCriteriaApiError(null);

    const { errors, payload } = validateAndBuildCriteria(draftCriteria);
    if (Object.keys(errors).length > 0 || !payload) {
      setCriteriaErrors(errors);
      return;
    }

    setCriteriaErrors({});
    setSavingCriteria(true);
    try {
      const result = await updateHuntCriteria(huntId, payload);
      setDraftCriteria(criteriaStateFromHunt(result.hunt));
      setCriteriaStatus('Your search criteria and daily schedule were saved.');
      await refreshHunt();
    } catch (err) {
      setCriteriaApiError(err instanceof Error ? err.message : 'Unable to save search criteria.');
    } finally {
      setSavingCriteria(false);
    }
  }

  if (detailQuery.isLoading) {
    return <p className="text-lg text-stone-800">Loading preferences…</p>;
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

  const { hunt, members, allowedEmails } = detailQuery.data;
  const isOwner = hunt.role === 'owner';

  return (
    <div className="space-y-10">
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
            Preferences & Collaborators
          </h1>
          <p className="mt-1 text-lg text-stone-800">
            {isOwner
              ? 'Edit your search rules, daily schedule, and who can help review apartments.'
              : 'You can view the search preferences and update your own daily email setting.'}
          </p>
        </div>
      </div>

      <form
        onSubmit={(event) => {
          void handleSavePreferences(event);
        }}
        className="space-y-6"
      >
        {prefsStatus ? (
          <div
            role="status"
            className="rounded-xl border-2 border-emerald-900 bg-emerald-50 p-4 text-lg font-medium text-emerald-950"
          >
            {prefsStatus}
          </div>
        ) : null}

        {prefsError ? (
          <div
            role="alert"
            className="rounded-xl border-2 border-red-800 bg-red-50 p-4 text-lg font-medium text-red-950"
          >
            {prefsError}
          </div>
        ) : null}

        <PreferencesEditor
          value={draftPreferences ?? hunt.preferencesDoc}
          readOnly={!isOwner}
          onChange={setDraftPreferences}
        />

        {isOwner ? (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPrefs}
              className="tap-target rounded-xl bg-blue-900 px-8 py-4 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {savingPrefs ? 'Saving Preferences…' : 'Save Preferences'}
            </button>
          </div>
        ) : null}
      </form>

      {isOwner && draftCriteria ? (
        <section className="rounded-2xl border-2 border-stone-300 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold text-stone-950">Search Criteria & Schedule</h2>
              <p className="mt-1 text-base text-stone-800">
                Changes apply to future listing checks and daily digests.
              </p>
            </div>
            <button
              type="button"
              aria-expanded={criteriaOpen}
              onClick={() => setCriteriaOpen((prev) => !prev)}
              className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              {criteriaOpen ? 'Hide Criteria Form' : 'Edit Criteria & Schedule'}
            </button>
          </div>

          {criteriaOpen ? (
            <form
              onSubmit={(event) => {
                void handleSaveCriteria(event);
              }}
              noValidate
              className="mt-6 space-y-6 border-t-2 border-stone-200 pt-6"
            >
              {criteriaStatus ? (
                <div
                  role="status"
                  className="rounded-xl border-2 border-emerald-900 bg-emerald-50 p-4 text-lg font-medium text-emerald-950"
                >
                  {criteriaStatus}
                </div>
              ) : null}

              {criteriaApiError ? (
                <div
                  role="alert"
                  className="rounded-xl border-2 border-red-800 bg-red-50 p-4 text-lg font-medium text-red-950"
                >
                  {criteriaApiError}
                </div>
              ) : null}

              <CriteriaFormFields
                state={draftCriteria}
                errors={criteriaErrors}
                onChange={(patch) =>
                  setDraftCriteria((prev) => (prev ? { ...prev, ...patch } : prev))
                }
              />

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCriteria}
                  className="tap-target rounded-xl bg-blue-900 px-8 py-4 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
                >
                  {savingCriteria ? 'Saving Criteria…' : 'Save Criteria & Schedule'}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      <CollaboratorsManager
        huntId={huntId}
        currentUserId={currentUserId}
        isOwner={isOwner}
        members={members}
        allowedEmails={allowedEmails}
        onRefresh={refreshHunt}
      />
    </div>
  );
}
