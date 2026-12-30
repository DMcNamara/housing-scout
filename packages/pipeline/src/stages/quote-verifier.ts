import type { ExtractedFeatures, ExtractionConfidence } from '@housing-scout/shared';

interface ConfidenceFieldLike<T> {
  value: T | null;
  confidence: ExtractionConfidence;
  quote: string | null;
}

/**
 * Normalizes whitespace, Unicode punctuation, and casing so minor formatting
 * differences (curly quotes, NBSP, en/em dashes, pipe separators) do not cause
 * false quote-verification downgrades.
 */
export function normalizeForQuoteMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^a-z0-9$%.'/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns `true` when `quote` is non-empty and appears as a normalized verbatim
 * substring inside `rawText`.
 */
export function isQuoteGroundedInText(quote: string | null, rawText: string): boolean {
  if (!quote) {
    return false;
  }
  const normalizedQuote = normalizeForQuoteMatch(quote);
  if (!normalizedQuote) {
    return false;
  }
  const normalizedSource = normalizeForQuoteMatch(rawText);
  return normalizedSource.includes(normalizedQuote);
}

export interface QuoteVerificationResult {
  features: ExtractedFeatures;
  downgradedFields: string[];
}

/**
 * Verifies every `ConfidenceField` quote in `ExtractedFeatures` against `rawText`.
 * Whenever a non-null field claims `'high'` or `'medium'` confidence but its quote
 * is missing or fabricated, downgrades `confidence` to `'low'` so a hallucinated
 * attribute can never trigger a deterministic hard-filter rejection.
 */
export function verifyExtractedFeatureQuotes(
  features: ExtractedFeatures,
  rawText: string,
): QuoteVerificationResult {
  const cloned = structuredClone(features);
  const downgradedFields: string[] = [];

  function checkField<T>(fieldPath: string, field: ConfidenceFieldLike<T> | undefined): void {
    if (!field || field.value === null) {
      return;
    }
    if (field.confidence !== 'high' && field.confidence !== 'medium') {
      return;
    }
    if (!isQuoteGroundedInText(field.quote, rawText)) {
      field.confidence = 'low';
      downgradedFields.push(fieldPath);
    }
  }

  cloned.unitOfferings.forEach((offering, index) => {
    const prefix = `unitOfferings[${index}]`;
    checkField(`${prefix}.bedrooms`, offering.bedrooms);
    checkField(`${prefix}.bathrooms`, offering.bathrooms);
    checkField(`${prefix}.monthlyRent`, offering.monthlyRent);
    checkField(`${prefix}.rentIsIncomeBased`, offering.rentIsIncomeBased);
    checkField(`${prefix}.amiTiers`, offering.amiTiers);
    checkField(`${prefix}.minAnnualIncomeRequiredUsd`, offering.minAnnualIncomeRequiredUsd);
    checkField(`${prefix}.maxAnnualIncomeCapUsd`, offering.maxAnnualIncomeCapUsd);
    checkField(`${prefix}.householdSizeMin`, offering.householdSizeMin);
    checkField(`${prefix}.householdSizeMax`, offering.householdSizeMax);
  });

  checkField('utilitiesIncluded', cloned.utilitiesIncluded);
  checkField('petsAllowed', cloned.petsAllowed);
  checkField('petNotes', cloned.petNotes);
  checkField('acType', cloned.acType);
  checkField('laundry', cloned.laundry);
  checkField('hasParking', cloned.hasParking);

  checkField('accessibility.hasElevator', cloned.accessibility.hasElevator);
  checkField('accessibility.isGroundFloor', cloned.accessibility.isGroundFloor);
  checkField('accessibility.isUpperFloorWalkup', cloned.accessibility.isUpperFloorWalkup);
  checkField('accessibility.stepFreeEntrance', cloned.accessibility.stepFreeEntrance);
  checkField('accessibility.adaAccommodations', cloned.accessibility.adaAccommodations);

  checkField('eligibility.isIncomeRestricted', cloned.eligibility.isIncomeRestricted);
  checkField('eligibility.ageRestrictedMin', cloned.eligibility.ageRestrictedMin);
  checkField('eligibility.acceptsVouchers', cloned.eligibility.acceptsVouchers);

  checkField('availability.type', cloned.availability.type);
  checkField('availability.availableDate', cloned.availability.availableDate);
  checkField('availability.applicationDeadline', cloned.availability.applicationDeadline);

  checkField('contactPhone', cloned.contactPhone);

  return {
    features: cloned,
    downgradedFields,
  };
}
