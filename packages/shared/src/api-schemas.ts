import { z } from 'zod';
import {
  ADAPTER_TYPES,
  APPLICATION_STATUSES,
  FEEDBACK_RATINGS,
  FEEDBACK_REPORT_FLAGS,
  FEEDBACK_SOURCES,
  HARD_FILTER_RULE_CODES,
  HUNT_ROLES,
  INGESTION_LAST_STATUSES,
  INVITE_ROLES,
  JUDGE_TIERS,
  LISTING_TRIAGE_TABS,
  OPS_SUMMARY_WINDOWS,
  PIPELINE_TRIGGERS,
  SEEN_LISTING_OUTCOMES,
} from './enums.js';
import {
  ExtractedFeaturesSchema,
  HouseHuntMemoryDocSchema,
  IanaTimezoneSchema,
  JudgeEvaluationSchema,
  LocalTimeHHMMSchema,
  StructuredCriteriaSchema,
} from './schemas.js';

function hasUniqueRuleIds(rules: ReadonlyArray<{ ruleId: string }>): boolean {
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.ruleId)) {
      return false;
    }
    seen.add(rule.ruleId);
  }
  return true;
}

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});
export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

export const HuntIdParamsSchema = z.object({
  huntId: z.string().uuid(),
});
export type HuntIdParams = z.infer<typeof HuntIdParamsSchema>;

export const HuntMemberParamsSchema = z.object({
  huntId: z.string().uuid(),
  memberId: z.string().uuid(),
});
export type HuntMemberParams = z.infer<typeof HuntMemberParamsSchema>;

export const PreviewPreferencesRequestSchema = z.object({
  structuredCriteria: StructuredCriteriaSchema,
  freeFormGoals: z.string().max(4000).default(''),
});
export type PreviewPreferencesRequest = z.infer<typeof PreviewPreferencesRequestSchema>;

export const PreviewPreferencesResponseSchema = z.object({
  preferencesDoc: HouseHuntMemoryDocSchema,
  renderedPrompt: z.string().min(1),
});
export type PreviewPreferencesResponse = z.infer<typeof PreviewPreferencesResponseSchema>;

export const CreateHuntRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  timezone: IanaTimezoneSchema.optional(),
  digestTimeLocal: LocalTimeHHMMSchema.optional(),
  structuredCriteria: StructuredCriteriaSchema,
  freeFormGoals: z.string().max(4000).default(''),
  preferencesOverride: HouseHuntMemoryDocSchema.refine((doc) => hasUniqueRuleIds(doc.rules), {
    error: 'Rule IDs must be unique.',
    path: ['rules'],
  }).optional(),
});
export type CreateHuntRequest = z.infer<typeof CreateHuntRequestSchema>;

export const UpdateHuntCriteriaRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    structuredCriteria: StructuredCriteriaSchema.optional(),
    timezone: IanaTimezoneSchema.optional(),
    digestTimeLocal: LocalTimeHHMMSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.structuredCriteria !== undefined ||
      data.timezone !== undefined ||
      data.digestTimeLocal !== undefined,
    { error: 'At least one field must be provided to update criteria.' },
  );
export type UpdateHuntCriteriaRequest = z.infer<typeof UpdateHuntCriteriaRequestSchema>;

export const UpdateHuntPreferencesRequestSchema = HouseHuntMemoryDocSchema.refine(
  (doc) => hasUniqueRuleIds(doc.rules),
  {
    error: 'Rule IDs must be unique.',
    path: ['rules'],
  },
);
export type UpdateHuntPreferencesRequest = z.infer<typeof UpdateHuntPreferencesRequestSchema>;

export const AddMemberRequestSchema = z.object({
  email: z.string().trim().email().max(320),
  role: z.enum(INVITE_ROLES),
  digestSubscribed: z.boolean().default(true),
  sendNotificationEmail: z.boolean().default(true),
});
export type AddMemberRequest = z.infer<typeof AddMemberRequestSchema>;

export const UpdateMemberRequestSchema = z
  .object({
    digestSubscribed: z.boolean().optional(),
    role: z.enum(INVITE_ROLES).optional(),
  })
  .refine((data) => data.digestSubscribed !== undefined || data.role !== undefined, {
    error: 'At least one field (digestSubscribed or role) must be provided.',
  });
