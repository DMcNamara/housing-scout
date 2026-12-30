import {
  type AdapterType,
  type FeedbackRating,
  type FeedbackReportFlag,
  type HardFilterRuleCode,
  JUDGE_REJECTED_CODE,
  type SeenListingOutcome,
} from '@housing-scout/shared';

const REJECTION_LABELS: Record<HardFilterRuleCode | typeof JUDGE_REJECTED_CODE, string> = {
  CLOSED_OR_PAST_DEADLINE: 'Closed or past the deadline',
  OVER_MAX_RENT: 'Rent too high',
  TOO_FEW_BEDROOMS: 'Too few bedrooms',
  INELIGIBLE_AGE_RESTRICTION: 'Age requirement not met',
  INELIGIBLE_INCOME_OR_AMI: 'Income or household size limits not met',
  PETS_PROHIBITED: 'Pets not allowed',
  INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE: 'Missing a required feature (such as an elevator)',
  OUT_OF_JURISDICTION: 'Outside the search area',
  [JUDGE_REJECTED_CODE]: 'Rejected by AI review',
};

export function rejectionLabel(code: string): string {
  return (REJECTION_LABELS as Record<string, string>)[code] ?? code;
}

/** Turns a stored `reject_reason` (`CODE: detail` or `JUDGE_SCORE_n`) into readable text. */
export function describeRejectReason(reason: string | null): string | null {
  if (!reason || reason.startsWith('JUDGE_SCORE_')) return null;
  const separator = reason.indexOf(': ');
  return separator === -1 ? rejectionLabel(reason) : reason.slice(separator + 2);
}

export const OUTCOME_LABELS: Record<SeenListingOutcome, string> = {
  saved: 'Saved',
  rejected_hard_filter: 'Rejected by rules',
  rejected_judge: 'Rejected by AI review',
  merged: 'Duplicate of another listing',
  expired: 'Expired',
};

export const SHORT_ADAPTER_LABELS: Record<AdapterType, string> = {
  lihp: 'LIHP',
  manual: 'Pasted listing',
  inbound_email: 'Email alerts',
  nys_housing: 'NY Housing Search',
  nyc_housing_connect: 'NYC Housing Connect',
  housing_navigator_ma: 'Housing Navigator MA',
};

export const RATING_LABELS: Record<FeedbackRating, string> = {
  interested: 'Interested',
  maybe: 'Maybe',
  not_a_fit: 'Not a Fit',
};

export const REPORT_FLAG_LABELS: Record<FeedbackReportFlag, string> = {
  listing_gone: 'Reported: listing gone',
  bad_data: 'Reported: incorrect info',
  scam_suspected: 'Reported: possible scam',
};
