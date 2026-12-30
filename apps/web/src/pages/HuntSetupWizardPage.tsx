import type { HouseHuntMemoryDoc } from '@housing-scout/shared';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  CriteriaFormFields,
  type CriteriaFormState,
  createInitialCriteriaFormState,
  validateAndBuildCriteria,
} from '../components/CriteriaFormFields.js';
import { PreferencesEditor } from '../components/PreferencesEditor.js';
import { createHunt, previewPreferences } from '../lib/api.js';

export interface HuntSetupWizardPageProps {
  onCreated: (huntId: string) => void;
}

const STEP_LABELS = [
  'Step 1: Basics & Needs',
  'Step 2: In Your Own Words',
  'Step 3: Review Preferences',
] as const;

export function HuntSetupWizardPage({ onCreated }: HuntSetupWizardPageProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [criteriaState, setCriteriaState] = useState<CriteriaFormState>(
    createInitialCriteriaFormState,
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [freeFormGoals, setFreeFormGoals] = useState('');
  const [preferencesDoc, setPreferencesDoc] = useState<HouseHuntMemoryDoc | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const errorSummaryRef = useRef<HTMLDivElement | null>(null);
  const goalsId = useId();
  const goalsHintId = useId();
  const didMountRef = useRef(false);

  useEffect(() => {
    document.title = `New Housing Search (${STEP_LABELS[step - 1]}) | Housing Scout`;
    if (didMountRef.current) {
      stepHeadingRef.current?.focus();
    } else {
      didMountRef.current = true;
    }
  }, [step]);

  function handleCriteriaPatch(patch: Partial<CriteriaFormState>) {
    setCriteriaState((prev) => ({ ...prev, ...patch }));
    const cleared = { ...fieldErrors };
    let changed = false;
    for (const key of Object.keys(patch)) {
      if (key in cleared) {
        delete cleared[key];
        changed = true;
      }
    }
    if (changed) {
      setFieldErrors(cleared);
    }
  }

  function handleStep1Next(event: FormEvent) {
    event.preventDefault();
    setApiError(null);
    const { errors } = validateAndBuildCriteria(criteriaState);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return;
    }
    setFieldErrors({});
    setStep(2);
  }

  async function handleGeneratePreferences(event: FormEvent) {
    event.preventDefault();
    setApiError(null);
    const { errors, payload } = validateAndBuildCriteria(criteriaState);
    if (Object.keys(errors).length > 0 || !payload) {
      setFieldErrors(errors);
      setStep(1);
      setTimeout(() => errorSummaryRef.current?.focus(), 0);
      return;
    }

    setSubmitting(true);
    try {
      const preview = await previewPreferences({
        structuredCriteria: payload.structuredCriteria,
        freeFormGoals,
      });
      setPreferencesDoc(preview.preferencesDoc);
      setStep(3);
    } catch (err) {
      setApiError(
        err instanceof Error
          ? err.message
          : 'We could not generate your preferences right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateHunt(event: FormEvent) {
    event.preventDefault();
    setApiError(null);
    const { errors, payload } = validateAndBuildCriteria(criteriaState);
    if (Object.keys(errors).length > 0 || !payload) {
      setFieldErrors(errors);
      setStep(1);
      return;
    }
    if (!preferencesDoc) {
      setApiError('Please generate your preferences first.');
      setStep(2);
      return;
    }
    if (!preferencesDoc.narrativeSummary.trim()) {
      setApiError('Please keep a short plain-English summary before creating your search.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await createHunt({
        name: payload.name,
        timezone: payload.timezone,
        digestTimeLocal: payload.digestTimeLocal,
        structuredCriteria: payload.structuredCriteria,
        freeFormGoals,
        preferencesOverride: preferencesDoc,
      });
      onCreated(created.hunt.id);
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Unable to create your housing search right now.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const errorList = Object.values(fieldErrors);

  return (
    <div className="mx-auto max-w-[680px] space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-stone-950">
          Set Up a Housing Search
        </h1>
        <p className="mt-2 text-lg text-stone-800">Step {step} of 3</p>

        <nav aria-label="Setup progress" className="mt-4">
          <ol className="grid gap-2 sm:grid-cols-3">
            {STEP_LABELS.map((label, idx) => {
              const stepNum = idx + 1;
              const isCurrent = stepNum === step;
              const isComplete = stepNum < step;
              return (
                <li
                  key={label}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`rounded-xl border-2 px-4 py-3 text-base font-semibold ${
                    isCurrent
                      ? 'border-blue-900 bg-blue-900 text-white'
                      : isComplete
                        ? 'border-emerald-900 bg-emerald-50 text-emerald-950'
                        : 'border-stone-300 bg-white text-stone-800'
                  }`}
                >
                  {label}
                  {isComplete ? <span className="sr-only"> (completed)</span> : null}
                </li>
              );
            })}
          </ol>
        </nav>
      </div>

      {apiError ? (
        <div
          role="alert"
          className="rounded-xl border-2 border-red-800 bg-red-50 p-4 text-lg font-medium text-red-950"
        >
          {apiError}
        </div>
      ) : null}

      {errorList.length > 0 ? (
        <div
          ref={errorSummaryRef}
          tabIndex={-1}
          role="alert"
          className="rounded-xl border-2 border-red-800 bg-red-50 p-5 text-red-950"
        >
          <h2 className="text-xl font-bold">Please fix these items before continuing:</h2>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-base font-medium">
            {errorList.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {step === 1 ? (
        <form onSubmit={handleStep1Next} noValidate className="space-y-8">
          <h2
            ref={stepHeadingRef}
            tabIndex={-1}
            className="text-2xl font-bold text-stone-950 focus:outline-none"
          >
            Basics & Needs
          </h2>

          <CriteriaFormFields
            state={criteriaState}
            errors={fieldErrors}
            onChange={handleCriteriaPatch}
          />

          <div className="flex flex-wrap justify-end gap-4 pt-2">
            <button
              type="submit"
              className="tap-target rounded-xl bg-blue-900 px-8 py-4 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            >
              Save & Continue
            </button>
          </div>
        </form>
      ) : null}

      {step === 2 ? (
        <form
          onSubmit={(event) => {
            void handleGeneratePreferences(event);
          }}
          className="space-y-6"
        >
          <h2
            ref={stepHeadingRef}
            tabIndex={-1}
            className="text-2xl font-bold text-stone-950 focus:outline-none"
          >
            In Your Own Words
          </h2>

          <div className="rounded-2xl border-2 border-stone-300 bg-white p-6">
            <label htmlFor={goalsId} className="block text-xl font-bold text-stone-950">
              Tell us what makes an apartment feel like home
            </label>
            <p id={goalsHintId} className="mt-2 text-base text-stone-800">
              Tip: On a phone or tablet, tap the microphone icon on your keyboard to dictate.
            </p>
            <textarea
              id={goalsId}
              name="freeFormGoals"
              rows={7}
              maxLength={4000}
              aria-describedby={goalsHintId}
              value={freeFormGoals}
              onChange={(e) => setFreeFormGoals(e.target.value)}
              placeholder="Example: Quiet tree-lined street away from highways. Heat and hot water included in rent is very important on a fixed income. Close to a grocery store, pharmacy, or LIRR station with good natural light."
              className="mt-3 w-full rounded-xl border-2 border-stone-600 bg-white p-4 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
          </div>

          <div className="flex flex-wrap justify-between gap-4 pt-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              disabled={submitting}
              className="tap-target rounded-xl border-2 border-stone-700 bg-white px-6 py-4 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="tap-target rounded-xl bg-blue-900 px-8 py-4 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {submitting ? 'Building Your Preferences…' : 'Generate My Preferences'}
            </button>
          </div>
        </form>
      ) : null}

      {step === 3 && preferencesDoc ? (
        <form
          onSubmit={(event) => {
            void handleCreateHunt(event);
          }}
          className="space-y-8"
        >
          <div>
            <h2
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-2xl font-bold text-stone-950 focus:outline-none"
            >
              Review Your Preferences
            </h2>
            <p className="mt-2 text-lg text-stone-900">
              Edit, remove, or add any rule below before launching your housing search.
            </p>
          </div>

          <PreferencesEditor
            value={preferencesDoc}
            onChange={setPreferencesDoc}
            headingLevel="h3"
          />

          <div className="flex flex-wrap justify-between gap-4 pt-2">
            <button
              type="button"
              onClick={() => setStep(2)}
              disabled={submitting}
              className="tap-target rounded-xl border-2 border-stone-700 bg-white px-6 py-4 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="tap-target rounded-xl bg-blue-900 px-8 py-4 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {submitting ? 'Creating Search…' : 'Create Housing Search'}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