export type UpdateMemberRequest = z.infer<typeof UpdateMemberRequestSchema>;

// ---------------------------------------------------------------------------
// Response DTO schemas (no transforms/defaults; matches fastify-type-provider-zod v7 z.output<T>)
// ---------------------------------------------------------------------------

export const HuntMatchCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  needsReview: z.number().int().nonnegative(),
  strong: z.number().int().nonnegative(),
  possible: z.number().int().nonnegative(),
});
export type HuntMatchCounts = z.infer<typeof HuntMatchCountsSchema>;

export const HuntSummaryDtoSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  role: z.enum(HUNT_ROLES),
  timezone: z.string(),
  digestTimeLocal: z.string(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  matchCounts: HuntMatchCountsSchema,
});
export type HuntSummaryDto = z.infer<typeof HuntSummaryDtoSchema>;

export const ListHuntsResponseSchema = z.object({
  hunts: z.array(HuntSummaryDtoSchema),
});
export type ListHuntsResponse = z.infer<typeof ListHuntsResponseSchema>;

export const HuntMemberDtoSchema = z.object({
  id: z.string().uuid(),
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(HUNT_ROLES),
  digestSubscribed: z.boolean(),
  joinedAt: z.string(),
});
export type HuntMemberDto = z.infer<typeof HuntMemberDtoSchema>;

export const AllowedEmailDtoSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  role: z.enum(INVITE_ROLES),
  digestSubscribed: z.boolean(),
  invitedByUserId: z.string().nullable(),
  createdAt: z.string(),
});
export type AllowedEmailDto = z.infer<typeof AllowedEmailDtoSchema>;

export const IngestionSourceSummaryDtoSchema = z.object({
  id: z.string().uuid(),
  adapterType: z.enum(ADAPTER_TYPES),
  label: z.string(),
  enabled: z.boolean(),
  lastRunAt: z.string().nullable(),
  lastStatus: z.enum(INGESTION_LAST_STATUSES).nullable(),
  createdAt: z.string(),
});
export type IngestionSourceSummaryDto = z.infer<typeof IngestionSourceSummaryDtoSchema>;

export const HuntRecordDtoSchema = z.object({
  id: z.string().uuid(),
  ownerId: z.string(),
  name: z.string(),
  role: z.enum(HUNT_ROLES),
  structuredCriteria: StructuredCriteriaSchema,
  preferencesDoc: HouseHuntMemoryDocSchema,
  renderedPrompt: z.string(),
  timezone: z.string(),
  digestTimeLocal: z.string(),
  lastDigestSentLocalDate: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type HuntRecordDto = z.infer<typeof HuntRecordDtoSchema>;

export const HuntDetailResponseSchema = z.object({
  hunt: HuntRecordDtoSchema,
  members: z.array(HuntMemberDtoSchema),
  allowedEmails: z.array(AllowedEmailDtoSchema).optional(),
  sources: z.array(IngestionSourceSummaryDtoSchema),
});
export type HuntDetailResponse = z.infer<typeof HuntDetailResponseSchema>;

export const UpdateHuntCriteriaResponseSchema = z.object({
  hunt: HuntRecordDtoSchema,
});
export type UpdateHuntCriteriaResponse = z.infer<typeof UpdateHuntCriteriaResponseSchema>;

export const UpdateHuntPreferencesResponseSchema = z.object({
  preferencesDoc: HouseHuntMemoryDocSchema,
  renderedPrompt: z.string(),
  updatedAt: z.string(),
});
export type UpdateHuntPreferencesResponse = z.infer<typeof UpdateHuntPreferencesResponseSchema>;

export const AddMemberResponseSchema = z.object({
  status: z.enum(['added_member', 'existing_member', 'allowlisted']),
  member: HuntMemberDtoSchema.optional(),
  allowedEmail: AllowedEmailDtoSchema.optional(),
});
export type AddMemberResponse = z.infer<typeof AddMemberResponseSchema>;

export const UpdateMemberResponseSchema = z.object({
  kind: z.enum(['member', 'allowed_email']),
  member: HuntMemberDtoSchema.optional(),
  allowedEmail: AllowedEmailDtoSchema.optional(),
});
export type UpdateMemberResponse = z.infer<typeof UpdateMemberResponseSchema>;

export const DeleteMemberResponseSchema = z.object({
  deleted: z.literal(true),
  id: z.string().uuid(),
  kind: z.enum(['member', 'allowed_email']),
});
export type DeleteMemberResponse = z.infer<typeof DeleteMemberResponseSchema>;

// ---------------------------------------------------------------------------
// M5 — Listing Feed, Manual Ingestion, Status & Feedback
// ---------------------------------------------------------------------------

export const HuntListingParamsSchema = z.object({
  huntId: z.string().uuid(),
  listingId: z.string().uuid(),
});
export type HuntListingParams = z.infer<typeof HuntListingParamsSchema>;

export const HardFilterFailureDtoSchema = z.object({
  ruleCode: z.enum(HARD_FILTER_RULE_CODES),
  reason: z.string(),
});
export type HardFilterFailureDto = z.infer<typeof HardFilterFailureDtoSchema>;

export const ListingFeedbackDtoSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().nullable(),
  userName: z.string(),
  rating: z.enum(FEEDBACK_RATINGS).nullable(),
  reportFlag: z.enum(FEEDBACK_REPORT_FLAGS).nullable(),
  commentText: z.string().nullable(),
  source: z.enum(FEEDBACK_SOURCES),
  createdAt: z.string(),
});
export type ListingFeedbackDto = z.infer<typeof ListingFeedbackDtoSchema>;

