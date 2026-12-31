export const HUNT_ROLES = ['owner', 'editor', 'viewer'] as const;
export type HuntRole = (typeof HUNT_ROLES)[number];

export const INVITE_ROLES = ['editor', 'viewer'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export const MEMORY_RULE_CATEGORIES = [
  'hard_constraint',
  'strong_preference',
  'soft_signal',
  'dislike',
] as const;
export type MemoryRuleCategory = (typeof MEMORY_RULE_CATEGORIES)[number];

export const ADAPTER_TYPES = [
  'inbound_email',
  'lihp',
  'nys_housing',
  'nyc_housing_connect',
  'housing_navigator_ma',
  'manual',
] as const;
export type AdapterType = (typeof ADAPTER_TYPES)[number];

export const INGESTION_LAST_STATUSES = ['ok', 'partial', 'error'] as const;
export type IngestionLastStatus = (typeof INGESTION_LAST_STATUSES)[number];

export const INBOUND_EMAIL_PROVIDERS = ['cloudflare', 'resend'] as const;
export type InboundEmailProvider = (typeof INBOUND_EMAIL_PROVIDERS)[number];

export const INBOUND_EMAIL_STATUSES = [
  'pending',
  'processed',
  'forwarding_confirmation',
  'failed',
  'pruned',
] as const;
export type InboundEmailStatus = (typeof INBOUND_EMAIL_STATUSES)[number];

export const SEEN_DISPOSITIONS = [
  'matched',
  'rejected_hard_filter',
  'rejected_judge',
  'expired',
] as const;
export type SeenDisposition = (typeof SEEN_DISPOSITIONS)[number];

export const JUDGE_TIERS = ['strong', 'possible', 'weak'] as const;
export type JudgeTier = (typeof JUDGE_TIERS)[number];

export const HARD_FILTER_RULE_CODES = [
  'CLOSED_OR_PAST_DEADLINE',
  'OVER_MAX_RENT',
  'TOO_FEW_BEDROOMS',
  'INELIGIBLE_AGE_RESTRICTION',
  'INELIGIBLE_INCOME_OR_AMI',
  'PETS_PROHIBITED',
  'INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE',
  'OUT_OF_JURISDICTION',
] as const;
export type HardFilterRuleCode = (typeof HARD_FILTER_RULE_CODES)[number];

/** `rejectionsByCode` key covering every Stage 2 judge rejection. */
export const JUDGE_REJECTED_CODE = 'JUDGE_REJECTED';

/** `seen_listings.reject_reason` marker for a duplicate merged into another listing. */
export const MERGED_CROSS_SOURCE_REASON = 'MERGED_CROSS_SOURCE';

export const SEEN_LISTING_OUTCOMES = [
  'saved',
  'rejected_hard_filter',
  'rejected_judge',
  'merged',
  'expired',
] as const;
export type SeenListingOutcome = (typeof SEEN_LISTING_OUTCOMES)[number];

export const OPS_SUMMARY_WINDOWS = ['30d', 'all'] as const;
export type OpsSummaryWindow = (typeof OPS_SUMMARY_WINDOWS)[number];

export const APPLICATION_STATUSES = [
  'new',
  'interested',
  'reviewing',
  'applied',
  'waitlisted',
  'passed',
  'unavailable',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const LISTING_TRIAGE_TABS = [
  'needs_review',
  'interested',
  'applied_waitlisted',
  'passed',
] as const;
export type ListingTriageTab = (typeof LISTING_TRIAGE_TABS)[number];

export const FEEDBACK_RATINGS = ['interested', 'maybe', 'not_a_fit'] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

export const FEEDBACK_REPORT_FLAGS = ['listing_gone', 'bad_data', 'scam_suspected'] as const;
export type FeedbackReportFlag = (typeof FEEDBACK_REPORT_FLAGS)[number];

export const FEEDBACK_SOURCES = ['web', 'email_link'] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];

export const PIPELINE_TRIGGERS = ['scheduled', 'manual'] as const;
export type PipelineTrigger = (typeof PIPELINE_TRIGGERS)[number];

export const AGE_TIERS = ['unspecified', 'under_55', '55_to_61', '62_to_64', '65_plus'] as const;
export type AgeTier = (typeof AGE_TIERS)[number];

export const VOUCHER_TYPES = ['section_8', 'mrvp', 'cityfheps', 'other'] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number];

export const PET_SPECIES = ['dog', 'cat', 'other'] as const;
export type PetSpecies = (typeof PET_SPECIES)[number];

export const LAUNDRY_PREFERENCES = ['in_unit', 'in_building', 'any'] as const;
export type LaundryPreference = (typeof LAUNDRY_PREFERENCES)[number];

export const EXTRACTION_CONFIDENCES = ['high', 'medium', 'low', 'unknown'] as const;
export type ExtractionConfidence = (typeof EXTRACTION_CONFIDENCES)[number];

export const UTILITY_TYPES = [
  'heat',
  'hot_water',
  'electric',
  'gas',
  'water',
  'all',
  'none',
] as const;
export type UtilityType = (typeof UTILITY_TYPES)[number];

export const AC_TYPES = ['central', 'wall_sleeve', 'window_allowed', 'none'] as const;
export type AcType = (typeof AC_TYPES)[number];

export const EXTRACTED_LAUNDRY_TYPES = ['in_unit', 'in_building', 'hookups_only', 'none'] as const;
export type ExtractedLaundryType = (typeof EXTRACTED_LAUNDRY_TYPES)[number];

export const AVAILABILITY_TYPES = [
  'immediate',
  'upcoming_date',
  'open_waitlist',
  'lottery',
  'closed',
] as const;
export type AvailabilityType = (typeof AVAILABILITY_TYPES)[number];

export const HUD_PROGRAMS = ['section_8', 'mtsp_lihtc'] as const;
export type HudProgram = (typeof HUD_PROGRAMS)[number];

export const SUPPORTED_STATES = ['NY', 'MA'] as const;
export type SupportedState = (typeof SUPPORTED_STATES)[number];
