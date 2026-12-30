import type {
  ExtractedFeatures,
  ExtractionConfidence,
  StructuredCriteria,
  UnitOffering,
} from '@housing-scout/shared';
import { describe, expect, it } from 'vitest';
import { evaluateHardFilters } from '../stages/hard-filter.js';
import { resolveStaticHudLimitsForLocation } from '../stages/hud-resolver.js';
import { verifyExtractedFeatureQuotes } from '../stages/quote-verifier.js';

function cf<T>(
  value: T | null,
  confidence: ExtractionConfidence = 'unknown',
  quote: string | null = null,
) {
  return { value, confidence, quote };
}

function makeOffering(overrides: Partial<UnitOffering> = {}): UnitOffering {
  return {
    bedrooms: cf(1, 'high', '1-bedroom'),
    monthlyRent: cf(1500, 'high', '$1,500'),
    rentIsIncomeBased: cf(false, 'unknown', null),
    amiTiers: cf(null, 'unknown', null),
    minAnnualIncomeRequiredUsd: cf(null, 'unknown', null),
    maxAnnualIncomeCapUsd: cf(null, 'unknown', null),
    ...overrides,
  };
}

function makeFeatures(overrides: Partial<ExtractedFeatures> = {}): ExtractedFeatures {
  return {
    unitOfferings: [makeOffering()],
    utilitiesIncluded: cf(null, 'unknown', null),
    petsAllowed: cf(null, 'unknown', null),
    petNotes: cf(null, 'unknown', null),
    acType: cf(null, 'unknown', null),
    laundry: cf(null, 'unknown', null),
    hasParking: cf(null, 'unknown', null),
    accessibility: {
      hasElevator: cf(null, 'unknown', null),
      isGroundFloor: cf(null, 'unknown', null),
      isUpperFloorWalkup: cf(null, 'unknown', null),
      stepFreeEntrance: cf(null, 'unknown', null),
      adaAccommodations: cf(null, 'unknown', null),
    },
    eligibility: {
      isIncomeRestricted: cf(null, 'unknown', null),
      ageRestrictedMin: cf(null, 'unknown', null),
      acceptsVouchers: cf(null, 'unknown', null),
    },
    availability: {
      type: cf('immediate', 'high', 'Available immediately'),
      availableDate: cf(null, 'unknown', null),
      applicationDeadline: cf(null, 'unknown', null),
    },
    contactPhone: cf(null, 'unknown', null),
    scamOrDuplicateRedFlags: [],
    ...overrides,
  };
}

function makeCriteria(overrides: Partial<StructuredCriteria> = {}): StructuredCriteria {
  return {
    jurisdictions: [{ state: 'NY', countyOrBorough: 'Nassau' }],
    maxMonthlyRent: 1600,
    minBedrooms: 1,
    pets: { required: false },
    accessibility: {
      stepFreeEntranceRequired: false,
      elevatorOrGroundFloorRequired: false,
      adaBathroomRequired: false,
    },
    amenities: {
      laundry: 'any',
      parkingRequired: false,
      centralAcPreferred: false,
      nearTransitPreferred: false,
    },
    eligibility: {
      householdSize: 1,
      ageTier: '65_plus',
      annualGrossIncomeUsd: 42_000,
      vouchers: [],
      includeWaitlistsAndLotteries: true,
    },
    ...overrides,
  };
}

describe('verifyExtractedFeatureQuotes', () => {
  /**
   * Verifies quote grounding keeps high confidence for verbatim quotes and downgrades missing or fabricated quotes to low.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#23-quote-verification-before-hard-rejection
   */
  it('keeps high confidence for grounded quotes and downgrades fabricated or missing quotes to low', () => {
    const rawText =
      '1-bedroom apartment. Rent is $1,500 per month. No pets allowed. Available immediately.';
    const features = makeFeatures({
      petsAllowed: cf(false, 'high', 'Pets strictly forbidden'),
      hasParking: cf(false, 'medium', null),
    });

    const verified = verifyExtractedFeatureQuotes(features, rawText);
    expect(verified.features.unitOfferings[0]?.monthlyRent.confidence).toBe('high');
    expect(verified.features.petsAllowed.confidence).toBe('low');
    expect(verified.features.hasParking.confidence).toBe('low');
    expect(verified.downgradedFields).toEqual(['petsAllowed', 'hasParking']);
  });

  /**
   * Verifies ungrounded high-confidence attributes are downgraded and never trigger hard-filter rejection.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#23-quote-verification-before-hard-rejection
   */
  it('never hard-rejects on a hallucinated high-confidence quote', () => {
    const rawText = 'Bright 1-bedroom apartment in Mineola, NY. $1,500/month.';
    const features = makeFeatures({
      petsAllowed: cf(false, 'high', 'Strictly no dogs or cats permitted'),
      accessibility: {
        ...makeFeatures().accessibility,
        isUpperFloorWalkup: cf(true, 'high', '3rd floor walk-up, no elevator'),
      },
    });
    const criteria = makeCriteria({
      pets: { required: true, species: ['cat'] },
      accessibility: {
        stepFreeEntranceRequired: true,
        elevatorOrGroundFloorRequired: true,
        adaBathroomRequired: false,
      },
    });

    const result = evaluateHardFilters({
      criteria,
      features,
      rawText,
      timezone: 'America/New_York',
      location: { state: 'NY', municipality: 'Mineola' },
    });

    expect(result.passed).toBe(true);
    expect(result.downgradedQuoteFields).toContain('petsAllowed');
    expect(result.downgradedQuoteFields).toContain('accessibility.isUpperFloorWalkup');
  });
});