export const ListingCardDtoSchema = z.object({
  id: z.string().uuid(),
  huntId: z.string().uuid(),
  seenListingId: z.string().uuid(),
  sourceType: z.enum(ADAPTER_TYPES),
  sourceLabel: z.string(),
  url: z.string().nullable(),
  alternateUrls: z.array(z.string()),
  title: z.string(),
  address: z.string().nullable(),
  municipality: z.string().nullable(),
  state: z.string().nullable(),
  postalCode: z.string().nullable(),
  extractedFeatures: ExtractedFeaturesSchema,
  judgeScore: z.number().int().min(0).max(100),
  judgeTier: z.enum(JUDGE_TIERS),
  judgeSummary: z.string(),
  judgePros: z.array(z.string()),
  judgeCons: z.array(z.string()),
  verifyWithLandlord: z.array(z.string()),
  applicationStatus: z.enum(APPLICATION_STATUSES),
  applicationDeadline: z.string().nullable(),
  notifiedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  feedback: z.array(ListingFeedbackDtoSchema),
});
export type ListingCardDto = z.infer<typeof ListingCardDtoSchema>;

export const ListingTabCountsSchema = z.object({
  needsReview: z.number().int().nonnegative(),
  interested: z.number().int().nonnegative(),
  appliedWaitlisted: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
});
export type ListingTabCounts = z.infer<typeof ListingTabCountsSchema>;

