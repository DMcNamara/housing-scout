import {
  and,
  type Database,
  desc,
  eq,
  houseHuntMembers,
  houseHunts,
  inArray,
  ingestionSources,
  isNull,
  listings,
  seenListings,
  users,
  withHuntAdvisoryLock,
} from '@housing-scout/db';
import {
  type ExtractedFeatures,
  getDigestWindowStartDate,
  getLocalDateString,
  isDeadlinePassed,
  isDigestDue,
  isValidCalendarDate,
  type JudgeTier,
} from '@housing-scout/shared';
import { type DigestListingItem, renderDailyDigestEmail } from '../email/daily-digest-email.js';
import type { EmailSender } from '../email/sender.js';
import {
  buildEmailUnsubscribeUrl,
  buildEmailVoteUrl,
  signEmailUnsubscribeToken,
  signEmailVoteToken,
} from '../email/tokens.js';

export const MAX_DIGEST_LISTINGS = 5;
export const MAX_DIGEST_POSSIBLE_BACKFILL = 3;

const ADAPTER_LABEL_FALLBACK: Record<string, string> = {
  manual: 'Manual Paste & URL Submissions',
  lihp: 'Long Island Housing Partnership (LIHP)',
  inbound_email: 'Forwarded Email Alerts',
  nys_housing: 'NY Housing Search',
  nyc_housing_connect: 'NYC Housing Connect',
  housing_navigator_ma: 'Housing Navigator MA',
};

export interface DigestSelectionResult<T> {
  selected: T[];
  strongCount: number;
  possibleCount: number;
  remainingCount: number;
}

/**
 * Selects up to 5 digest listings from eligible undigested candidates:
 * - Never includes `weak` matches.
 * - Takes up to 5 `strong` matches sorted by `(judgeScore DESC, id DESC)`.
 * - If `< 5` `strong` matches exist, backfills up to `min(3, 5 - strongCount)` `possible` matches.
 */
export function selectDigestListings<
  T extends { judgeTier: JudgeTier; judgeScore: number; id: string },
>(candidates: readonly T[]): DigestSelectionResult<T> {
  const sortDesc = (a: T, b: T): number => {
    if (b.judgeScore !== a.judgeScore) return b.judgeScore - a.judgeScore;
    if (b.id > a.id) return 1;
    if (b.id < a.id) return -1;
    return 0;
  };

  const allStrong = candidates.filter((c) => c.judgeTier === 'strong').sort(sortDesc);
  const allPossible = candidates.filter((c) => c.judgeTier === 'possible').sort(sortDesc);

  const selectedStrong = allStrong.slice(0, MAX_DIGEST_LISTINGS);
  const backfillCap =
    selectedStrong.length < MAX_DIGEST_LISTINGS
      ? Math.min(MAX_DIGEST_POSSIBLE_BACKFILL, MAX_DIGEST_LISTINGS - selectedStrong.length)
      : 0;
  const selectedPossible = allPossible.slice(0, backfillCap);

  const selected = [...selectedStrong, ...selectedPossible];
  const remainingCount =
    allStrong.length - selectedStrong.length + (allPossible.length - selectedPossible.length);

  return {
    selected,
    strongCount: selectedStrong.length,
    possibleCount: selectedPossible.length,
    remainingCount,
  };
}

function formatLocalDateLabel(instant: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(instant);
}

/** Returns `true` once a listing's confirmed application deadline has passed in the hunt timezone. */
export function hasPassedDeadline(
  listing: { applicationDeadline: Date | null; extractedFeatures: ExtractedFeatures },
  timezone: string,
  now: Date,
): boolean {
  const extracted = listing.extractedFeatures.availability.applicationDeadline;
  const isConfirmed = extracted.confidence === 'high' || extracted.confidence === 'medium';
  const deadline = listing.applicationDeadline
    ? getLocalDateString(listing.applicationDeadline, timezone)
    : isConfirmed
      ? extracted.value
      : null;
  return (
    deadline !== null && isValidCalendarDate(deadline) && isDeadlinePassed(deadline, timezone, now)
  );
}

