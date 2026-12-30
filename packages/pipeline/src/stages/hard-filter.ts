import {
  type AgeTier,
  type ExtractedFeatures,
  type ExtractionConfidence,
  type HardFilterRuleCode,
  isDeadlinePassed,
  isValidCalendarDate,
  type StructuredCriteria,
  type UnitOffering,
} from '@housing-scout/shared';
import {
  expandJurisdictionArea,
  type HudLimitPair,
  type HudLimitSnapshot,
  resolveStaticHudLimitsForLocation,
} from './hud-resolver.js';
import { verifyExtractedFeatureQuotes } from './quote-verifier.js';

export interface ListingLocationHint {
  state?: string | null;
  countyOrBorough?: string | null;
  municipality?: string | null;
}

export interface HardFilterInput {
  criteria: StructuredCriteria;
  features: ExtractedFeatures;
  rawText: string;
  timezone: string;
  now?: Date;
  location?: ListingLocationHint;
  hudLimits?: HudLimitPair;
}

export interface HardFilterFailure {
  ruleCode: HardFilterRuleCode;
  reason: string;
}

export interface HardFilterResult {
  passed: boolean;
  rejectRuleCode: HardFilterRuleCode | null;
  rejectReason: string | null;
  failures: HardFilterFailure[];
  verifiedFeatures: ExtractedFeatures;
  downgradedQuoteFields: string[];
  eligibilityCheckSummary: string;
  mandatoryVerifyQuestions: string[];
}

function isHighOrMedium(confidence: ExtractionConfidence): boolean {
  return confidence === 'high' || confidence === 'medium';
}

function isHigh(confidence: ExtractionConfidence): boolean {
  return confidence === 'high';
}

const AGE_TIER_MIN_MAP: Record<AgeTier, number | null> = {
  unspecified: null,
  under_55: 54,
  '55_to_61': 55,
  '62_to_64': 62,
  '65_plus': 65,
};

function selectHudSchedule(
  hudLimits: HudLimitPair,
  features: ExtractedFeatures,
  amiTiers: number[],
): HudLimitSnapshot | null {
  const isLotteryOrNonStandard =
    (isHighOrMedium(features.availability.type.confidence) &&
      features.availability.type.value === 'lottery') ||
    amiTiers.some((tier) => tier !== 30 && tier !== 50 && tier !== 80);

  if (isLotteryOrNonStandard) {
    return hudLimits.mtspLihtc ?? hudLimits.section8;
  }
  return hudLimits.section8 ?? hudLimits.mtspLihtc;
}

interface AmiCapCheckResult {
  outcome: 'qualified' | 'over_income' | 'verify';
  summary: string;
}

/**
 * Evaluates household annual income against HUD statutory limits for the offering's
 * highest declared AMI tier, using monotonic safe bounds for unseeded bands (e.g. 45%, 55%).
 */
function checkHudAmiCap(
  annualGrossIncomeUsd: number,
  amiTiers: number[],
  hudSnapshot: HudLimitSnapshot,
): AmiCapCheckResult {
  const maxTier = Math.max(...amiTiers);
  const directCap = hudSnapshot.limitsByAmiPercent[String(maxTier)];
  if (directCap !== undefined) {
    if (annualGrossIncomeUsd <= directCap) {
      return {
        outcome: 'qualified',
        summary: `qualified: household income falls under FY${hudSnapshot.fiscalYear} ${maxTier}% AMI ${hudSnapshot.householdSize}-person cap for ${hudSnapshot.areaName}`,
      };
    }
    return {
      outcome: 'over_income',
      summary: `over FY${hudSnapshot.fiscalYear} ${maxTier}% AMI ${hudSnapshot.householdSize}-person cap for ${hudSnapshot.areaName}`,
    };
  }

  const seededBands = Object.entries(hudSnapshot.limitsByAmiPercent)
    .map(([band, cap]) => ({ band: Number(band), cap }))
    .filter((entry) => Number.isFinite(entry.band) && Number.isFinite(entry.cap))
    .sort((a, b) => a.band - b.band);

  let lower: { band: number; cap: number } | undefined;
  let higher: { band: number; cap: number } | undefined;
  for (const entry of seededBands) {
    if (entry.band < maxTier) lower = entry;
    if (entry.band > maxTier && !higher) higher = entry;
  }

  if (lower && annualGrossIncomeUsd <= lower.cap) {
    return {
      outcome: 'qualified',
      summary: `qualified: household income falls under FY${hudSnapshot.fiscalYear} ${lower.band}% AMI lower-bound cap for ${maxTier}% AMI unit (${hudSnapshot.areaName})`,
    };
  }
  if (higher && annualGrossIncomeUsd > higher.cap) {
    return {
      outcome: 'over_income',
      summary: `over FY${hudSnapshot.fiscalYear} ${higher.band}% AMI upper-bound cap for ${maxTier}% AMI unit (${hudSnapshot.areaName})`,
    };
  }
  return {
    outcome: 'verify',
    summary: `verify: ${maxTier}% AMI band sits between seeded HUD caps for ${hudSnapshot.areaName}`,
  };
}

