import type { ApplicationStatus, FeedbackRating, FeedbackReportFlag } from '@housing-scout/shared';

/**
 * Computes the next `listings.application_status` after a feedback vote or report flag.
 * Shared by web feedback (`POST /api/hunts/:huntId/listings/:listingId/feedback`)
 * and zero-login email votes (`POST /api/email-actions/vote`).
 */
export function resolveNextStatusFromFeedback(params: {
  currentStatus: ApplicationStatus;
  rating: FeedbackRating | null;
  reportFlag: FeedbackReportFlag | null;
}): ApplicationStatus {
  const { currentStatus, rating, reportFlag } = params;
  if (!rating && reportFlag) {
    return 'unavailable';
  }
  if (reportFlag === 'listing_gone' || reportFlag === 'scam_suspected') {
    return 'unavailable';
  }
  if (rating === 'not_a_fit') {
    return 'passed';
  }
  if (rating === 'interested') {
    if (currentStatus === 'applied' || currentStatus === 'waitlisted') {
      return currentStatus;
    }
    return 'interested';
  }
  if (rating === 'maybe') {
    if (currentStatus === 'applied' || currentStatus === 'waitlisted') {
      return currentStatus;
    }
    return 'reviewing';
  }
  return currentStatus;
}
