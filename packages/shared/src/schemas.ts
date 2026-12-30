import { z } from 'zod';
import {
  AC_TYPES,
  AGE_TIERS,
  AVAILABILITY_TYPES,
  EXTRACTED_LAUNDRY_TYPES,
  EXTRACTION_CONFIDENCES,
  JUDGE_TIERS,
  type JudgeTier,
  LAUNDRY_PREFERENCES,
  MEMORY_RULE_CATEGORIES,
  PET_SPECIES,
  SUPPORTED_STATES,
  UTILITY_TYPES,
  VOUCHER_TYPES,
} from './enums.js';
import { isValidIanaTimezone, isValidLocalTimeHHMM } from './timezone.js';

export const IanaTimezoneSchema = z.string().min(1).refine(isValidIanaTimezone, {
  error: 'Must be a valid IANA timezone identifier (e.g., America/New_York)',
});

export const LocalTimeHHMMSchema = z.string().refine(isValidLocalTimeHHMM, {
  error: 'Must be a 24-hour local time in HH:mm format (e.g., 08:00)',
});

export const JurisdictionSchema = z.object({
  state: z.enum(SUPPORTED_STATES),
  countyOrBorough: z.string().min(1).max(100).optional(),
  municipalities: z.array(z.string().min(1).max(100)).optional(),
});

export const PetsCriteriaSchema = z.object({
  required: z.boolean(),
  species: z.array(z.enum(PET_SPECIES)).optional(),
  maxWeightLbs: z.number().positive().max(300).optional(),
  isServiceOrEsa: z.boolean().optional(),
});

export const AccessibilityCriteriaSchema = z.object({
  stepFreeEntranceRequired: z.boolean(),
  elevatorOrGroundFloorRequired: z.boolean(),
  adaBathroomRequired: z.boolean(),
});

export const AmenitiesCriteriaSchema = z.object({
  laundry: z.enum(LAUNDRY_PREFERENCES),
  parkingRequired: z.boolean(),
  centralAcPreferred: z.boolean(),
  nearTransitPreferred: z.boolean(),
});

export const EligibilityCriteriaSchema = z.object({
  householdSize: z.number().int().min(1).max(8),
  ageTier: z.enum(AGE_TIERS),
  applicantAge: z.number().int().min(18).max(120).optional(),
  /** STRICT PRIVACY: checked locally against `hud_income_limits`; NEVER sent to LLMs. */
  annualGrossIncomeUsd: z.number().nonnegative().max(10_000_000).optional(),
  /** Fallback heuristic only when `annualGrossIncomeUsd` is omitted or outside seeded HUD areas. */
  estimatedHouseholdAmiPercent: z.number().positive().max(200).optional(),
  voucherPaymentStandardUsd: z.number().positive().max(20_000).optional(),
  vouchers: z.array(z.enum(VOUCHER_TYPES)),
  includeWaitlistsAndLotteries: z.boolean(),
});

export const StructuredCriteriaSchema = z.object({
  jurisdictions: z.array(JurisdictionSchema).min(1),
  maxMonthlyRent: z.number().positive().max(20_000),
  minBedrooms: z.number().int().min(0).max(10),
  pets: PetsCriteriaSchema,
  accessibility: AccessibilityCriteriaSchema,
  amenities: AmenitiesCriteriaSchema,
  eligibility: EligibilityCriteriaSchema,
});
export type StructuredCriteria = z.infer<typeof StructuredCriteriaSchema>;

export const SanitizedEligibilityCriteriaSchema = EligibilityCriteriaSchema.omit({
  annualGrossIncomeUsd: true,
});

export const SanitizedStructuredCriteriaSchema = StructuredCriteriaSchema.extend({
  eligibility: SanitizedEligibilityCriteriaSchema,
});
export type SanitizedStructuredCriteria = z.infer<typeof SanitizedStructuredCriteriaSchema>;

/**
 * Strips `annualGrossIncomeUsd` from `StructuredCriteria` so household income
 * never crosses into LLM prompts, adapter contexts, non-owner responses, or telemetry.
 */
export function sanitizeCriteriaForLlm(criteria: StructuredCriteria): SanitizedStructuredCriteria {
  const { annualGrossIncomeUsd: _redacted, ...safeEligibility } = criteria.eligibility;
  return {
    ...criteria,
    eligibility: safeEligibility,
  };
}

export const MAX_MEMORY_RULES = 40;

