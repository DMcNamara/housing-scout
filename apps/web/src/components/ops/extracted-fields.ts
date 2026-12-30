import type { ExtractedFeatures, ExtractionConfidence } from '@housing-scout/shared';

interface ConfidenceField {
  value: unknown;
  confidence: ExtractionConfidence;
  quote: string | null;
}

export interface ExtractedFieldRow {
  key: string;
  label: string;
  value: string;
  confidence: ExtractionConfidence;
  quote: string | null;
}

export interface ExtractedFieldGroup {
  key: string;
  heading: string;
  rows: ExtractedFieldRow[];
}

const usd = (value: unknown) => `$${Number(value).toLocaleString('en-US')}`;
const bedrooms = (value: unknown) => (value === 0 ? 'Studio' : `${String(value)} BR`);

function formatValue(value: unknown, format?: (value: unknown) => string): string {
  if (value === null || value === undefined) return 'Not found';
  if (format) return format(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map((v) => String(v).replace(/_/g, ' ')).join(', ');
  return String(value).replace(/_/g, ' ');
}

function row(
  key: string,
  label: string,
  field: ConfidenceField | undefined,
  format?: (value: unknown) => string,
): ExtractedFieldRow {
  return {
    key,
    label,
    value: formatValue(field?.value, format),
    confidence: field?.confidence ?? 'unknown',
    quote: field?.quote ?? null,
  };
}

/** Free text and dates must be shown exactly as extracted, without underscore cleanup. */
const verbatim = (value: unknown) => String(value);
const amiTiers = (value: unknown) => (value as number[]).map((tier) => `${tier}%`).join(', ');

/** Lists every extracted field so the owner can compare it with the original listing. */
export function groupExtractedFields(features: ExtractedFeatures): ExtractedFieldGroup[] {
  const { accessibility, eligibility, availability } = features;
  return [
    ...features.unitOfferings.map((unit, index) => ({
      key: `unit-${index}`,
      heading: unit.label ? `Unit ${index + 1}: ${unit.label}` : `Unit ${index + 1}`,
      rows: [
        row('monthlyRent', 'Monthly rent', unit.monthlyRent, usd),
        row('rentIsIncomeBased', 'Rent based on income', unit.rentIsIncomeBased),
        row('bedrooms', 'Bedrooms', unit.bedrooms, bedrooms),
        row('bathrooms', 'Bathrooms', unit.bathrooms),
        row('amiTiers', 'Area median income (AMI) levels', unit.amiTiers, amiTiers),
        row('minIncome', 'Minimum income', unit.minAnnualIncomeRequiredUsd, usd),
        row('maxIncome', 'Maximum income', unit.maxAnnualIncomeCapUsd, usd),
        row('householdMin', 'Smallest household', unit.householdSizeMin),
        row('householdMax', 'Largest household', unit.householdSizeMax),
      ],
    })),
    {
      key: 'availability',
      heading: 'Availability and contact',
      rows: [
        row('type', 'Availability', availability.type),
        row('availableDate', 'Available date', availability.availableDate, verbatim),
        row('deadline', 'Application deadline', availability.applicationDeadline, verbatim),
        row('contactPhone', 'Phone', features.contactPhone, verbatim),
      ],
    },
    {
      key: 'eligibility',
      heading: 'Eligibility',
      rows: [
        row('isIncomeRestricted', 'Income restricted', eligibility.isIncomeRestricted),
        row('ageRestrictedMin', 'Minimum age', eligibility.ageRestrictedMin),
        row('acceptsVouchers', 'Accepts vouchers', eligibility.acceptsVouchers),
      ],
    },
    {
      key: 'accessibility',
      heading: 'Accessibility',
      rows: [
        row('hasElevator', 'Elevator', accessibility.hasElevator),
        row('isGroundFloor', 'Ground floor', accessibility.isGroundFloor),
        row('isUpperFloorWalkup', 'Upper-floor walk-up', accessibility.isUpperFloorWalkup),
        row('stepFreeEntrance', 'Step-free entrance', accessibility.stepFreeEntrance),
        row('ada', 'ADA accommodations', accessibility.adaAccommodations, verbatim),
      ],
    },
    {
      key: 'amenities',
      heading: 'Amenities',
      rows: [
        row('utilities', 'Utilities included', features.utilitiesIncluded),
        row('petsAllowed', 'Pets allowed', features.petsAllowed),
        row('petNotes', 'Pet notes', features.petNotes, verbatim),
        row('acType', 'Air conditioning', features.acType),
        row('laundry', 'Laundry', features.laundry),
        row('hasParking', 'Parking', features.hasParking),
      ],
    },
  ];
}

/** Marks a value that the extractor was not sure about, in words rather than color. */
function withConfidence(text: string, confidence: ExtractionConfidence): string {
  return confidence === 'low' || confidence === 'unknown' ? `${text} (${confidence})` : text;
}

function summarize(field: ConfidenceField, format?: (value: unknown) => string): string | null {
  return field.value === null
    ? null
    : withConfidence(formatValue(field.value, format), field.confidence);
}

const NOT_FOUND = 'Not found';

export function summarizeUnits(features: ExtractedFeatures): string[] {
  if (features.unitOfferings.length === 0) return [NOT_FOUND];
  return features.unitOfferings.map((unit) => {
    const beds = summarize(unit.bedrooms, bedrooms) ?? 'Bedrooms not found';
    const rent =
      summarize(unit.monthlyRent, usd) ??
      (unit.rentIsIncomeBased.value === true
        ? withConfidence('Income-based rent', unit.rentIsIncomeBased.confidence)
        : 'Rent not found');
    return `${beds}: ${rent}`;
  });
}

export function summarizeEligibility(features: ExtractedFeatures): string[] {
  const tiers = new Set(
    features.unitOfferings.flatMap((unit) => {
      const text = summarize(unit.amiTiers, amiTiers);
      return text ? [`${text} AMI`] : [];
    }),
  );
  const age = summarize(features.eligibility.ageRestrictedMin, (value) => `Age ${String(value)}+`);
  const parts = [...tiers, ...(age ? [age] : [])];
  return parts.length > 0 ? parts : [NOT_FOUND];
}

export function summarizeAccess(features: ExtractedFeatures): string[] {
  const { hasElevator, isGroundFloor, isUpperFloorWalkup } = features.accessibility;
  const parts = [
    summarize(hasElevator, (value) => (value ? 'Elevator' : 'No elevator')),
    isGroundFloor.value ? summarize(isGroundFloor, () => 'Ground floor') : null,
    isUpperFloorWalkup.value ? summarize(isUpperFloorWalkup, () => 'Upper-floor walk-up') : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts : [NOT_FOUND];
}

export function summarizeDeadline(features: ExtractedFeatures): string {
  return summarize(features.availability.applicationDeadline, verbatim) ?? NOT_FOUND;
}