const UNKNOWN_AREA_INCOME_NOTE =
  'verify: listing location is unknown, so local income limits could not be checked';
const UNSEEDED_AREA_INCOME_NOTE =
  'verify: local HUD income limits are not available for this area; confirm income eligibility with landlord';

function evaluateOffering(params: {
  offering: UnitOffering;
  criteria: StructuredCriteria;
  features: ExtractedFeatures;
  hudLimits: HudLimitPair;
  locationKnown: boolean;
}): {
  failedRule: HardFilterRuleCode | null;
  failedReason: string | null;
  eligibilityNote: string | null;
} {
  const { offering, criteria, features, hudLimits, locationKnown } = params;
  const hasVouchers = criteria.eligibility.vouchers.length > 0;
  const skipRentCheck = hasVouchers && criteria.eligibility.voucherPaymentStandardUsd === undefined;

  // Rule 2 — OVER_MAX_RENT (per offering)
  if (!skipRentCheck && offering.rentIsIncomeBased.value !== true) {
    if (isHighOrMedium(offering.monthlyRent.confidence) && offering.monthlyRent.value !== null) {
      const effectiveCeiling =
        hasVouchers && criteria.eligibility.voucherPaymentStandardUsd !== undefined
          ? Math.max(criteria.maxMonthlyRent, criteria.eligibility.voucherPaymentStandardUsd)
          : criteria.maxMonthlyRent;

      const utilitiesExplicitlyNone =
        isHigh(features.utilitiesIncluded.confidence) &&
        features.utilitiesIncluded.value !== null &&
        features.utilitiesIncluded.value.length === 1 &&
        features.utilitiesIncluded.value[0] === 'none';

      const rentLimit = utilitiesExplicitlyNone ? effectiveCeiling : effectiveCeiling * 1.1;
      if (offering.monthlyRent.value > rentLimit) {
        return {
          failedRule: 'OVER_MAX_RENT',
          failedReason: `Monthly rent ($${offering.monthlyRent.value}) exceeds ceiling ($${Math.round(rentLimit)}).`,
          eligibilityNote: null,
        };
      }
    }
  }

  // Rule 3 — TOO_FEW_BEDROOMS (per offering)
  if (
    isHigh(offering.bedrooms.confidence) &&
    offering.bedrooms.value !== null &&
    offering.bedrooms.value < criteria.minBedrooms
  ) {
    return {
      failedRule: 'TOO_FEW_BEDROOMS',
      failedReason: `Unit offers ${offering.bedrooms.value} bedrooms; minimum required is ${criteria.minBedrooms}.`,
      eligibilityNote: null,
    };
  }

  // Rule 5 — INELIGIBLE_INCOME_OR_AMI (per offering, local deterministic only)
  const householdSize = criteria.eligibility.householdSize;
  if (
    offering.householdSizeMin &&
    isHigh(offering.householdSizeMin.confidence) &&
    offering.householdSizeMin.value !== null &&
    householdSize < offering.householdSizeMin.value
  ) {
    return {
      failedRule: 'INELIGIBLE_INCOME_OR_AMI',
      failedReason: `Unit requires at least ${offering.householdSizeMin.value} household members.`,
      eligibilityNote: null,
    };
  }
  if (
    offering.householdSizeMax &&
    isHigh(offering.householdSizeMax.confidence) &&
    offering.householdSizeMax.value !== null &&
    householdSize > offering.householdSizeMax.value
  ) {
    return {
      failedRule: 'INELIGIBLE_INCOME_OR_AMI',
      failedReason: `Unit allows at most ${offering.householdSizeMax.value} household members.`,
      eligibilityNote: null,
    };
  }

  const income = criteria.eligibility.annualGrossIncomeUsd;
  let eligibilityNote: string | null = null;

  if (income !== undefined) {
    // Case A.1 — Explicit listing dollar maximum cap
    if (
      isHigh(offering.maxAnnualIncomeCapUsd.confidence) &&
      offering.maxAnnualIncomeCapUsd.value !== null &&
      income > offering.maxAnnualIncomeCapUsd.value
    ) {
      return {
        failedRule: 'INELIGIBLE_INCOME_OR_AMI',
        failedReason: 'Household income exceeds the listing’s stated maximum income cap.',
        eligibilityNote: null,
      };
    }

    const hasStatedCap =
      isHigh(offering.maxAnnualIncomeCapUsd.confidence) &&
      offering.maxAnnualIncomeCapUsd.value !== null;

    // Case A.2 — Statutory FY 2026 HUD dollar cap lookup
    const isIncomeRestricted =
      isHighOrMedium(features.eligibility.isIncomeRestricted.confidence) &&
      features.eligibility.isIncomeRestricted.value === true;
    const hasAmiTiers =
      isHighOrMedium(offering.amiTiers.confidence) &&
      offering.amiTiers.value !== null &&
      offering.amiTiers.value.length > 0;

    if (isIncomeRestricted && !hasStatedCap) {
      if (hasAmiTiers && offering.amiTiers.value) {
        const hudSchedule = selectHudSchedule(hudLimits, features, offering.amiTiers.value);
        if (hudSchedule) {
          const capResult = checkHudAmiCap(income, offering.amiTiers.value, hudSchedule);
          if (capResult.outcome === 'over_income') {
            return {
              failedRule: 'INELIGIBLE_INCOME_OR_AMI',
              failedReason: `Household income is ${capResult.summary}.`,
              eligibilityNote: null,
            };
          }
          eligibilityNote = capResult.summary;
        } else if (!locationKnown) {
          // Unknown area: never reject using the coarse AMI heuristic.
          eligibilityNote = UNKNOWN_AREA_INCOME_NOTE;
        } else if (criteria.eligibility.estimatedHouseholdAmiPercent !== undefined) {
          const estAmi = criteria.eligibility.estimatedHouseholdAmiPercent;
          if (offering.amiTiers.value.every((tier) => tier < estAmi)) {
            return {
              failedRule: 'INELIGIBLE_INCOME_OR_AMI',
              failedReason: `Listing AMI tiers are all below estimated household AMI (${estAmi}%).`,
              eligibilityNote: null,
            };
          }
        } else {
          eligibilityNote = UNSEEDED_AREA_INCOME_NOTE;
        }
      } else {
        eligibilityNote = locationKnown ? UNSEEDED_AREA_INCOME_NOTE : UNKNOWN_AREA_INCOME_NOTE;
      }
    } else if (isIncomeRestricted && hasStatedCap && hasAmiTiers && offering.amiTiers.value) {
      const hudSchedule = selectHudSchedule(hudLimits, features, offering.amiTiers.value);
      if (hudSchedule) {
        const capResult = checkHudAmiCap(income, offering.amiTiers.value, hudSchedule);
        if (capResult.outcome === 'over_income') {
          return {
            failedRule: 'INELIGIBLE_INCOME_OR_AMI',
            failedReason: `Household income is ${capResult.summary}.`,
            eligibilityNote: null,
          };
        }
        eligibilityNote = capResult.summary;
      } else {
        eligibilityNote = 'qualified: household income falls under the listing’s stated income cap';
      }
    } else if (
      isHigh(offering.maxAnnualIncomeCapUsd.confidence) &&
      offering.maxAnnualIncomeCapUsd.value !== null &&
      income <= offering.maxAnnualIncomeCapUsd.value
    ) {
      eligibilityNote = 'qualified: household income falls under the listing’s stated income cap';
    }

    // Case A.3 — Minimum income floor (voucher holders are legally exempt in NY & MA)
    if (
      !hasVouchers &&
      isHigh(offering.minAnnualIncomeRequiredUsd.confidence) &&
      offering.minAnnualIncomeRequiredUsd.value !== null &&
      income < offering.minAnnualIncomeRequiredUsd.value
    ) {
      return {
        failedRule: 'INELIGIBLE_INCOME_OR_AMI',
        failedReason: 'Household income is below the listing’s stated minimum income requirement.',
        eligibilityNote: null,
      };
    }
  } else if (criteria.eligibility.estimatedHouseholdAmiPercent !== undefined) {
    // Case B — Coarse AMI percentage fallback
    const isIncomeRestricted =
      isHighOrMedium(features.eligibility.isIncomeRestricted.confidence) &&
      features.eligibility.isIncomeRestricted.value === true;
    const hasAmiTiers =
      isHighOrMedium(offering.amiTiers.confidence) &&
      offering.amiTiers.value !== null &&
      offering.amiTiers.value.length > 0;
    const estAmi = criteria.eligibility.estimatedHouseholdAmiPercent;

    if (isIncomeRestricted && hasAmiTiers && offering.amiTiers.value) {
      if (!locationKnown) {
        eligibilityNote = UNKNOWN_AREA_INCOME_NOTE;
      } else if (offering.amiTiers.value.every((tier) => tier < estAmi)) {
        return {
          failedRule: 'INELIGIBLE_INCOME_OR_AMI',
          failedReason: `Listing AMI tiers are all below estimated household AMI (${estAmi}%).`,
          eligibilityNote: null,
        };
      } else {
        eligibilityNote = `qualified_heuristic: at least one AMI tier meets estimated ${estAmi}% AMI`;
      }
    }
  }

  return {
    failedRule: null,
    failedReason: null,
    eligibilityNote,
  };
}