export const ListListingsQuerySchema = z.object({
  tab: z.enum(LISTING_TRIAGE_TABS).optional(),
  status: z.string().optional(),
  tier: z.enum(JUDGE_TIERS).optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListListingsQuery = z.infer<typeof ListListingsQuerySchema>;

export const ListListingsResponseSchema = z.object({
  listings: z.array(ListingCardDtoSchema),
  nextCursor: z.string().nullable(),
  tabCounts: ListingTabCountsSchema,
});
export type ListListingsResponse = z.infer<typeof ListListingsResponseSchema>;

export const UpdateListingStatusRequestSchema = z.object({
  applicationStatus: z.enum(APPLICATION_STATUSES),
});
export type UpdateListingStatusRequest = z.infer<typeof UpdateListingStatusRequestSchema>;

export const UpdateListingStatusResponseSchema = z.object({
  listing: ListingCardDtoSchema,
  tabCounts: ListingTabCountsSchema,
});
export type UpdateListingStatusResponse = z.infer<typeof UpdateListingStatusResponseSchema>;

export const CreateListingFeedbackRequestSchema = z
  .object({
    rating: z.enum(FEEDBACK_RATINGS).nullable().optional(),
    commentText: z.string().trim().max(2000).nullable().optional(),
    reportFlag: z.enum(FEEDBACK_REPORT_FLAGS).nullable().optional(),
  })
  .refine((data) => Boolean(data.rating || data.reportFlag), {
    error: 'Please choose a rating or a report reason.',
  });
export type CreateListingFeedbackRequest = z.infer<typeof CreateListingFeedbackRequestSchema>;

export const CreateListingFeedbackResponseSchema = z.object({
  feedback: ListingFeedbackDtoSchema,
  listing: ListingCardDtoSchema,
  tabCounts: ListingTabCountsSchema,
});
export type CreateListingFeedbackResponse = z.infer<typeof CreateListingFeedbackResponseSchema>;

export const ManualListingRequestSchema = z
  .object({
    url: z.string().trim().url().max(2048).optional(),
    rawText: z.string().trim().min(20).max(65_536).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    forcePersist: z.boolean().default(false),
  })
  .refine((data) => Boolean(data.url || data.rawText), {
    error: 'Please provide either a listing website link or pasted listing text.',
  });
export type ManualListingRequest = z.infer<typeof ManualListingRequestSchema>;

export const ManualListingPersistedResponseSchema = z.object({
  outcome: z.literal('persisted'),
  listing: ListingCardDtoSchema,
  hardFilterWarnings: z.array(HardFilterFailureDtoSchema),
  tabCounts: ListingTabCountsSchema,
});

export const ManualListingRejectedHardFilterResponseSchema = z.object({
  outcome: z.literal('rejected_hard_filter'),
  title: z.string(),
  url: z.string().nullable(),
  extractedFeatures: ExtractedFeaturesSchema,
  rejectRuleCode: z.enum(HARD_FILTER_RULE_CODES),
  rejectReason: z.string(),
  failures: z.array(HardFilterFailureDtoSchema),
});

export const ManualListingRejectedJudgeResponseSchema = z.object({
  outcome: z.literal('rejected_judge'),
  title: z.string(),
  url: z.string().nullable(),
  extractedFeatures: ExtractedFeaturesSchema,
  evaluation: JudgeEvaluationSchema,
  hardFilterWarnings: z.array(HardFilterFailureDtoSchema),
});

export const ManualListingResponseSchema = z.discriminatedUnion('outcome', [
  ManualListingPersistedResponseSchema,
  ManualListingRejectedHardFilterResponseSchema,
  ManualListingRejectedJudgeResponseSchema,
]);
export type ManualListingResponse = z.infer<typeof ManualListingResponseSchema>;

// ---------------------------------------------------------------------------
// M6 — Ingestion Sources, Pipeline Runs & Owner Ops
// ---------------------------------------------------------------------------

export const HuntSourceParamsSchema = z.object({
  huntId: z.string().uuid(),
  sourceId: z.string().uuid(),
});
export type HuntSourceParams = z.infer<typeof HuntSourceParamsSchema>;

export const IngestionSourceDetailDtoSchema = z.object({
  id: z.string().uuid(),
  adapterType: z.enum(ADAPTER_TYPES),
  label: z.string(),
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  lastRunAt: z.string().nullable(),
  lastStatus: z.enum(INGESTION_LAST_STATUSES).nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
});
export type IngestionSourceDetailDto = z.infer<typeof IngestionSourceDetailDtoSchema>;

export const ForwardingConfirmationDtoSchema = z.object({
  receivedAt: z.string(),
  confirmationCode: z.string().nullable(),
  confirmationUrl: z.string().nullable(),
});
export type ForwardingConfirmationDto = z.infer<typeof ForwardingConfirmationDtoSchema>;

export const InboundEmailSetupDtoSchema = z.object({
  alias: z.string(),
  address: z.string().nullable(),
  dailyLimit: z.number().int().positive(),
  receivedToday: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  latestForwardingConfirmation: ForwardingConfirmationDtoSchema.nullable(),
});
export type InboundEmailSetupDto = z.infer<typeof InboundEmailSetupDtoSchema>;

export const ListSourcesResponseSchema = z.object({
  sources: z.array(IngestionSourceDetailDtoSchema),
  inboundEmail: InboundEmailSetupDtoSchema.optional(),
});
export type ListSourcesResponse = z.infer<typeof ListSourcesResponseSchema>;

export const CreateSourceRequestSchema = z.object({
  adapterType: z.enum(ADAPTER_TYPES),
  label: z.string().trim().min(1).max(120),
  config: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean().default(true),
});
export type CreateSourceRequest = z.infer<typeof CreateSourceRequestSchema>;

export const CreateSourceResponseSchema = z.object({
  source: IngestionSourceDetailDtoSchema,
});
export type CreateSourceResponse = z.infer<typeof CreateSourceResponseSchema>;

export const UpdateSourceRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (data) => data.label !== undefined || data.config !== undefined || data.enabled !== undefined,
    { error: 'At least one field (label, config, or enabled) must be provided.' },
  );
export type UpdateSourceRequest = z.infer<typeof UpdateSourceRequestSchema>;

export const UpdateSourceResponseSchema = z.object({
  source: IngestionSourceDetailDtoSchema,
});
export type UpdateSourceResponse = z.infer<typeof UpdateSourceResponseSchema>;

export const PipelineRunStatsDtoSchema = z.object({
  fetched: z.number().int().nonnegative(),
  skippedSeen: z.number().int().nonnegative(),
  extracted: z.number().int().nonnegative(),
  rejectedHardFilter: z.number().int().nonnegative(),
  judged: z.number().int().nonnegative(),
  persistedStrong: z.number().int().nonnegative(),
  persistedPossible: z.number().int().nonnegative(),
  // Absent on runs recorded before M8, so callers can tell "not recorded" from zero.
  rejectedJudge: z.number().int().nonnegative().optional(),
  persistedWeak: z.number().int().nonnegative().optional(),
  rejectionsByCode: z.record(z.string(), z.number().int().nonnegative()).optional(),
  adapterTypes: z.array(z.enum(ADAPTER_TYPES)).optional(),
});
export type PipelineRunStatsDto = z.infer<typeof PipelineRunStatsDtoSchema>;

export const PipelineStageUsageDtoSchema = z.object({
  modelId: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});
export type PipelineStageUsageDto = z.infer<typeof PipelineStageUsageDtoSchema>;

export const PipelineTokenUsageDtoSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  byStage: z.object({
    emailSplit: PipelineStageUsageDtoSchema.optional(),
    stage1: PipelineStageUsageDtoSchema.optional(),
    stage2: PipelineStageUsageDtoSchema.optional(),
  }),
});
export type PipelineTokenUsageDto = z.infer<typeof PipelineTokenUsageDtoSchema>;