describe('Deterministic 8-rule Hard Filter Gate', () => {
  /**
   * Verifies Rule 1 (`CLOSED_OR_PAST_DEADLINE`) evaluates lottery deadlines through 23:59:59 in the hunt's local IANA timezone.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 1: respects 11:59 PM EST local deadline boundary and rejects only after local midnight', () => {
    const rawText = 'Lottery open. Apply by 2027-01-15.';
    const features = makeFeatures({
      availability: {
        type: cf('lottery', 'high', 'Lottery open'),
        availableDate: cf(null, 'unknown', null),
        applicationDeadline: cf('2027-01-15', 'high', 'Apply by 2027-01-15'),
      },
    });

    // 2027-01-16T04:30:00Z is 2027-01-15 23:30 EST -> STILL OPEN!
    const stillOpen = evaluateHardFilters({
      criteria: makeCriteria(),
      features,
      rawText,
      timezone: 'America/New_York',
      now: new Date('2027-01-16T04:30:00.000Z'),
    });
    expect(stillOpen.passed).toBe(true);

    // 2027-01-16T05:01:00Z is 2027-01-16 00:01 EST -> CLOSED!
    const expired = evaluateHardFilters({
      criteria: makeCriteria(),
      features,
      rawText,
      timezone: 'America/New_York',
      now: new Date('2027-01-16T05:01:00.000Z'),
    });
    expect(expired.passed).toBe(false);
    expect(expired.rejectRuleCode).toBe('CLOSED_OR_PAST_DEADLINE');
  });

  /**
   * Verifies Rule 1 (`CLOSED_OR_PAST_DEADLINE`) rejects closed listings and honors `includeWaitlistsAndLotteries = false`.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 1: rejects closed listings and respects includeWaitlistsAndLotteries = false', () => {
    const closed = evaluateHardFilters({
      criteria: makeCriteria(),
      features: makeFeatures({
        availability: {
          type: cf('closed', 'high', 'Application period is now closed'),
          availableDate: cf(null, 'unknown', null),
          applicationDeadline: cf(null, 'unknown', null),
        },
      }),
      rawText: 'Application period is now closed.',
      timezone: 'America/New_York',
    });
    expect(closed.passed).toBe(false);
    expect(closed.rejectRuleCode).toBe('CLOSED_OR_PAST_DEADLINE');

    const waitlistExcluded = evaluateHardFilters({
      criteria: makeCriteria({
        eligibility: { ...makeCriteria().eligibility, includeWaitlistsAndLotteries: false },
      }),
      features: makeFeatures({
        availability: {
          type: cf('open_waitlist', 'high', 'Open waitlist accepting applications'),
          availableDate: cf(null, 'unknown', null),
          applicationDeadline: cf(null, 'unknown', null),
        },
      }),
      rawText: '1-bedroom $1,500. Open waitlist accepting applications.',
      timezone: 'America/New_York',
    });
    expect(waitlistExcluded.passed).toBe(false);
    expect(waitlistExcluded.rejectRuleCode).toBe('CLOSED_OR_PAST_DEADLINE');
  });

  /**
   * Verifies Rule 2 (`OVER_MAX_RENT`) conditional 10% utility buffer and rent-ceiling skip for voucher holders without a payment standard.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 2: applies 10% utility buffer only when utilities are included or unknown, and skips rent ceiling for vouchers without payment standard', () => {
    // $1,720 > $1,600, but <= $1,600 * 1.10 ($1,760)
    const unknownUtils = evaluateHardFilters({
      criteria: makeCriteria({ maxMonthlyRent: 1600 }),
      features: makeFeatures({
        unitOfferings: [makeOffering({ monthlyRent: cf(1720, 'high', '$1,720') })],
      }),
      rawText: '1-bedroom $1,720 available immediately.',
      timezone: 'America/New_York',
    });
    expect(unknownUtils.passed).toBe(true);

    // Explicit tenant pays all utilities -> strict $1,600 ceiling!
    const noUtils = evaluateHardFilters({
      criteria: makeCriteria({ maxMonthlyRent: 1600 }),
      features: makeFeatures({
        unitOfferings: [makeOffering({ monthlyRent: cf(1720, 'high', '$1,720') })],
        utilitiesIncluded: cf(['none'], 'high', 'no utilities included'),
      }),
      rawText: '1-bedroom $1,720 available immediately. no utilities included.',
      timezone: 'America/New_York',
    });
    expect(noUtils.passed).toBe(false);
    expect(noUtils.rejectRuleCode).toBe('OVER_MAX_RENT');

    // Voucher holder without voucherPaymentStandardUsd skips rent ceiling check
    const voucherSkip = evaluateHardFilters({
      criteria: makeCriteria({
        maxMonthlyRent: 500,
        eligibility: { ...makeCriteria().eligibility, vouchers: ['section_8'] },
      }),
      features: makeFeatures({
        unitOfferings: [makeOffering({ monthlyRent: cf(2400, 'high', '$2,400') })],
        utilitiesIncluded: cf(['none'], 'high', 'no utilities included'),
      }),
      rawText: '1-bedroom $2,400 available immediately. no utilities included.',
      timezone: 'America/New_York',
    });
    expect(voucherSkip.passed).toBe(true);
  });

  /**
   * Verifies Rule 3 (`TOO_FEW_BEDROOMS`) and multi-unit offering evaluation reject only when every offering fails.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 3 & multi-unit offerings: passes when at least 1 offering meets bedroom/rent/income criteria', () => {
    const rawText = 'Studio $1,400. 1-bedroom $1,550. Available immediately.';
    const result = evaluateHardFilters({
      criteria: makeCriteria({ minBedrooms: 1, maxMonthlyRent: 1600 }),
      features: makeFeatures({
        unitOfferings: [
          makeOffering({
            label: 'Studio',
            bedrooms: cf(0, 'high', 'Studio'),
            monthlyRent: cf(1400, 'high', '$1,400'),
          }),
          makeOffering({
            label: '1BR',
            bedrooms: cf(1, 'high', '1-bedroom'),
            monthlyRent: cf(1550, 'high', '$1,550'),
          }),
        ],
      }),
      rawText,
      timezone: 'America/New_York',
    });
    expect(result.passed).toBe(true);

    // Rejects when EVERY offering fails
    const allStudios = evaluateHardFilters({
      criteria: makeCriteria({ minBedrooms: 1 }),
      features: makeFeatures({
        unitOfferings: [
          makeOffering({
            bedrooms: cf(0, 'high', 'Studio'),
            monthlyRent: cf(1400, 'high', '$1,400'),
          }),
        ],
      }),
      rawText: 'Studio $1,400 available immediately.',
      timezone: 'America/New_York',
    });
    expect(allStudios.passed).toBe(false);
    expect(allStudios.rejectRuleCode).toBe('TOO_FEW_BEDROOMS');
  });

  /**
   * Verifies Rule 4 (`INELIGIBLE_AGE_RESTRICTION`) enforces unambiguous `ageTier` brackets and passes through `unspecified`.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 4: enforces unambiguous ageTier brackets and passes through when unspecified', () => {
    const rawText = '1-bedroom $1,500 available immediately. Must be 62 or older.';
    const ageFeatures = makeFeatures({
      eligibility: {
        isIncomeRestricted: cf(null, 'unknown', null),
        ageRestrictedMin: cf(62, 'high', 'Must be 62 or older'),
        acceptsVouchers: cf(null, 'unknown', null),
      },
    });

    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: { ...makeCriteria().eligibility, ageTier: '55_to_61' },
        }),
        features: ageFeatures,
        rawText,
        timezone: 'America/New_York',
      }).rejectRuleCode,
    ).toBe('INELIGIBLE_AGE_RESTRICTION');

    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: { ...makeCriteria().eligibility, ageTier: '62_to_64' },
        }),
        features: ageFeatures,
        rawText,
        timezone: 'America/New_York',
      }).passed,
    ).toBe(true);

    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: { ...makeCriteria().eligibility, ageTier: 'unspecified' },
        }),
        features: ageFeatures,
        rawText,
        timezone: 'America/New_York',
      }).passed,
    ).toBe(true);
  });

  /**
   * Verifies Rule 5 (`INELIGIBLE_INCOME_OR_AMI`) statutory FY 2026 HUD dollar caps, monotonic safe bounds for unseeded AMI bands, and voucher minimum-income exemption.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#6-eligibility--hud-ami-progression-v1---v2-amilookupservice
   */
  it('Rule 5: enforces FY 2026 non-linear HUD dollar caps, unseeded AMI monotonic bounds, and voucher min-income exemption', () => {
    const nassauLimits = resolveStaticHudLimitsForLocation({
      state: 'NY',
      municipality: 'Mineola',
      householdSize: 1,
    });
    expect(nassauLimits.mtspLihtc?.limitsByAmiPercent['50']).toBe(57_550);

    const rawText = '1-bedroom $1,500 available immediately. 50% AMI income restricted.';
    const ami50Features = makeFeatures({
      unitOfferings: [
        makeOffering({
          amiTiers: cf([50], 'high', '50% AMI'),
        }),
      ],
      eligibility: {
        isIncomeRestricted: cf(true, 'high', 'income restricted'),
        ageRestrictedMin: cf(null, 'unknown', null),
        acceptsVouchers: cf(null, 'unknown', null),
      },
    });

    // $57,550 passes; $58,000 fails
    const qualified = evaluateHardFilters({
      criteria: makeCriteria({
        eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 57_550 },
      }),
      features: ami50Features,
      rawText,
      timezone: 'America/New_York',
      location: { state: 'NY', municipality: 'Mineola' },
    });
    expect(qualified.passed).toBe(true);
    expect(qualified.eligibilityCheckSummary).toContain('FY2026 50% AMI');
    expect(qualified.eligibilityCheckSummary).not.toContain('57550');

    const overIncome = evaluateHardFilters({
      criteria: makeCriteria({
        eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 58_000 },
      }),
      features: ami50Features,
      rawText,
      timezone: 'America/New_York',
      location: { state: 'NY', municipality: 'Mineola' },
    });
    expect(overIncome.passed).toBe(false);
    expect(overIncome.rejectRuleCode).toBe('INELIGIBLE_INCOME_OR_AMI');

    // Unseeded 55% AMI band (between 50%=$57,550 and 60%=$69,060): $62,000 must VERIFY (pass through)!
    const ami55Text = '1-bedroom $1,500 available immediately. 55% AMI income restricted.';
    const ami55Features = makeFeatures({
      unitOfferings: [makeOffering({ amiTiers: cf([55], 'high', '55% AMI') })],
      eligibility: ami50Features.eligibility,
    });
    const bandMid = evaluateHardFilters({
      criteria: makeCriteria({
        eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 62_000 },
      }),
      features: ami55Features,
      rawText: ami55Text,
      timezone: 'America/New_York',
      location: { state: 'NY', municipality: 'Mineola' },
    });
    expect(bandMid.passed).toBe(true);
    expect(bandMid.eligibilityCheckSummary).toContain('verify:');

    const bandAboveHigher = evaluateHardFilters({
      criteria: makeCriteria({
        eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 70_000 },
      }),
      features: ami55Features,
      rawText: ami55Text,
      timezone: 'America/New_York',
      location: { state: 'NY', municipality: 'Mineola' },
    });
    expect(bandAboveHigher.passed).toBe(false);
    expect(bandAboveHigher.rejectRuleCode).toBe('INELIGIBLE_INCOME_OR_AMI');

    // Voucher holder exempt from minimum income floor
    const minIncomeText = '1-bedroom $1,500 available immediately. Minimum income $60,000.';
    const minIncomeFeatures = makeFeatures({
      unitOfferings: [
        makeOffering({ minAnnualIncomeRequiredUsd: cf(60_000, 'high', 'Minimum income $60,000') }),
      ],
    });
    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: {
            ...makeCriteria().eligibility,
            annualGrossIncomeUsd: 24_000,
            vouchers: [],
          },
        }),
        features: minIncomeFeatures,
        rawText: minIncomeText,
        timezone: 'America/New_York',
      }).rejectRuleCode,
    ).toBe('INELIGIBLE_INCOME_OR_AMI');

    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: {
            ...makeCriteria().eligibility,
            annualGrossIncomeUsd: 24_000,
            vouchers: ['section_8'],
          },
        }),
        features: minIncomeFeatures,
        rawText: minIncomeText,
        timezone: 'America/New_York',
      }).passed,
    ).toBe(true);
  });

  /**
   * Verifies Rule 5 selects official MTSP limits for lotteries vs Section 8 limits for non-lotteries and prefers New England town-level HUD FMR areas over parent counties.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#6-eligibility--hud-ami-progression-v1---v2-amilookupservice
   */
  it('Rule 5: distinguishes MTSP vs Section 8 80% caps and applies town-level MA HUD precedence', () => {
    const nassauLimits = resolveStaticHudLimitsForLocation({
      state: 'NY',
      municipality: 'Mineola',
      householdSize: 1,
    });
    expect(nassauLimits.section8?.limitsByAmiPercent['80']).toBe(89_700);
    expect(nassauLimits.mtspLihtc?.limitsByAmiPercent['80']).toBe(92_080);
    expect(nassauLimits.mtspLihtc?.limitsByAmiPercent['60']).toBe(69_060);

    const lotteryText = 'Lottery open. 1-bedroom $1,500. 80% AMI income restricted.';
    const lotteryFeatures = makeFeatures({
      unitOfferings: [makeOffering({ amiTiers: cf([80], 'high', '80% AMI') })],
      eligibility: {
        isIncomeRestricted: cf(true, 'high', 'income restricted'),
        ageRestrictedMin: cf(null, 'unknown', null),
        acceptsVouchers: cf(null, 'unknown', null),
      },
      availability: {
        type: cf('lottery', 'high', 'Lottery open'),
        availableDate: cf(null, 'unknown', null),
        applicationDeadline: cf(null, 'unknown', null),
      },
    });
    // $90,500 passes lottery under MTSP 80% cap ($92,080)
    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 90_500 },
        }),
        features: lotteryFeatures,
        rawText: lotteryText,
        timezone: 'America/New_York',
        location: { state: 'NY', municipality: 'Mineola' },
      }).passed,
    ).toBe(true);

    const nonLotteryText = '1-bedroom $1,500 available immediately. 80% AMI income restricted.';
    const nonLotteryFeatures = makeFeatures({
      unitOfferings: [makeOffering({ amiTiers: cf([80], 'high', '80% AMI') })],
      eligibility: lotteryFeatures.eligibility,
    });
    // $90,500 fails non-lottery under Section 8 80% cap ($89,700)
    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 90_500 },
        }),
        features: nonLotteryFeatures,
        rawText: nonLotteryText,
        timezone: 'America/New_York',
        location: { state: 'NY', municipality: 'Mineola' },
      }).rejectRuleCode,
    ).toBe('INELIGIBLE_INCOME_OR_AMI');

    // Lowell (Middlesex County) resolves to Lowell HUD Metro FMR Area, never Boston Section 8
    const lowellLimits = resolveStaticHudLimitsForLocation({
      state: 'MA',
      countyOrBorough: 'Middlesex',
      municipality: 'Lowell',
      householdSize: 1,
    });
    expect(lowellLimits.section8).toBeNull();
    expect(lowellLimits.mtspLihtc?.areaName).toBe('Lowell, MA HUD Metro FMR Area');
    expect(lowellLimits.mtspLihtc?.limitsByAmiPercent['50']).toBe(50_050);
    expect(lowellLimits.mtspLihtc?.limitsByAmiPercent['60']).toBe(60_060);

    const lowellText = '1-bedroom $1,500 available immediately. 50% AMI income restricted.';
    const lowellFeatures = makeFeatures({
      unitOfferings: [makeOffering({ amiTiers: cf([50], 'high', '50% AMI') })],
      eligibility: lotteryFeatures.eligibility,
    });
    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          jurisdictions: [
            { state: 'MA', countyOrBorough: 'Middlesex', municipalities: ['Lowell'] },
          ],
          eligibility: { ...makeCriteria().eligibility, annualGrossIncomeUsd: 55_000 },
        }),
        features: lowellFeatures,
        rawText: lowellText,
        timezone: 'America/New_York',
        location: { state: 'MA', countyOrBorough: 'Middlesex', municipality: 'Lowell' },
      }).rejectRuleCode,
    ).toBe('INELIGIBLE_INCOME_OR_AMI');

    // Brockton (Plymouth County) resolves to Brockton HUD Metro FMR Area
    const brocktonLimits = resolveStaticHudLimitsForLocation({
      state: 'MA',
      countyOrBorough: 'Plymouth',
      municipality: 'Brockton',
      householdSize: 1,
    });
    expect(brocktonLimits.section8).toBeNull();
    expect(brocktonLimits.mtspLihtc?.areaName).toBe('Brockton, MA HUD Metro FMR Area');
    expect(brocktonLimits.mtspLihtc?.limitsByAmiPercent['50']).toBe(47_150);
  });

  /**
   * Verifies Rule 6 (`PETS_PROHIBITED`) exempts service and emotional support animals under Fair Housing rules.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 6: exempts service/ESA animals from PETS_PROHIBITED under Fair Housing law', () => {
    const rawText = '1-bedroom $1,500 available immediately. No pets allowed.';
    const features = makeFeatures({
      petsAllowed: cf(false, 'high', 'No pets allowed'),
    });

    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          pets: { required: true, species: ['dog'], isServiceOrEsa: false },
        }),
        features,
        rawText,
        timezone: 'America/New_York',
      }).rejectRuleCode,
    ).toBe('PETS_PROHIBITED');

    expect(
      evaluateHardFilters({
        criteria: makeCriteria({
          pets: { required: true, species: ['dog'], isServiceOrEsa: true },
        }),
        features,
        rawText,
        timezone: 'America/New_York',
      }).passed,
    ).toBe(true);
  });

  /**
   * Verifies Rule 7 (`INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE`) blocks walk-ups without elevators while keeping `adaBathroomRequired` as a verification question.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 7: blocks walkups/non-step-free/no-parking while keeping adaBathroomRequired as verify question', () => {
    const walkup = evaluateHardFilters({
      criteria: makeCriteria({
        accessibility: {
          stepFreeEntranceRequired: false,
          elevatorOrGroundFloorRequired: true,
          adaBathroomRequired: false,
        },
      }),
      features: makeFeatures({
        accessibility: {
          ...makeFeatures().accessibility,
          isUpperFloorWalkup: cf(true, 'high', '3rd floor walk-up'),
        },
      }),
      rawText: '1-bedroom $1,500 available immediately. 3rd floor walk-up.',
      timezone: 'America/New_York',
    });
    expect(walkup.passed).toBe(false);
    expect(walkup.rejectRuleCode).toBe('INACCESSIBLE_OR_MISSING_REQUIRED_FEATURE');

    const adaCheck = evaluateHardFilters({
      criteria: makeCriteria({
        accessibility: {
          stepFreeEntranceRequired: false,
          elevatorOrGroundFloorRequired: false,
          adaBathroomRequired: true,
        },
      }),
      features: makeFeatures(),
      rawText: '1-bedroom $1,500 available immediately.',
      timezone: 'America/New_York',
    });
    expect(adaCheck.passed).toBe(true);
    expect(adaCheck.mandatoryVerifyQuestions.some((q) => /bathroom/i.test(q))).toBe(true);
  });

  /**
   * Verifies Rule 8 (`OUT_OF_JURISDICTION`) distinguishes Suffolk NY from Suffolk MA and passes through unresolved locations.
   * @see ../../../../specs/05-evaluation-pipeline-and-ami.md#3-deterministic-hard-filter-gate-pure-typescript-zero-llm-cost
   */
  it('Rule 8: distinguishes Suffolk NY vs Suffolk MA and passes through unknown locations', () => {
    const criteria = makeCriteria({
      jurisdictions: [{ state: 'NY', countyOrBorough: 'Suffolk' }],
    });

    expect(
      evaluateHardFilters({
        criteria,
        features: makeFeatures(),
        rawText: '1-bedroom $1,500 available immediately.',
        timezone: 'America/New_York',
        location: { state: 'MA', countyOrBorough: 'Suffolk', municipality: 'Boston' },
      }).rejectRuleCode,
    ).toBe('OUT_OF_JURISDICTION');

    expect(
      evaluateHardFilters({
        criteria,
        features: makeFeatures(),
        rawText: '1-bedroom $1,500 available immediately.',
        timezone: 'America/New_York',
        location: { state: 'NY', municipality: 'Bay Shore' },
      }).passed,
    ).toBe(true);

    expect(
      evaluateHardFilters({
        criteria,
        features: makeFeatures(),
        rawText: '1-bedroom $1,500 available immediately.',
        timezone: 'America/New_York',
        location: {},
      }).passed,
    ).toBe(true);
  });
});
