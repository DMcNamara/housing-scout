import {
  APPLICATION_STATUSES,
  type ApplicationStatus,
  type ExtractionConfidence,
  FEEDBACK_REPORT_FLAGS,
  type FeedbackRating,
  type FeedbackReportFlag,
  formatLocalDeadline,
  getLocalDateString,
  isValidCalendarDate,
  type ListingCardDto,
  type ListingFeedbackDto,
} from '@housing-scout/shared';
import { useEffect, useId, useState } from 'react';

export interface ListingCardProps {
  listing: ListingCardDto;
  huntTimezone: string;
  canEdit: boolean;
  onSubmitFeedback: (
    listingId: string,
    payload: {
      rating?: FeedbackRating | null;
      reportFlag?: FeedbackReportFlag | null;
      commentText?: string | null;
    },
  ) => Promise<void>;
  onUpdateStatus: (listingId: string, applicationStatus: ApplicationStatus) => Promise<void>;
}

const STATUS_LABELS: Record<ApplicationStatus, string> = {
  new: 'Needs Review',
  interested: 'Interested',
  reviewing: 'Maybe / Reviewing',
  applied: 'Applied',
  waitlisted: 'Waitlisted',
  passed: 'Not a Fit / Passed',
  unavailable: 'Unavailable / Reported',
};

const RATING_LABELS: Record<FeedbackRating, string> = {
  interested: 'Interested',
  maybe: 'Maybe',
  not_a_fit: 'Not a Fit',
};

const REPORT_FLAG_LABELS: Record<FeedbackReportFlag, string> = {
  listing_gone: 'Listing is no longer available',
  bad_data: 'Price or details look wrong',
  scam_suspected: 'Possible scam or suspicious fee',
};

/**
 * Returns a value only when Stage 1 was confident and its quote was found in the listing.
 * `low` and `unknown` values may be hallucinated, so they are never shown as facts.
 */
function confirmed<T>(field: { value: T | null; confidence: ExtractionConfidence }): T | null {
  return field.confidence === 'high' || field.confidence === 'medium' ? field.value : null;
}

function sanitizePhoneHref(rawPhone: string): string | null {
  const cleaned = rawPhone.replace(/[^\d+]/g, '');
  return cleaned.length >= 7 ? `tel:${cleaned}` : null;
}