export const PipelineRunErrorDtoSchema = z.object({
  sourceId: z.string().optional(),
  adapterType: z.enum(ADAPTER_TYPES).optional(),
  externalId: z.string().optional(),
  stage: z.string(),
  code: z.string(),
  message: z.string(),
});
export type PipelineRunErrorDto = z.infer<typeof PipelineRunErrorDtoSchema>;

export const PipelineRunDtoSchema = z.object({
  id: z.string().uuid(),
  huntId: z.string().uuid(),
  trigger: z.enum(PIPELINE_TRIGGERS),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  stats: PipelineRunStatsDtoSchema,
  tokenUsage: PipelineTokenUsageDtoSchema,
  errors: z.array(PipelineRunErrorDtoSchema),
});
export type PipelineRunDto = z.infer<typeof PipelineRunDtoSchema>;

export const MonthlyBudgetSummaryDtoSchema = z.object({
  allowed: z.boolean(),
  spentUsd: z.number().nonnegative(),
  budgetUsd: z.number().nonnegative(),
  remainingUsd: z.number().nonnegative(),
});
export type MonthlyBudgetSummaryDto = z.infer<typeof MonthlyBudgetSummaryDtoSchema>;

export const TriggerRunRequestSchema = z
  .object({
    sourceIds: z.array(z.string().uuid()).min(1).max(50).optional(),
  })
  .optional();
export type TriggerRunRequest = z.infer<typeof TriggerRunRequestSchema>;

