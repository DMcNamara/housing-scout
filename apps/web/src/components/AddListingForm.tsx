import type { ManualListingResponse } from '@housing-scout/shared';
import { type FormEvent, useId, useState } from 'react';
import { submitManualListing } from '../lib/api.js';

export type ManualPersistedResult = Extract<ManualListingResponse, { outcome: 'persisted' }>;

export interface AddListingFormProps {
  huntId: string;
  onPersisted: (result: ManualPersistedResult) => void;
  onBusyChange?: (busy: boolean) => void;
}

type InputMode = 'text' | 'url';

export function AddListingForm({ huntId, onPersisted, onBusyChange }: AddListingFormProps) {
  const titleId = useId();
  const urlId = useId();
  const textId = useId();
  const textHintId = useId();

  const [mode, setMode] = useState<InputMode>('text');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [rawText, setRawText] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [rejectedResult, setRejectedResult] = useState<Exclude<
    ManualListingResponse,
    { outcome: 'persisted' }
  > | null>(null);

  function updateBusy(next: boolean) {
    setBusy(next);
    onBusyChange?.(next);
  }

  async function runSubmission(forcePersist: boolean) {
    setErrorMessage(null);
    setStatusMessage(null);

    const payload = {
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(mode === 'url' ? { url: url.trim() } : { rawText: rawText.trim() }),
      forcePersist,
    };

    if (mode === 'url' && !url.trim()) {
      setErrorMessage('Please enter a secure HTTPS website link.');
      return;
    }
    if (mode === 'text' && rawText.trim().length < 20) {
      setErrorMessage('Please paste at least a short description (20+ characters) of the listing.');
      return;
    }

    updateBusy(true);
    try {
      const response = await submitManualListing(huntId, payload);
      if (response.outcome === 'persisted') {
        setRejectedResult(null);
        setTitle('');
        setUrl('');
        setRawText('');
        setStatusMessage(`Added "${response.listing.title}" to Needs Review.`);
        onPersisted(response);
      } else {
        setRejectedResult(response);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Could not review this listing right now. Please try pasting the text instead.',
      );
    } finally {
      updateBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runSubmission(false);
  }

  return (
    <div className="space-y-5">
      <fieldset className="flex flex-wrap gap-3 border-0 p-0">
        <legend className="visually-hidden">How to add a listing</legend>
        <button
          type="button"
          aria-pressed={mode === 'text'}
          onClick={() => {
            setMode('text');
            setErrorMessage(null);
            setRejectedResult(null);
          }}
          className={`tap-target rounded-xl border-2 px-5 py-3 text-lg font-semibold focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 ${
            mode === 'text'
              ? 'border-blue-900 bg-blue-900 text-white'
              : 'border-stone-700 bg-white text-stone-950 hover:bg-stone-100'
          }`}
        >
          Paste Listing Text
        </button>

        <button
          type="button"
          aria-pressed={mode === 'url'}
          onClick={() => {
            setMode('url');
            setErrorMessage(null);
            setRejectedResult(null);
          }}
          className={`tap-target rounded-xl border-2 px-5 py-3 text-lg font-semibold focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 ${
            mode === 'url'
              ? 'border-blue-900 bg-blue-900 text-white'
              : 'border-stone-700 bg-white text-stone-950 hover:bg-stone-100'
          }`}
        >
          Website Link (HTTPS)
        </button>
      </fieldset>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor={titleId} className="block text-lg font-semibold text-stone-950">
            Listing Title (Optional)
          </label>
          <input
            id={titleId}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., Mineola Senior Apartments"
            className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
        </div>

        {mode === 'url' ? (
          <div>
            <label htmlFor={urlId} className="block text-lg font-semibold text-stone-950">
              Website Link
            </label>
            <input
              id={urlId}
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.org/rental-listing"
              required
              className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
          </div>
        ) : (
          <div>
            <label htmlFor={textId} className="block text-lg font-semibold text-stone-950">
              Listing Details
            </label>
            <p id={textHintId} className="mt-1 text-base text-stone-700">
              Tip: Copy and paste from any website, email, or flyer. On a phone or tablet, tap the
              microphone icon on your keyboard to dictate.
            </p>
            <textarea
              id={textId}
              rows={7}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              aria-describedby={textHintId}
              placeholder="Paste rent, bedrooms, location, elevator/stairs, income limits, deadline, and phone number…"
              required
              className="mt-2 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="tap-target rounded-xl bg-blue-900 px-6 py-3 text-lg font-bold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
        >
          {busy ? 'Reviewing Listing…' : 'Review & Add Listing'}
        </button>
      </form>

      {statusMessage ? (
        <p
          role="status"
          className="rounded-xl border-2 border-emerald-900 bg-emerald-50 p-4 text-lg font-semibold text-emerald-950"
        >
          {statusMessage}
        </p>
      ) : null}

      {errorMessage ? (
        <div role="alert" className="rounded-xl border-2 border-red-900 bg-red-50 p-4 text-red-950">
          <p className="text-lg font-semibold">{errorMessage}</p>
          {mode === 'url' ? (
            <button
              type="button"
              onClick={() => {
                setMode('text');
                setErrorMessage(null);
              }}
              className="tap-target mt-3 rounded-xl border-2 border-red-900 bg-white px-4 py-2 text-base font-semibold text-red-950 hover:bg-red-100"
            >
              Switch to Paste Listing Text
            </button>
          ) : null}
        </div>
      ) : null}

      {rejectedResult?.outcome === 'rejected_hard_filter' ? (
        <div className="rounded-xl border-2 border-amber-900 bg-amber-50 p-5 text-amber-950">
          <h2 className="text-xl font-bold">This listing did not meet your required rules</h2>
          <p className="mt-2 text-lg">
            We did not add <strong>{rejectedResult.title}</strong> to your feed yet because of:
          </p>
          <ul className="mt-3 list-disc space-y-1 pl-6 text-lg">
            {rejectedResult.failures.map((failure) => (
              <li key={`${failure.ruleCode}-${failure.reason}`}>{failure.reason}</li>
            ))}
          </ul>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void runSubmission(true);
            }}
            className="tap-target mt-4 rounded-xl bg-amber-900 px-5 py-3 text-lg font-bold text-white hover:bg-amber-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-amber-900 disabled:opacity-60"
          >
            {busy ? 'Saving…' : 'Save to Feed Anyway'}
          </button>
        </div>
      ) : null}

      {rejectedResult?.outcome === 'rejected_judge' ? (
        <div className="rounded-xl border-2 border-amber-900 bg-amber-50 p-5 text-amber-950">
          <h2 className="text-xl font-bold">
            Low Match Score ({rejectedResult.evaluation.score}/100)
          </h2>
          <p className="mt-2 text-lg leading-relaxed">
            {rejectedResult.evaluation.plainEnglishSummary}
          </p>
          {rejectedResult.evaluation.cons.length > 0 ? (
            <ul className="mt-3 list-disc space-y-1 pl-6 text-lg">
              {rejectedResult.evaluation.cons.map((con) => (
                <li key={con}>{con}</li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void runSubmission(true);
            }}
            className="tap-target mt-4 rounded-xl bg-amber-900 px-5 py-3 text-lg font-bold text-white hover:bg-amber-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-amber-900 disabled:opacity-60"
          >
            {busy ? 'Saving…' : 'Save to Feed Anyway'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
