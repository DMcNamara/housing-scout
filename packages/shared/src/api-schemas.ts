import { z } from 'zod';
import { ADAPTER_TYPES, HUNT_ROLES, INGESTION_LAST_STATUSES, INVITE_ROLES } from './enums.js';
import {
  HouseHuntMemoryDocSchema,
  IanaTimezoneSchema,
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