function isSafeHttpsUrl(rawUrl: string | null): rawUrl is string {
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function computeDaysUntil(deadlineYYYYMMDD: string, tz: string): number {
  const todayStr = getLocalDateString(new Date(), tz);
  const [dy, dm, dd] = deadlineYYYYMMDD.split('-').map(Number);
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const deadlineUtc = Date.UTC(dy ?? 0, (dm ?? 1) - 1, dd ?? 1);
  const todayUtc = Date.UTC(ty ?? 0, (tm ?? 1) - 1, td ?? 1);
  return Math.round((deadlineUtc - todayUtc) / 86_400_000);
}

function formatRentFact(listing: ListingCardDto): string {
  const offerings = listing.extractedFeatures.unitOfferings;
  if (offerings.length === 0) return 'Ask landlord';
  if (offerings.some((o) => confirmed(o.rentIsIncomeBased) === true)) {
    return '30% of Income (Income-Based)';
  }
  const rents = offerings
    .map((o) => confirmed(o.monthlyRent))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  if (rents.length === 0) return 'Ask landlord';
  const min = Math.min(...rents);
  const max = Math.max(...rents);
  if (min === max) return `$${min.toLocaleString('en-US')}/month`;
  return `$${min.toLocaleString('en-US')}–$${max.toLocaleString('en-US')}/month`;
}

function formatBedroomsFact(listing: ListingCardDto): string {
  const beds = listing.extractedFeatures.unitOfferings
    .map((o) => confirmed(o.bedrooms))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  if (beds.length === 0) return 'Ask landlord';
  const unique = [...new Set(beds)].sort((a, b) => a - b);
  return unique.map((b) => (b === 0 ? 'Studio' : `${b} BR`)).join(', ');
}

function formatAccessibilityFact(listing: ListingCardDto): string {
  const a = listing.extractedFeatures.accessibility;
  const parts: string[] = [];
  if (confirmed(a.hasElevator) === true) parts.push('Elevator');
  if (confirmed(a.isGroundFloor) === true) parts.push('Ground floor');
  if (confirmed(a.stepFreeEntrance) === true) parts.push('Step-free entrance');
  if (confirmed(a.isUpperFloorWalkup) === true && confirmed(a.hasElevator) !== true) {
    parts.push('Upper-floor walk-up (stairs)');
  }
  return parts.length > 0 ? parts.join(' · ') : 'Confirm stairs/elevator';
}

function formatUtilitiesFact(listing: ListingCardDto): string {
  const u = confirmed(listing.extractedFeatures.utilitiesIncluded);
  if (!u || u.length === 0) return 'Confirm with landlord';
  if (u.includes('all')) return 'All utilities included';
  if (u.includes('none')) return 'Tenant pays utilities';
  return u
    .map((item) => item.replace(/_/g, ' '))
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(', ');
}

function formatParkingFact(listing: ListingCardDto): string {
  const hasParking = confirmed(listing.extractedFeatures.hasParking);
  if (hasParking === true) return 'Parking available';
  if (hasParking === false) return 'No parking listed';
  return 'Confirm with landlord';
}

function formatProgramFact(listing: ListingCardDto): string {
  const e = listing.extractedFeatures.eligibility;
  const parts: string[] = [];
  const minAge = confirmed(e.ageRestrictedMin);
  if (minAge !== null) parts.push(`${minAge}+ community`);
  if (confirmed(e.isIncomeRestricted) === true) parts.push('Income-restricted affordable');
  if (confirmed(e.acceptsVouchers) === true) parts.push('Vouchers welcome');
  return parts.length > 0 ? parts.join(' · ') : 'Standard / confirm program';
}

function latestVotesByMember(feedback: ListingFeedbackDto[]): ListingFeedbackDto[] {
  const seen = new Set<string>();
  const latest: ListingFeedbackDto[] = [];
  for (const entry of feedback) {
    const key = entry.userId ?? `anonymous:${entry.userName}`;
    if (!seen.has(key)) {
      seen.add(key);
      latest.push(entry);
    }
  }
  return latest;
}

function tierBadgeProps(
  tier: ListingCardDto['judgeTier'],
  score: number,
): {
  label: string;
  className: string;
} {
  if (tier === 'strong') {
    return {
      label: `Strong Match — ${score}/100`,
      className: 'border-emerald-900 bg-emerald-50 text-emerald-950',
    };
  }
  if (tier === 'possible') {
    return {
      label: `Possible Match — ${score}/100`,
      className: 'border-amber-900 bg-amber-50 text-amber-950',
    };
  }
  return {
    label: `Weak Match — ${score}/100`,
    className: 'border-stone-700 bg-stone-100 text-stone-950',
  };
}

export function ListingCard({
  listing,
  huntTimezone,
  canEdit,
  onSubmitFeedback,
  onUpdateStatus,
}: ListingCardProps) {
  const headingId = useId();
  const noteId = useId();
  const noteHintId = useId();
  const statusSelectId = useId();
  const checklistLegendId = useId();

  const [commentText, setCommentText] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<ApplicationStatus>(
    listing.applicationStatus,
  );
  const [reportOpen, setReportOpen] = useState(false);
  const [reportFlag, setReportFlag] = useState<FeedbackReportFlag>('listing_gone');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [checkedQuestions, setCheckedQuestions] = useState<Record<number, boolean>>({});

  // Votes and quick actions also change the status, so keep the dropdown in step.
  useEffect(() => {
    setSelectedStatus(listing.applicationStatus);
  }, [listing.applicationStatus]);

  const extractedDeadline = listing.extractedFeatures.availability.applicationDeadline;
  const confirmedDeadline =
    (listing.applicationDeadline
      ? getLocalDateString(listing.applicationDeadline, huntTimezone)
      : null) ?? confirmed(extractedDeadline);
  const deadlineCandidate = confirmedDeadline ?? extractedDeadline.value;
  const deadlineDateStr =
    deadlineCandidate && isValidCalendarDate(deadlineCandidate) ? deadlineCandidate : null;

  const deadlineDaysLeft = deadlineDateStr ? computeDaysUntil(deadlineDateStr, huntTimezone) : null;
  const deadlineLabel = deadlineDateStr ? formatLocalDeadline(deadlineDateStr, huntTimezone) : null;

  const badge = tierBadgeProps(listing.judgeTier, listing.judgeScore);
  const memberVotes = latestVotesByMember(listing.feedback);
  const phoneValue = confirmed(listing.extractedFeatures.contactPhone);
  const phoneHref = phoneValue ? sanitizePhoneHref(phoneValue) : null;
  const locationText = [listing.municipality, listing.state].filter(Boolean).join(', ');
  const redFlags = listing.extractedFeatures.scamOrDuplicateRedFlags;

  async function handleRating(rating: FeedbackRating) {
    setBusyAction(rating);
    setActionError(null);
    setActionMessage(null);
    try {
      await onSubmitFeedback(listing.id, {
        rating,
        commentText: commentText.trim() || null,
      });
      setCommentText('');
      setActionMessage(`Saved your vote: ${RATING_LABELS[rating]}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save your vote.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleReportSubmit() {
    setBusyAction('report');
    setActionError(null);
    setActionMessage(null);
    try {
      await onSubmitFeedback(listing.id, {
        rating: null,
        reportFlag,
        commentText: commentText.trim() || null,
      });
      setCommentText('');
      setReportOpen(false);
      setActionMessage(`Report saved: ${REPORT_FLAG_LABELS[reportFlag]}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStatusChange(nextStatus: ApplicationStatus) {
    setBusyAction(`status:${nextStatus}`);
    setActionError(null);
    setActionMessage(null);
    try {
      await onUpdateStatus(listing.id, nextStatus);
      setSelectedStatus(nextStatus);
      setActionMessage(`Status updated to ${STATUS_LABELS[nextStatus]}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update status.');
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <article
      aria-labelledby={headingId}
      className="rounded-2xl border-2 border-stone-300 bg-white p-6 shadow-xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 id={headingId} className="text-2xl font-bold text-stone-950">
            {listing.title}
          </h3>
          <p className="mt-1 text-base font-medium text-stone-800">
            {locationText ? `${locationText} · ` : ''}
            <span>{listing.sourceLabel}</span> · Current status:{' '}
            <strong>{STATUS_LABELS[listing.applicationStatus]}</strong>
          </p>
        </div>

        <span
          className={`inline-flex items-center rounded-xl border-2 px-4 py-2 text-base font-bold ${badge.className}`}
        >
          {badge.label}
        </span>
      </div>

      {/* Deadline Urgency Banner */}
      {deadlineLabel ? (
        <div className="mt-4 rounded-xl border-2 border-amber-900 bg-amber-50 p-4 text-amber-950">
          <p className="text-lg font-bold">
            {confirmedDeadline ? 'Application Deadline' : 'Possible Deadline'}: {deadlineLabel}
            {deadlineDaysLeft !== null && deadlineDaysLeft >= 0
              ? ` (${deadlineDaysLeft === 0 ? 'due today' : `${deadlineDaysLeft} ${deadlineDaysLeft === 1 ? 'day' : 'days'} left`})`
              : deadlineDaysLeft !== null
                ? ' (deadline may have passed)'
                : ''}
          </p>
          {confirmedDeadline ? null : (
            <p className="mt-1 text-lg">Please confirm this date with the landlord.</p>
          )}
        </div>
      ) : null}

      {/* Scam / Red-Flag Warning Banner */}
      {redFlags.length > 0 ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border-2 border-red-900 bg-red-50 p-4 text-red-950"
        >
          <p className="text-lg font-bold">Warning: Please double-check this listing</p>
          <ul className="mt-2 list-disc space-y-1 pl-6 text-lg">
            {redFlags.map((flag) => (
              <li key={flag}>{flag}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Member Vote Badges */}
      {memberVotes.length > 0 ? (
        <ul aria-label="Family votes" className="mt-4 flex flex-wrap gap-2">
          {memberVotes.map((vote) => (
            <li
              key={vote.id}
              className="inline-flex items-center rounded-full border-2 border-stone-700 bg-stone-100 px-3 py-1 text-base font-semibold text-stone-950"
            >
              {vote.userName}:{' '}
              {vote.rating
                ? RATING_LABELS[vote.rating]
                : vote.reportFlag
                  ? `Reported (${REPORT_FLAG_LABELS[vote.reportFlag]})`
                  : 'Note'}
            </li>
          ))}
        </ul>
      ) : null}

      {/* Key Facts Strip */}
      <dl className="mt-5 grid gap-3 rounded-xl border-2 border-stone-200 bg-stone-50 p-4 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-base font-semibold text-stone-700">Monthly Rent</dt>
          <dd className="text-lg font-bold text-stone-950">{formatRentFact(listing)}</dd>
        </div>
        <div>
          <dt className="text-base font-semibold text-stone-700">Bedrooms</dt>
          <dd className="text-lg font-bold text-stone-950">{formatBedroomsFact(listing)}</dd>
        </div>
        <div>
          <dt className="text-base font-semibold text-stone-700">Elevator & Stairs</dt>
          <dd className="text-lg font-bold text-stone-950">{formatAccessibilityFact(listing)}</dd>
        </div>
        <div>
          <dt className="text-base font-semibold text-stone-700">Utilities Included</dt>
          <dd className="text-lg font-bold text-stone-950">{formatUtilitiesFact(listing)}</dd>
        </div>
        <div>
          <dt className="text-base font-semibold text-stone-700">Parking</dt>
          <dd className="text-lg font-bold text-stone-950">{formatParkingFact(listing)}</dd>
        </div>
        <div>
          <dt className="text-base font-semibold text-stone-700">Program / Eligibility</dt>
          <dd className="text-lg font-bold text-stone-950">{formatProgramFact(listing)}</dd>
        </div>
      </dl>

      {/* Plain-English Summary */}
      <div className="mt-5">
        <h4 className="text-xl font-bold text-stone-950">Plain-English Summary</h4>
        <p className="mt-2 max-w-[65ch] text-lg leading-relaxed text-stone-950">
          {listing.judgeSummary}
        </p>
      </div>

      {/* Pros & Cons */}
      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        {listing.judgePros.length > 0 ? (
          <div>
            <h4 className="text-xl font-bold text-emerald-950">Why It Fits</h4>
            <ul className="mt-2 list-disc space-y-1 pl-6 text-lg text-stone-950">
              {listing.judgePros.map((pro) => (
                <li key={pro}>{pro}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {listing.judgeCons.length > 0 ? (
          <div>
            <h4 className="text-xl font-bold text-amber-950">Watch Out For</h4>
            <ul className="mt-2 list-disc space-y-1 pl-6 text-lg text-stone-950">
              {listing.judgeCons.map((con) => (
                <li key={con}>{con}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {/* Questions to Ask the Landlord */}
      {listing.verifyWithLandlord.length > 0 ? (
        <fieldset
          aria-labelledby={checklistLegendId}
          className="mt-5 rounded-xl border-2 border-blue-900 bg-blue-50/40 p-4"
        >
          <legend id={checklistLegendId} className="px-2 text-xl font-bold text-stone-950">
            Questions to Ask the Landlord
          </legend>
          <div className="mt-2 space-y-2">
            {listing.verifyWithLandlord.map((question, idx) => {
              const checkboxId = `${headingId}-verify-${idx}`;
              return (
                <label
                  key={question}
                  htmlFor={checkboxId}
                  className="tap-target flex items-center gap-3"
                >
                  <input
                    id={checkboxId}
                    type="checkbox"
                    checked={Boolean(checkedQuestions[idx])}
                    onChange={(e) => {
                      setCheckedQuestions((prev) => ({
                        ...prev,
                        [idx]: e.target.checked,
                      }));
                    }}
                    className="h-6 w-6 shrink-0 accent-blue-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                  />
                  <span className="text-lg leading-snug text-stone-950">{question}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      {/* Direct Action Links */}
      <div className="mt-5 flex flex-wrap gap-3">
        {phoneValue && phoneHref ? (
          <a
            href={phoneHref}
            aria-label={`Call ${phoneValue} about ${listing.title}`}
            className="tap-target inline-flex items-center rounded-xl border-2 border-blue-900 bg-white px-5 py-3 text-lg font-semibold text-blue-950 hover:bg-blue-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          >
            Call {phoneValue}
          </a>
        ) : null}

        {isSafeHttpsUrl(listing.url) ? (
          <a
            href={listing.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open Original Listing for ${listing.title}`}
            className="tap-target inline-flex items-center rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          >
            Open Original Listing
          </a>
        ) : null}
      </div>

      {/* Triage Action Bar (editor+ only) */}
      {canEdit ? (
        <div className="mt-6 space-y-4 border-t-2 border-stone-200 pt-5">
          <div>
            <label htmlFor={noteId} className="block text-lg font-bold text-stone-950">
              Tell Us Why (Optional Note)
            </label>
            <p id={noteHintId} className="mt-1 text-base text-stone-700">
              Tip: On a phone or tablet, tap the microphone icon on your keyboard to dictate your
              note.
            </p>
            <textarea
              id={noteId}
              rows={2}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              aria-describedby={noteHintId}
              placeholder="Write a quick note for your family…"
              className="mt-2 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
            />
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busyAction !== null}
              aria-label={`Interested in ${listing.title}`}
              onClick={() => {
                void handleRating('interested');
              }}
              className="tap-target rounded-xl bg-emerald-900 px-6 py-3 text-lg font-bold text-white hover:bg-emerald-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-emerald-900 disabled:opacity-60"
            >
              {busyAction === 'interested' ? 'Saving…' : 'Interested'}
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              aria-label={`Maybe for ${listing.title}`}
              onClick={() => {
                void handleRating('maybe');
              }}
              className="tap-target rounded-xl border-2 border-amber-900 bg-amber-50 px-6 py-3 text-lg font-bold text-amber-950 hover:bg-amber-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-amber-900 disabled:opacity-60"
            >
              {busyAction === 'maybe' ? 'Saving…' : 'Maybe'}
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              aria-label={`Not a Fit for ${listing.title}`}
              onClick={() => {
                void handleRating('not_a_fit');
              }}
              className="tap-target rounded-xl border-2 border-stone-800 bg-white px-6 py-3 text-lg font-bold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {busyAction === 'not_a_fit' ? 'Saving…' : 'Not a Fit'}
            </button>
          </div>

          {/* Workflow Status Controls */}
          <div className="flex flex-wrap items-end gap-3">
            <button
              type="button"
              disabled={busyAction !== null || listing.applicationStatus === 'applied'}
              aria-label={`Mark Applied for ${listing.title}`}
              onClick={() => {
                void handleStatusChange('applied');
              }}
              className="tap-target rounded-xl border-2 border-blue-900 bg-blue-50 px-5 py-3 text-lg font-semibold text-blue-950 hover:bg-blue-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {busyAction === 'status:applied' ? 'Saving…' : 'Mark Applied'}
            </button>

            <button
              type="button"
              disabled={busyAction !== null || listing.applicationStatus === 'waitlisted'}
              aria-label={`Mark Waitlisted for ${listing.title}`}
              onClick={() => {
                void handleStatusChange('waitlisted');
              }}
              className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {busyAction === 'status:waitlisted' ? 'Saving…' : 'Mark Waitlisted'}
            </button>

            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label
                  htmlFor={statusSelectId}
                  className="block text-base font-semibold text-stone-800"
                >
                  Change status
                </label>
                <select
                  id={statusSelectId}
                  value={selectedStatus}
                  onChange={(e) => setSelectedStatus(e.target.value as ApplicationStatus)}
                  className="tap-target mt-1 rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                >
                  {APPLICATION_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                disabled={busyAction !== null || selectedStatus === listing.applicationStatus}
                aria-label={`Update Status for ${listing.title}`}
                onClick={() => {
                  void handleStatusChange(selectedStatus);
                }}
                className="tap-target rounded-xl border-2 border-stone-700 bg-white px-4 py-2 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
              >
                Update Status
              </button>
            </div>
          </div>

          {/* Secondary Report Action */}
          <div>
            <button
              type="button"
              aria-expanded={reportOpen}
              onClick={() => setReportOpen((prev) => !prev)}
              className="tap-target rounded-xl border-2 border-red-900 bg-white px-4 py-2 text-base font-semibold text-red-950 hover:bg-red-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-red-900"
            >
              Report: Listing Gone / Incorrect Info
            </button>

            {reportOpen ? (
              <fieldset className="mt-3 rounded-xl border-2 border-red-900 bg-red-50/50 p-4">
                <legend className="px-2 text-lg font-bold text-red-950">
                  Why are you reporting this listing?
                </legend>
                <div className="mt-2 space-y-2">
                  {FEEDBACK_REPORT_FLAGS.map((flag) => {
                    const radioId = `${headingId}-report-${flag}`;
                    return (
                      <label
                        key={flag}
                        htmlFor={radioId}
                        className="tap-target flex items-center gap-3"
                      >
                        <input
                          id={radioId}
                          type="radio"
                          name={`${headingId}-report-group`}
                          value={flag}
                          checked={reportFlag === flag}
                          onChange={() => setReportFlag(flag)}
                          className="h-6 w-6 shrink-0 accent-red-900 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-red-900"
                        />
                        <span className="text-lg text-stone-950">{REPORT_FLAG_LABELS[flag]}</span>
                      </label>
                    );
                  })}
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => {
                      void handleReportSubmit();
                    }}
                    className="tap-target rounded-xl bg-red-900 px-5 py-3 text-lg font-semibold text-white hover:bg-red-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-red-900 disabled:opacity-60"
                  >
                    {busyAction === 'report' ? 'Submitting…' : 'Submit Report'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportOpen(false)}
                    className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-3 text-lg font-semibold text-stone-950 hover:bg-stone-100"
                  >
                    Cancel Report
                  </button>
                </div>
              </fieldset>
            ) : null}
          </div>

          {actionMessage ? (
            <p role="status" className="text-lg font-semibold text-emerald-950">
              {actionMessage}
            </p>
          ) : null}

          {actionError ? (
            <p role="alert" className="text-lg font-semibold text-red-950">
              {actionError}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Family Notes History */}
      {listing.feedback.length > 0 ? (
        <div className="mt-5 border-t-2 border-stone-200 pt-4">
          <h4 className="text-lg font-bold text-stone-950">Family Notes & History</h4>
          <ul className="mt-2 space-y-2 text-base text-stone-900">
            {listing.feedback.map((entry) => (
              <li
                key={entry.id}
                className="rounded-xl border border-stone-300 bg-stone-50 px-4 py-3"
              >
                <p className="font-semibold text-stone-950">
                  {entry.userName} ·{' '}
                  {entry.rating
                    ? RATING_LABELS[entry.rating]
                    : entry.reportFlag
                      ? REPORT_FLAG_LABELS[entry.reportFlag]
                      : 'Note'}{' '}
                  <span className="font-normal text-stone-700">
                    ({getLocalDateString(entry.createdAt, huntTimezone)})
                  </span>
                </p>
                {entry.commentText ? <p className="mt-1 text-lg">{entry.commentText}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}