function checkJurisdiction(
  criteria: StructuredCriteria,
  location: ListingLocationHint | undefined,
): HardFilterFailure | null {
  const rawState = location?.state?.trim().toUpperCase();
  if (!rawState) {
    return null;
  }

  const stateMatches = criteria.jurisdictions.filter((j) => j.state === rawState);
  if (stateMatches.length === 0) {
    return {
      ruleCode: 'OUT_OF_JURISDICTION',
      reason: `Listing state (${rawState}) is outside selected search areas.`,
    };
  }

  const rawCounty = location?.countyOrBorough?.trim();
  const rawMunicipality = location?.municipality?.trim();
  const normalizedTown = rawMunicipality?.toLowerCase() ?? null;
  // Prefer the stated county; otherwise derive it from a recognized town.
  const listingCounties = rawCounty
    ? expandJurisdictionArea(rawState, rawCounty)
    : rawMunicipality
      ? expandJurisdictionArea(rawState, rawMunicipality, { knownOnly: true })
      : null;

  if (!listingCounties && !normalizedTown) {
    return null;
  }

  const matchedAny = stateMatches.some((j) => {
    const targetMunicipalities = (j.municipalities ?? []).map((m) => m.trim().toLowerCase());
    if (targetMunicipalities.length > 0) {
      if (normalizedTown && targetMunicipalities.includes(normalizedTown)) {
        return true;
      }
      if (!j.countyOrBorough) {
        return normalizedTown === null;
      }
    }
    if (!j.countyOrBorough || !listingCounties) {
      // No county target, or an unrecognized town: pass through rather than falsely rejecting.
      return true;
    }
    const targetCounties = expandJurisdictionArea(rawState, j.countyOrBorough);
    return [...listingCounties].some((county) => targetCounties?.has(county));
  });

  if (!matchedAny) {
    return {
      ruleCode: 'OUT_OF_JURISDICTION',
      reason: `Listing location (${rawMunicipality ?? rawCounty}, ${rawState}) is outside selected search areas.`,
    };
  }

  return null;
}