export const MemoryRuleSchema = z.object({
  ruleId: z.string().min(1).max(80),
  category: z.enum(MEMORY_RULE_CATEGORIES),
  statement: z.string().min(1).max(200),
  rationale: z.string().max(400).optional(),
  sourceFeedbackId: z.string().uuid().optional(),
  updatedAt: z.iso.datetime(),
});
export type MemoryRule = z.infer<typeof MemoryRuleSchema>;

export const HouseHuntMemoryDocSchema = z.object({
  narrativeSummary: z.string().min(1).max(1500),
  rules: z.array(MemoryRuleSchema).max(MAX_MEMORY_RULES),
});
export type HouseHuntMemoryDoc = z.infer<typeof HouseHuntMemoryDocSchema>;

export const confidenceFieldSchema = <T extends z.ZodTypeAny>(valueSchema: T) =>
  z.object({
    value: valueSchema.nullable(),
    confidence: z.enum(EXTRACTION_CONFIDENCES),
    quote: z.string().max(160).nullable(),
  });

export const UnitOfferingSchema = z.object({
  label: z.string().max(120).optional(),
  bedrooms: confidenceFieldSchema(z.number().int().min(0).max(10)),
  bathrooms: confidenceFieldSchema(z.number().positive().max(10)).optional(),
  monthlyRent: confidenceFieldSchema(z.number().nonnegative().max(25_000)),
  rentIsIncomeBased: confidenceFieldSchema(z.boolean()),
  amiTiers: confidenceFieldSchema(z.array(z.number().int().positive().max(250))),
  minAnnualIncomeRequiredUsd: confidenceFieldSchema(z.number().nonnegative().max(10_000_000)),
  maxAnnualIncomeCapUsd: confidenceFieldSchema(z.number().nonnegative().max(10_000_000)),
  householdSizeMin: confidenceFieldSchema(z.number().int().min(1).max(12)).optional(),
  householdSizeMax: confidenceFieldSchema(z.number().int().min(1).max(12)).optional(),
});
export type UnitOffering = z.infer<typeof UnitOfferingSchema>;

export const ExtractedFeaturesSchema = z.object({
  unitOfferings: z.array(UnitOfferingSchema),
  utilitiesIncluded: confidenceFieldSchema(z.array(z.enum(UTILITY_TYPES))),
  petsAllowed: confidenceFieldSchema(z.boolean()),
  petNotes: confidenceFieldSchema(z.string().max(300)),
  acType: confidenceFieldSchema(z.enum(AC_TYPES)),
  laundry: confidenceFieldSchema(z.enum(EXTRACTED_LAUNDRY_TYPES)),
  hasParking: confidenceFieldSchema(z.boolean()),
  accessibility: z.object({
    hasElevator: confidenceFieldSchema(z.boolean()),
    isGroundFloor: confidenceFieldSchema(z.boolean()),
    isUpperFloorWalkup: confidenceFieldSchema(z.boolean()),
    stepFreeEntrance: confidenceFieldSchema(z.boolean()),
    adaAccommodations: confidenceFieldSchema(z.string().max(400)),
  }),
  eligibility: z.object({
    isIncomeRestricted: confidenceFieldSchema(z.boolean()),
    ageRestrictedMin: confidenceFieldSchema(z.number().int().min(18).max(100)),
    acceptsVouchers: confidenceFieldSchema(z.boolean()),
  }),
  availability: z.object({
    type: confidenceFieldSchema(z.enum(AVAILABILITY_TYPES)),
    availableDate: confidenceFieldSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    applicationDeadline: confidenceFieldSchema(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  }),
  contactPhone: confidenceFieldSchema(z.string().max(40)),
  scamOrDuplicateRedFlags: z.array(z.string()),
});
export type ExtractedFeatures = z.infer<typeof ExtractedFeaturesSchema>;

export const JudgeEvaluationSchema = z.object({
  score: z.number().int().min(0).max(100),
  tier: z.enum(JUDGE_TIERS),
  plainEnglishSummary: z.string().min(1).max(400),
  pros: z.array(z.string().min(1).max(200)).min(1).max(5),
  cons: z.array(z.string().min(1).max(200)).max(5),
  verifyWithLandlord: z.array(z.string().min(1).max(240)).max(4),
  shouldPersist: z.boolean(),
});
export type JudgeEvaluation = z.infer<typeof JudgeEvaluationSchema>;

/**
 * Deterministic score-to-tier mapping so Stage 2 `score` and `tier` never disagree.
 */
export function scoreToJudgeTier(score: number): JudgeTier {
  if (score >= 75) return 'strong';
  if (score >= 50) return 'possible';
  return 'weak';
}

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'error']),
  database: z.enum(['up', 'down']),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