const EMAIL_ADDRESS_RE = /[^\s<>"'(),:;]+@[^\s<>"'(),:;]+/g;

/** Copies a send error without recipient addresses, which mail servers often echo back. */
function redactSendError(err: unknown): Error {
  const redact = (value: string) => value.replace(EMAIL_ADDRESS_RE, '[email]');
  const source = err instanceof Error ? err : new Error(String(err));
  const safe = new Error(redact(source.message));
  safe.name = source.name;
  if (source.stack) safe.stack = redact(source.stack);
  return safe;
}

export interface DigestRecipientError {
  userId: string;
  message: string;
}

export interface SendHuntDailyDigestOptions {
  huntId: string;
  emailSender: EmailSender;
  appBaseUrl: string;
  emailActionSecret: string;
  now?: () => Date;
  windowMinutes?: number;
  onError?: (err: unknown, context: { huntId: string; userId: string }) => void;
}

export type HuntDigestResult =
  | {
      huntId: string;
      status: 'skipped_locked' | 'skipped_inactive' | 'skipped_outside_window';
    }
  | {
      huntId: string;
      status: 'skipped_already_sent' | 'skipped_no_listings' | 'skipped_no_recipients';
      windowStartLocalDate: string;
    }
  | {
      huntId: string;
      status: 'sent' | 'failed';
      windowStartLocalDate: string;
      listingsIncluded: number;
      strongCount: number;
      possibleCount: number;
      remainingCount: number;
      recipientsSent: number;
      recipientsFailed: number;
      errors: DigestRecipientError[];
    };

/**
 * Evaluates a hunt's DST-safe 2-hour local delivery window and dispatches its daily
 * digest email to subscribed members under a per-hunt `pg_try_advisory_lock`.
 */
export async function sendHuntDailyDigest(
  db: Database,
  options: SendHuntDailyDigestOptions,
): Promise<HuntDigestResult> {
  const { huntId, emailSender, appBaseUrl, emailActionSecret, windowMinutes, onError } = options;

  const lockResult = await withHuntAdvisoryLock(db, huntId, async (): Promise<HuntDigestResult> => {
    const [hunt] = await db.select().from(houseHunts).where(eq(houseHunts.id, huntId)).limit(1);
    if (!hunt?.isActive) {
      return { huntId, status: 'skipped_inactive' };
    }

    const now = options.now?.() ?? new Date();
    const windowStartLocalDate = getDigestWindowStartDate({
      digestTimeLocal: hunt.digestTimeLocal,
      timezone: hunt.timezone,
      windowMinutes,
      now,
    });
    if (windowStartLocalDate === null) {
      return { huntId, status: 'skipped_outside_window' };
    }

    const due = isDigestDue({
      digestTimeLocal: hunt.digestTimeLocal,
      timezone: hunt.timezone,
      lastDigestSentLocalDate: hunt.lastDigestSentLocalDate,
      windowMinutes,
      now,
    });
    if (!due) {
      return { huntId, status: 'skipped_already_sent', windowStartLocalDate };
    }

    const candidateRows = await db
      .select({
        id: listings.id,
        title: listings.title,
        municipality: listings.municipality,
        state: listings.state,
        sourceType: listings.sourceType,
        sourceLabel: ingestionSources.label,
        url: listings.url,
        judgeScore: listings.judgeScore,
        judgeTier: listings.judgeTier,
        judgeSummary: listings.judgeSummary,
        judgePros: listings.judgePros,
        judgeCons: listings.judgeCons,
        verifyWithLandlord: listings.verifyWithLandlord,
        extractedFeatures: listings.extractedFeatures,
        applicationDeadline: listings.applicationDeadline,
      })
      .from(listings)
      .leftJoin(seenListings, eq(listings.seenListingId, seenListings.id))
      .leftJoin(ingestionSources, eq(seenListings.sourceId, ingestionSources.id))
      .where(
        and(
          eq(listings.huntId, hunt.id),
          inArray(listings.applicationStatus, ['new', 'reviewing']),
          inArray(listings.judgeTier, ['strong', 'possible']),
          isNull(listings.notifiedAt),
        ),
      )
      .orderBy(desc(listings.judgeScore), desc(listings.id));

    const selection = selectDigestListings(
      candidateRows.filter((row) => !hasPassedDeadline(row, hunt.timezone, now)),
    );
    if (selection.selected.length === 0) {
      return { huntId, status: 'skipped_no_listings', windowStartLocalDate };
    }

    const recipients = await db
      .select({
        userId: houseHuntMembers.userId,
        role: houseHuntMembers.role,
        name: users.name,
        email: users.email,
      })
      .from(houseHuntMembers)
      .innerJoin(users, eq(houseHuntMembers.userId, users.id))
      .where(
        and(eq(houseHuntMembers.huntId, hunt.id), eq(houseHuntMembers.digestSubscribed, true)),
      );

    if (recipients.length === 0) {
      return { huntId, status: 'skipped_no_recipients', windowStartLocalDate };
    }

    const normalizedBaseUrl = appBaseUrl.replace(/\/+$/, '');
    const feedUrl = `${normalizedBaseUrl}/hunts/${hunt.id}`;
    const localDateLabel = formatLocalDateLabel(now, hunt.timezone);

    let recipientsSent = 0;
    let recipientsFailed = 0;
    const errors: DigestRecipientError[] = [];

    for (const recipient of recipients) {
      try {
        const canVote = recipient.role === 'owner' || recipient.role === 'editor';
        const unsubscribeToken = signEmailUnsubscribeToken(
          { huntId: hunt.id, userId: recipient.userId },
          emailActionSecret,
          now,
        );
        const unsubscribeUrl = buildEmailUnsubscribeUrl(normalizedBaseUrl, unsubscribeToken);

        const digestListings: DigestListingItem[] = selection.selected.map((row) => ({
          id: row.id,
          title: row.title,
          municipality: row.municipality,
          state: row.state,
          sourceLabel: row.sourceLabel ?? ADAPTER_LABEL_FALLBACK[row.sourceType] ?? row.sourceType,
          url: row.url,
          judgeScore: row.judgeScore,
          judgeTier: row.judgeTier,
          judgeSummary: row.judgeSummary,
          judgePros: row.judgePros,
          judgeCons: row.judgeCons,
          verifyWithLandlord: row.verifyWithLandlord,
          extractedFeatures: row.extractedFeatures,
          applicationDeadline: row.applicationDeadline,
          ...(canVote
            ? {
                voteUrls: {
                  interested: buildEmailVoteUrl(
                    normalizedBaseUrl,
                    signEmailVoteToken(
                      {
                        huntId: hunt.id,
                        listingId: row.id,
                        userId: recipient.userId,
                        rating: 'interested',
                      },
                      emailActionSecret,
                      now,
                    ),
                  ),
                  maybe: buildEmailVoteUrl(
                    normalizedBaseUrl,
                    signEmailVoteToken(
                      {
                        huntId: hunt.id,
                        listingId: row.id,
                        userId: recipient.userId,
                        rating: 'maybe',
                      },
                      emailActionSecret,
                      now,
                    ),
                  ),
                  notAFit: buildEmailVoteUrl(
                    normalizedBaseUrl,
                    signEmailVoteToken(
                      {
                        huntId: hunt.id,
                        listingId: row.id,
                        userId: recipient.userId,
                        rating: 'not_a_fit',
                      },
                      emailActionSecret,
                      now,
                    ),
                  ),
                },
              }
            : {}),
        }));

        const rendered = await renderDailyDigestEmail({
          huntName: hunt.name,
          recipientName: recipient.name,
          huntTimezone: hunt.timezone,
          localDateLabel,
          feedUrl,
          unsubscribeUrl,
          canVote,
          remainingCount: selection.remainingCount,
          listings: digestListings,
        });

        await emailSender.send({
          to: recipient.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          headers: {
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
          // A retry after a crash before the sent-state update below must not re-deliver.
          idempotencyKey: `daily-digest/${hunt.id}/${recipient.userId}/${windowStartLocalDate}`,
        });
        recipientsSent += 1;
      } catch (err) {
        recipientsFailed += 1;
        const safeError = redactSendError(err);
        errors.push({ userId: recipient.userId, message: safeError.message });
        onError?.(safeError, { huntId: hunt.id, userId: recipient.userId });
      }
    }

    if (recipientsSent === 0) {
      return {
        huntId,
        status: 'failed',
        windowStartLocalDate,
        listingsIncluded: selection.selected.length,
        strongCount: selection.strongCount,
        possibleCount: selection.possibleCount,
        remainingCount: selection.remainingCount,
        recipientsSent,
        recipientsFailed,
        errors,
      };
    }

    const selectedIds = selection.selected.map((row) => row.id);
    await db.transaction(async (tx) => {
      await tx
        .update(listings)
        .set({ notifiedAt: now, updatedAt: now })
        .where(and(eq(listings.huntId, hunt.id), inArray(listings.id, selectedIds)));

      await tx
        .update(houseHunts)
        .set({ lastDigestSentLocalDate: windowStartLocalDate, updatedAt: now })
        .where(eq(houseHunts.id, hunt.id));
    });

    return {
      huntId,
      status: 'sent',
      windowStartLocalDate,
      listingsIncluded: selection.selected.length,
      strongCount: selection.strongCount,
      possibleCount: selection.possibleCount,
      remainingCount: selection.remainingCount,
      recipientsSent,
      recipientsFailed,
      errors,
    };
  });

  if (!lockResult.acquired) {
    return { huntId, status: 'skipped_locked' };
  }
  return lockResult.result;
}