/**
 * Pure-TypeScript 8-rule Deterministic Hard Filter Gate (zero LLM cost).
 * Evaluates unit-level rules per offering and rejects ONLY when every offering fails.
 */
export function evaluateHardFilters(input: HardFilterInput): HardFilterResult {
  const { criteria, timezone, location } = input;
  const now = input.now ?? new Date();
  const { features, downgradedFields } = verifyExtractedFeatureQuotes(
    input.features,
    input.rawText,
  );

  const hudLimits =
    input.hudLimits ??
    resolveStaticHudLimitsForLocation({
      state: location?.state,
      countyOrBorough: location?.countyOrBorough,
      municipality: location?.municipality,
      householdSize: criteria.eligibility.householdSize,
    });

  const failures: HardFilterFailure[] = [];
  const mandatoryVerifyQuestions: string[] = [];

  if (criteria.accessibility.adaBathroomRequired) {
    mandatoryVerifyQuestions.push(
      'Does the bathroom have accessible features such as grab bars, a step-in shower, or wheelchair clearance?',
    );
  }

  // An impossible date (e.g. 2027-02-30) is unknown, never a rejection or a crash.
  const { availableDate, applicationDeadline } = features.availability;
  if (applicationDeadline.value !== null && !isValidCalendarDate(applicationDeadline.value)) {
    features.availability.applicationDeadline = { value: null, confidence: 'unknown', quote: null };
    mandatoryVerifyQuestions.push('What is the exact application deadline?');
  }
  if (availableDate.value !== null && !isValidCalendarDate(availableDate.value)) {
    features.availability.availableDate = { value: null, confidence: 'unknown', quote: null };
  }

  // Rule 1 — CLOSED_OR_PAST_DEADLINE
  if (
    isHighOrMedium(features.availability.type.confidence) &&
    features.availability.type.value === 'closed'
  ) {
    failures.push({
      ruleCode: 'CLOSED_OR_PAST_DEADLINE',
      reason: 'Listing application period is closed.',
    });
  } else if (
    isHighOrMedium(features.availability.applicationDeadline.confidence) &&
    features.availability.applicationDeadline.value !== null &&
    isDeadlinePassed(features.availability.applicationDeadline.value, timezone, now)
  ) {
    failures.push({
      ruleCode: 'CLOSED_OR_PAST_DEADLINE',
      reason: `Application deadline (${features.availability.applicationDeadline.value}) has passed in ${timezone}.`,
    });
  } else if (
    !criteria.eligibility.includeWaitlistsAndLotteries &&
    isHigh(features.availability.type.confidence) &&
    (features.availability.type.value === 'open_waitlist' ||
      features.availability.type.value === 'lottery')
  ) {
    failures.push({
      ruleCode: 'CLOSED_OR_PAST_DEADLINE',
      reason: 'Waitlists and lotteries are excluded by search criteria.',
    });
  }

  // Rule 4 — INELIGIBLE_AGE_RESTRICTION
  const effectiveMinApplicantAge =
    criteria.eligibility.applicantAge ?? AGE_TIER_MIN_MAP[criteria.eligibility.ageTier];
  if (
    effectiveMinApplicantAge !== null &&
    isHigh(features.eligibility.ageRestrictedMin.confidence) &&
    features.eligibility.ageRestrictedMin.value !== null &&
    features.eligibility.ageRestrictedMin.value > effectiveMinApplicantAge
  ) {
    failures.push({
      ruleCode: 'INELIGIBLE_AGE_RESTRICTION',
      reason: `Community requires age ${features.eligibility.ageRestrictedMin.value}+.`,
    });
  }

  // Rule 6 — PETS_PROHIBITED (Fair Housing service/ESA animals exempt)
  if (
    criteria.pets.required &&
    criteria.pets.isServiceOrEsa !== true &&
    isHigh(features.petsAllowed.confidence) &&
    features.petsAllowed.value === false
  ) {
    failures.push({
      ruleCode: 'PETS_PROHIBITED',
      reason: 'Listing explicitly prohibits pets.',
    });
  }

  // Rule 7 — INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE
  if (
    criteria.accessibility.elevatorOrGroundFloorRequired &&
    isHigh(features.accessibility.isUpperFloorWalkup.confidence) &&
    features.accessibility.isUpperFloorWalkup.value === true &&
    features.accessibility.hasElevator.value !== true
  ) {
    failures.push({
      ruleCode: 'INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE',
      reason: 'Unit is an upper-floor walk-up without an elevator.',
    });
  }
  if (
    criteria.accessibility.stepFreeEntranceRequired &&
    isHigh(features.accessibility.stepFreeEntrance.confidence) &&
    features.accessibility.stepFreeEntrance.value === false
  ) {
    failures.push({
      ruleCode: 'INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE',
      reason: 'Listing states the entrance is not step-free.',
    });
  }
  if (
    criteria.amenities.parkingRequired &&
    isHigh(features.hasParking.confidence) &&
    features.hasParking.value === false
  ) {
    failures.push({
      ruleCode: 'INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE',
      reason: 'Listing states no parking is available.',
    });
  }

  // Rule 8 — OUT_OF_JURISDICTION
  const jurisdictionFailure = checkJurisdiction(criteria, location);
  if (jurisdictionFailure) {
    failures.push(jurisdictionFailure);
  }

  // Rules 2, 3, 5 — Per-offering evaluation (reject ONLY if EVERY offering fails)
  const locationKnown = Boolean(
    location?.state || location?.countyOrBorough || location?.municipality,
  );
  let eligibilityCheckSummary = 'verify: eligibility details require confirmation with landlord';
  if (features.unitOfferings.length > 0) {
    const offeringOutcomes = features.unitOfferings.map((offering) =>
      evaluateOffering({ offering, criteria, features, hudLimits, locationKnown }),
    );
    const passingOfferings = offeringOutcomes.filter((outcome) => outcome.failedRule === null);

    if (passingOfferings.length === 0) {
      const firstFailed = offeringOutcomes[0];
      if (firstFailed?.failedRule && firstFailed.failedReason) {
        failures.push({
          ruleCode: firstFailed.failedRule,
          reason: firstFailed.failedReason,
        });
      }
      eligibilityCheckSummary = 'ineligible: no listed unit offering passed all criteria';
    } else {
      const qualifiedNote = passingOfferings.find(
        (o) => o.eligibilityNote !== null,
      )?.eligibilityNote;
      if (qualifiedNote) {
        eligibilityCheckSummary = qualifiedNote;
        if (qualifiedNote === UNKNOWN_AREA_INCOME_NOTE) {
          mandatoryVerifyQuestions.push(
            'Which town and county is this home in, and what is the income limit for my household size?',
          );
        } else if (qualifiedNote === UNSEEDED_AREA_INCOME_NOTE) {
          mandatoryVerifyQuestions.push(
            'What is the maximum household income limit for my household size?',
          );
        }
      } else if (criteria.eligibility.vouchers.length > 0) {
        eligibilityCheckSummary =
          'verify: voucher holder (exempt from minimum-income multipliers; confirm voucher acceptance with landlord)';
      } else {
        eligibilityCheckSummary =
          'qualified_heuristic: at least one unit offering passed deterministic filters';
      }
    }
  } else {
    eligibilityCheckSummary =
      'verify: no structured unit offerings extracted; confirm rent, bedrooms, and income eligibility with landlord';
  }

  // Defensive privacy guard: never allow raw annualGrossIncomeUsd inside eligibilityCheckSummary.
  if (criteria.eligibility.annualGrossIncomeUsd !== undefined) {
    const rawIncomeStr = String(criteria.eligibility.annualGrossIncomeUsd);
    if (rawIncomeStr.length >= 3 && eligibilityCheckSummary.includes(rawIncomeStr)) {
      throw new Error(
        'Privacy violation: annualGrossIncomeUsd leaked into eligibilityCheckSummary.',
      );
    }
  }

  const firstFailure = failures[0] ?? null;
  return {
    passed: failures.length === 0,
    rejectRuleCode: firstFailure?.ruleCode ?? null,
    rejectReason: firstFailure?.reason ?? null,
    failures,
    verifiedFeatures: features,
    downgradedQuoteFields: downgradedFields,
    eligibilityCheckSummary,
    mandatoryVerifyQuestions,
  };
}
