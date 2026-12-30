import {
  AC_TYPES,
  AVAILABILITY_TYPES,
  EXTRACTED_LAUNDRY_TYPES,
  EXTRACTION_CONFIDENCES,
  type ExtractedFeatures,
  ExtractedFeaturesSchema,
  JUDGE_TIERS,
  type UnitOffering,
  UnitOfferingSchema,
  UTILITY_TYPES,
} from '@housing-scout/shared';
import { z } from 'zod';

// Schemas sent to the model carry no length, count, range, or regex bounds. The AI SDK
// validates output before our code runs, so one over-long string would otherwise discard
// the whole (already paid for) result. Bounds are applied afterwards, field by field.

const MAX_QUOTE_LENGTH = 160;

function looseField<T extends z.ZodType>(value: T) {
  return z.object({
    value: value.nullable(),
    confidence: z.enum(EXTRACTION_CONFIDENCES),
    quote: z.string().nullable(),
  });
}

const UnitOfferingOutputSchema = z.object({
  label: z.string().optional(),
  bedrooms: looseField(z.number()),
  bathrooms: looseField(z.number()).optional(),
  monthlyRent: looseField(z.number()),
  rentIsIncomeBased: looseField(z.boolean()),
  amiTiers: looseField(z.array(z.number())),
  minAnnualIncomeRequiredUsd: looseField(z.number()),
  maxAnnualIncomeCapUsd: looseField(z.number()),
  householdSizeMin: looseField(z.number()).optional(),
  householdSizeMax: looseField(z.number()).optional(),
});

export const ExtractedFeaturesOutputSchema = z.object({
  unitOfferings: z.array(UnitOfferingOutputSchema),
  utilitiesIncluded: looseField(z.array(z.enum(UTILITY_TYPES))),
  petsAllowed: looseField(z.boolean()),
  petNotes: looseField(z.string()),
  acType: looseField(z.enum(AC_TYPES)),
  laundry: looseField(z.enum(EXTRACTED_LAUNDRY_TYPES)),
  hasParking: looseField(z.boolean()),
  accessibility: z.object({
    hasElevator: looseField(z.boolean()),
    isGroundFloor: looseField(z.boolean()),
    isUpperFloorWalkup: looseField(z.boolean()),
    stepFreeEntrance: looseField(z.boolean()),
    adaAccommodations: looseField(z.string()),
  }),
  eligibility: z.object({
    isIncomeRestricted: looseField(z.boolean()),
    ageRestrictedMin: looseField(z.number()),
    acceptsVouchers: looseField(z.boolean()),
  }),
  availability: z.object({
    type: looseField(z.enum(AVAILABILITY_TYPES)),
    availableDate: looseField(z.string()),
    applicationDeadline: looseField(z.string()),
  }),
  contactPhone: looseField(z.string()),
  scamOrDuplicateRedFlags: z.array(z.string()),
});
export type ExtractedFeaturesOutput = z.infer<typeof ExtractedFeaturesOutputSchema>;

export const JudgeEvaluationOutputSchema = z.object({
  score: z.number(),
  tier: z.enum(JUDGE_TIERS),
  plainEnglishSummary: z.string(),
  pros: z.array(z.string()),
  cons: z.array(z.string()),
  verifyWithLandlord: z.array(z.string()),
  shouldPersist: z.boolean(),
});
export type JudgeEvaluationOutput = z.infer<typeof JudgeEvaluationOutputSchema>;

interface RawField {
  value: unknown;
  confidence: string;
  quote: string | null;
}

const UNKNOWN_FIELD = { value: null, confidence: 'unknown', quote: null };

/** Clamps the quote, then drops only this field to `unknown` if its value is out of bounds. */
function clampField(strict: z.ZodType, raw: RawField, maxLength?: number): unknown {
  const value =
    maxLength !== undefined && typeof raw.value === 'string'
      ? raw.value.trim().slice(0, maxLength)
      : raw.value;
  const candidate = {
    value,
    confidence: raw.confidence,
    quote: raw.quote === null ? null : raw.quote.slice(0, MAX_QUOTE_LENGTH),
  };
  return strict.safeParse(candidate).success ? candidate : UNKNOWN_FIELD;
}

function normalizeOffering(raw: z.infer<typeof UnitOfferingOutputSchema>): UnitOffering {
  const { label, ...fields } = raw;
  const shape = UnitOfferingSchema.shape;
  const normalized: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(fields)) {
    if (field) {
      normalized[key] = clampField(shape[key as keyof typeof fields], field);
    }
  }
  return UnitOfferingSchema.parse({
    ...normalized,
    ...(label?.trim() ? { label: label.trim().slice(0, 120) } : {}),
  });
}

function normalizeGroup(
  shape: Record<string, z.ZodType>,
  group: Record<string, RawField>,
  maxLengths: Record<string, number> = {},
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(group).map(([key, field]) => [
      key,
      clampField(shape[key] as z.ZodType, field, maxLengths[key]),
    ]),
  );
}

/** Applies every `ExtractedFeaturesSchema` bound without discarding valid sibling fields. */
export function normalizeExtractedFeatures(raw: ExtractedFeaturesOutput): ExtractedFeatures {
  const shape = ExtractedFeaturesSchema.shape;
  const {
    unitOfferings,
    accessibility,
    eligibility,
    availability,
    scamOrDuplicateRedFlags,
    ...top
  } = raw;
  return ExtractedFeaturesSchema.parse({
    ...normalizeGroup(shape, top, { petNotes: 300 }),
    unitOfferings: unitOfferings.map(normalizeOffering),
    accessibility: normalizeGroup(shape.accessibility.shape, accessibility, {
      adaAccommodations: 400,
    }),
    eligibility: normalizeGroup(shape.eligibility.shape, eligibility),
    availability: normalizeGroup(shape.availability.shape, availability),
    scamOrDuplicateRedFlags: scamOrDuplicateRedFlags
      .map((flag) => flag.trim())
      .filter((flag) => flag.length > 0),
  });
}