export const TriggerRunResponseSchema = z.object({
  run: PipelineRunDtoSchema,
});
export type TriggerRunResponse = z.infer<typeof TriggerRunResponseSchema>;

export const ListRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListRunsQuery = z.infer<typeof ListRunsQuerySchema>;

export const ListRunsResponseSchema = z.object({
  runs: z.array(PipelineRunDtoSchema),
  monthlyBudget: MonthlyBudgetSummaryDtoSchema,
});
export type ListRunsResponse = z.infer<typeof ListRunsResponseSchema>;

// ---------------------------------------------------------------------------
// M8 — Hunt Monitoring (owner only)
// ---------------------------------------------------------------------------

/** Most recent feedback entries returned by the ops summary. */
export const OPS_RECENT_FEEDBACK_LIMIT = 100;

const countSchema = z.number().int().nonnegative();

export const OpsSummaryQuerySchema = z.object({
  window: z.enum(OPS_SUMMARY_WINDOWS).default('30d'),
});
export type OpsSummaryQuery = z.infer<typeof OpsSummaryQuerySchema>;

export const OpsFeedbackItemSchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string(),
  userName: z.string().nullable(),
  source: z.enum(FEEDBACK_SOURCES),
  listingId: z.string().uuid(),
  listingTitle: z.string(),
  rating: z.enum(FEEDBACK_RATINGS).nullable(),
  reportFlag: z.enum(FEEDBACK_REPORT_FLAGS).nullable(),
  commentText: z.string().nullable(),
});
export type OpsFeedbackItem = z.infer<typeof OpsFeedbackItemSchema>;

export const OpsSummaryResponseSchema = z.object({
  window: z.enum(OPS_SUMMARY_WINDOWS),
  runs: z.object({
    total: countSchema,
    scheduled: countSchema,
    manual: countSchema,
    withErrors: countSchema,
    lastStartedAt: z.string().nullable(),
    fetched: countSchema,
    skippedSeen: countSchema,
    extracted: countSchema,
    rejectedHardFilter: countSchema,
    rejectedJudge: countSchema,
    saved: countSchema,
    rejectionsByCode: z.array(z.object({ code: z.string(), count: countSchema })),
    withoutBreakdown: countSchema,
  }),
  listings: z.object({
    tracked: countSchema,
    tabCounts: ListingTabCountsSchema,
  }),
  digest: z.object({
    lastSentLocalDate: z.string().nullable(),
    subscriberCount: countSchema,
  }),
  feedback: z.object({
    total: countSchema,
    bySource: z.object({ web: countSchema, email_link: countSchema }),
    byRating: z.object({ interested: countSchema, maybe: countSchema, not_a_fit: countSchema }),
    byReportFlag: z.object({
      listing_gone: countSchema,
      bad_data: countSchema,
      scam_suspected: countSchema,
    }),
    recent: z.array(OpsFeedbackItemSchema).max(OPS_RECENT_FEEDBACK_LIMIT),
  }),
});
export type OpsSummaryResponse = z.infer<typeof OpsSummaryResponseSchema>;

export const ListSeenListingsQuerySchema = z.object({
  outcome: z.enum(['saved', 'rejected_hard_filter', 'rejected_judge', 'merged']).optional(),
  sourceId: z.string().uuid().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export type ListSeenListingsQuery = z.infer<typeof ListSeenListingsQuerySchema>;

export const SeenListingDtoSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  sourceLabel: z.string(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  outcome: z.enum(SEEN_LISTING_OUTCOMES),
  rejectReason: z.string().nullable(),
  judgeScore: z.number().int().min(0).max(100).nullable(),
  judgeSummary: z.string().nullable(),
  extractedFeatures: ExtractedFeaturesSchema.nullable(),
  listingId: z.string().uuid().nullable(),
  applicationStatus: z.enum(APPLICATION_STATUSES).nullable(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
});
export type SeenListingDto = z.infer<typeof SeenListingDtoSchema>;

export const ListSeenListingsResponseSchema = z.object({
  items: z.array(SeenListingDtoSchema),
  nextCursor: z.string().uuid().nullable(),
});
export type ListSeenListingsResponse = z.infer<typeof ListSeenListingsResponseSchema>;
