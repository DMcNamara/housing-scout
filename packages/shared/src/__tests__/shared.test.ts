import { describe, expect, it } from 'vitest';
import {
  ADAPTER_TYPES,
  AGE_TIERS,
  APPLICATION_STATUSES,
  ExtractedFeaturesSchema,
  FEEDBACK_RATINGS,
  FEEDBACK_REPORT_FLAGS,
  FEEDBACK_SOURCES,
  formatLocalDeadline,
  getDigestWindowStartDate,
  getLocalDateString,
  getLocalTimeString,
  HouseHuntMemoryDocSchema,
  HUNT_ROLES,
  IanaTimezoneSchema,
  INVITE_ROLES,
  isDeadlinePassed,
  isDigestDue,
  isValidCalendarDate,
  isValidIanaTimezone,
  isValidLocalTimeHHMM,
  JUDGE_TIERS,
  LocalTimeHHMMSchema,
  localDeadlineToUtcDate,
  MAX_MEMORY_RULES,
  PIPELINE_TRIGGERS,
  SEEN_DISPOSITIONS,
  StructuredCriteriaSchema,
  sanitizeCriteriaForLlm,
  startOfRecentLocalDays,
  VOUCHER_TYPES,
} from '../index.js';

const baseCriteria = {
  jurisdictions: [{ state: 'NY' as const, countyOrBorough: 'Nassau' }],
  maxMonthlyRent: 1600,
  minBedrooms: 1,
  pets: { required: false },
  accessibility: {
    stepFreeEntranceRequired: true,
    elevatorOrGroundFloorRequired: true,
    adaBathroomRequired: false,
  },
  amenities: {
    laundry: 'in_building' as const,
    parkingRequired: false,
    centralAcPreferred: true,
    nearTransitPreferred: true,
  },
  eligibility: {
    householdSize: 1,
    ageTier: '65_plus' as const,
    applicantAge: 70,
    annualGrossIncomeUsd: 28500,
    vouchers: ['section_8' as const],
    includeWaitlistsAndLotteries: true,
  },
};

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };
const baseExtractedFeatures = {
  unitOfferings: [
    {
      label: '1BR 50% AMI',
      bedrooms: { value: 1, confidence: 'high' as const, quote: '1 Bedroom' },
      monthlyRent: { value: 1250, confidence: 'high' as const, quote: '$1,250/month' },
      rentIsIncomeBased: { value: false, confidence: 'high' as const, quote: '$1,250/month' },
      amiTiers: { value: [50], confidence: 'high' as const, quote: '50% AMI' },
      minAnnualIncomeRequiredUsd: { value: 42858, confidence: 'high' as const, quote: '$42,858' },
      maxAnnualIncomeCapUsd: { value: 57550, confidence: 'high' as const, quote: '$57,550' },
      householdSizeMin: { value: 1, confidence: 'high' as const, quote: '1-2 persons' },
      householdSizeMax: { value: 2, confidence: 'high' as const, quote: '1-2 persons' },
    },
  ],
  utilitiesIncluded: {
    value: ['heat', 'hot_water'] as Array<'heat' | 'hot_water'>,
    confidence: 'high' as const,
    quote: 'heat/HW incl',
  },
  petsAllowed: unknownField,
  petNotes: unknownField,
  acType: { value: 'central' as const, confidence: 'medium' as const, quote: 'central air' },
  laundry: {
    value: 'in_building' as const,
    confidence: 'high' as const,
    quote: 'laundry room on site',
  },
  hasParking: { value: true, confidence: 'high' as const, quote: 'off-street parking included' },
  accessibility: {
    hasElevator: { value: true, confidence: 'high' as const, quote: 'elevator building' },
    isGroundFloor: unknownField,
    isUpperFloorWalkup: { value: false, confidence: 'high' as const, quote: 'elevator building' },
    stepFreeEntrance: { value: true, confidence: 'medium' as const, quote: 'ramp at entrance' },
    adaAccommodations: unknownField,
  },
  eligibility: {
    isIncomeRestricted: { value: true, confidence: 'high' as const, quote: 'AMI lottery' },
    ageRestrictedMin: { value: 62, confidence: 'high' as const, quote: '62+ senior housing' },
    acceptsVouchers: { value: true, confidence: 'high' as const, quote: 'vouchers welcome' },
  },
  availability: {
    type: { value: 'lottery' as const, confidence: 'high' as const, quote: 'open lottery' },
    availableDate: unknownField,
    applicationDeadline: {
      value: '2027-01-15',
      confidence: 'high' as const,
      quote: 'Due Jan 15, 2027',
    },
  },
  contactPhone: { value: '516-555-0199', confidence: 'high' as const, quote: '516-555-0199' },
  scamOrDuplicateRedFlags: [],
};

function withTemporalDisabled<T>(fn: () => T): T {
  const host = globalThis as { Temporal?: unknown };
  const originalTemporal = host.Temporal;
  host.Temporal = undefined;
  try {
    return fn();
  } finally {
    host.Temporal = originalTemporal;
  }
}

describe('specs/01 enum tuples', () => {
  it('matches the exact categorical tuples specified in specs/01-data-model.md', () => {
    expect(HUNT_ROLES).toEqual(['owner', 'editor', 'viewer']);
    expect(INVITE_ROLES).toEqual(['editor', 'viewer']);
    expect(ADAPTER_TYPES).toEqual([
      'inbound_email',
      'lihp',
      'nys_housing',
      'nyc_housing_connect',
      'housing_navigator_ma',
      'manual',
    ]);
    expect(SEEN_DISPOSITIONS).toEqual([
      'matched',
      'rejected_hard_filter',
      'rejected_judge',
      'expired',
    ]);
    expect(JUDGE_TIERS).toEqual(['strong', 'possible', 'weak']);
    expect(APPLICATION_STATUSES).toEqual([
      'new',
      'interested',
      'reviewing',
      'applied',
      'waitlisted',
      'passed',
      'unavailable',
    ]);
    expect(FEEDBACK_RATINGS).toEqual(['interested', 'maybe', 'not_a_fit']);
    expect(FEEDBACK_REPORT_FLAGS).toEqual(['listing_gone', 'bad_data', 'scam_suspected']);
    expect(FEEDBACK_SOURCES).toEqual(['web', 'email_link']);
    expect(PIPELINE_TRIGGERS).toEqual(['scheduled', 'manual']);
    expect(AGE_TIERS).toEqual(['unspecified', 'under_55', '55_to_61', '62_to_64', '65_plus']);
    expect(VOUCHER_TYPES).toEqual(['section_8', 'mrvp', 'cityfheps', 'other']);
  });
});

describe('StructuredCriteriaSchema, rejections & privacy sanitization', () => {
  it('strips duplicated timezone and digestTimeLocal fields when supplied', () => {
    const parsed = StructuredCriteriaSchema.parse({
      ...baseCriteria,
      timezone: 'America/New_York',
      digestTimeLocal: '08:00',
    });
    expect(parsed.eligibility.annualGrossIncomeUsd).toBe(28500);
    expect('timezone' in parsed).toBe(false);
    expect('digestTimeLocal' in parsed).toBe(false);
  });

  it('rejects empty jurisdictions, out-of-range householdSize, negative rent, and invalid ageTier', () => {
    expect(() => StructuredCriteriaSchema.parse({ ...baseCriteria, jurisdictions: [] })).toThrow();
    expect(() =>
      StructuredCriteriaSchema.parse({
        ...baseCriteria,
        eligibility: { ...baseCriteria.eligibility, householdSize: 80 },
      }),
    ).toThrow();
    expect(() =>
      StructuredCriteriaSchema.parse({
        ...baseCriteria,
        eligibility: { ...baseCriteria.eligibility, householdSize: 0 },
      }),
    ).toThrow();
    expect(() =>
      StructuredCriteriaSchema.parse({ ...baseCriteria, maxMonthlyRent: -100 }),
    ).toThrow();
    expect(() => StructuredCriteriaSchema.parse({ ...baseCriteria, maxMonthlyRent: 0 })).toThrow();
    expect(() =>
      StructuredCriteriaSchema.parse({
        ...baseCriteria,
        eligibility: { ...baseCriteria.eligibility, ageTier: 'senior' },
      }),
    ).toThrow();
  });

  it('rejects invalid IANA timezones and invalid HH:mm strings', () => {
    expect(isValidIanaTimezone('America/New_York')).toBe(true);
    expect(isValidIanaTimezone('Not/A_Zone')).toBe(false);
    expect(isValidLocalTimeHHMM('08:00')).toBe(true);
    expect(isValidLocalTimeHHMM('23:59')).toBe(true);
    expect(isValidLocalTimeHHMM('24:00')).toBe(false);
    expect(isValidLocalTimeHHMM('8:00')).toBe(false);

    expect(IanaTimezoneSchema.parse('America/New_York')).toBe('America/New_York');
    expect(LocalTimeHHMMSchema.parse('08:00')).toBe('08:00');
    expect(() => IanaTimezoneSchema.parse('Mars/Olympus')).toThrow();
    expect(() => LocalTimeHHMMSchema.parse('25:15')).toThrow();
  });

  it('strips annualGrossIncomeUsd when sanitizing for LLM payloads', () => {
    const sanitized = sanitizeCriteriaForLlm(baseCriteria);
    expect('annualGrossIncomeUsd' in sanitized.eligibility).toBe(false);
    expect(JSON.stringify(sanitized)).not.toContain('28500');
    expect(JSON.stringify(sanitized)).not.toContain('annualGrossIncomeUsd');
    expect(sanitized.eligibility.householdSize).toBe(1);
    expect(sanitized.eligibility.vouchers).toEqual(['section_8']);
  });

  it('validates ExtractedFeaturesSchema and preserves householdSizeMin/Max', () => {
    const parsed = ExtractedFeaturesSchema.parse(baseExtractedFeatures);
    expect(parsed.unitOfferings).toHaveLength(1);
    expect(parsed.unitOfferings[0]?.householdSizeMin?.value).toBe(1);
    expect(parsed.unitOfferings[0]?.householdSizeMax?.value).toBe(2);
    expect(parsed.hasParking.value).toBe(true);
  });

  it('rejects invalid confidence, >160-char quote, negative rent, non-date deadline, and bad householdSizeMin/Max', () => {
    // confidence enum
    expect(() =>
      ExtractedFeaturesSchema.parse({
        ...baseExtractedFeatures,
        hasParking: { value: true, confidence: 'certain', quote: 'parking' },
      }),
    ).toThrow();

    // 160-char quote accepted, 161-char quote rejected
    expect(() =>
      ExtractedFeaturesSchema.parse({
        ...baseExtractedFeatures,
        hasParking: { value: true, confidence: 'high', quote: 'a'.repeat(160) },
      }),
    ).not.toThrow();
    expect(() =>
      ExtractedFeaturesSchema.parse({
        ...baseExtractedFeatures,
        hasParking: { value: true, confidence: 'high', quote: 'a'.repeat(161) },
      }),
    ).toThrow();

    // Negative rent rejected
    expect(() =>
      ExtractedFeaturesSchema.parse({
        ...baseExtractedFeatures,
        unitOfferings: [
          {
            ...baseExtractedFeatures.unitOfferings[0],
            monthlyRent: { value: -1, confidence: 'high', quote: '-$1' },
          },
        ],
      }),
    ).toThrow();

    // Non-date strings rejected for applicationDeadline and availableDate
    for (const badDate of ['Jan 15, 2027', '2027/01/15', 'not-a-date']) {
      expect(() =>
        ExtractedFeaturesSchema.parse({
          ...baseExtractedFeatures,
          availability: {
            ...baseExtractedFeatures.availability,
            applicationDeadline: { value: badDate, confidence: 'high', quote: badDate },
          },
        }),
      ).toThrow();
      expect(() =>
        ExtractedFeaturesSchema.parse({
          ...baseExtractedFeatures,
          availability: {
            ...baseExtractedFeatures.availability,
            availableDate: { value: badDate, confidence: 'high', quote: badDate },
          },
        }),
      ).toThrow();
    }

    // householdSizeMin/Max bounds
    expect(() =>
      ExtractedFeaturesSchema.parse({
        ...baseExtractedFeatures,
        unitOfferings: [
          {
            ...baseExtractedFeatures.unitOfferings[0],
            householdSizeMin: { value: 0, confidence: 'high', quote: '0' },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      ExtractedFeaturesSchema.parse({
        ...baseExtractedFeatures,
        unitOfferings: [
          {
            ...baseExtractedFeatures.unitOfferings[0],
            householdSizeMax: { value: 13, confidence: 'high', quote: '13' },
          },
        ],
      }),
    ).toThrow();
  });
});

describe('HouseHuntMemoryDocSchema', () => {
  const makeRule = (i: number, statement = `Preference statement ${i}`) => ({
    ruleId: `rule-${i}`,
    category: 'soft_signal' as const,
    statement,
    updatedAt: '2026-12-29T12:00:00Z',
  });

  it(`enforces the ${MAX_MEMORY_RULES}-rule ceiling`, () => {
    expect(() =>
      HouseHuntMemoryDocSchema.parse({
        narrativeSummary: 'Quiet ground-floor apartment near transit.',
        rules: Array.from({ length: 40 }, (_, i) => makeRule(i)),
      }),
    ).not.toThrow();

    expect(() =>
      HouseHuntMemoryDocSchema.parse({
        narrativeSummary: 'Too many rules.',
        rules: Array.from({ length: 41 }, (_, i) => makeRule(i)),
      }),
    ).toThrow();
  });

  it('enforces the 200-character rule statement ceiling', () => {
    expect(() =>
      HouseHuntMemoryDocSchema.parse({
        narrativeSummary: 'Valid rule length.',
        rules: [makeRule(1, 'x'.repeat(200))],
      }),
    ).not.toThrow();
    expect(() =>
      HouseHuntMemoryDocSchema.parse({
        narrativeSummary: 'Too long rule.',
        rules: [makeRule(1, 'x'.repeat(201))],
      }),
    ).toThrow();
  });
});

describe.each([
  { mode: 'Temporal', run: <T>(fn: () => T) => fn() },
  { mode: 'Intl fallback', run: withTemporalDisabled },
])('Timezone utilities ($mode)', ({ run }) => {
  it('evaluates exact lottery deadline cutoff at 23:59:59 vs 00:00:00 local time', () => {
    run(() => {
      // 2027-01-16T04:59:59Z is 2027-01-15 23:59:59 EST -> STILL OPEN
      const lastSecond = new Date('2027-01-16T04:59:59.000Z');
      expect(getLocalDateString(lastSecond, 'America/New_York')).toBe('2027-01-15');
      expect(getLocalTimeString(lastSecond, 'America/New_York')).toBe('23:59');
      expect(isDeadlinePassed('2027-01-15', 'America/New_York', lastSecond)).toBe(false);

      // 2027-01-16T05:00:00Z is 2027-01-16 00:00:00 EST -> PASSED
      const midnightNextDay = new Date('2027-01-16T05:00:00.000Z');
      expect(isDeadlinePassed('2027-01-15', 'America/New_York', midnightNextDay)).toBe(true);
    });
  });

  it('handles EST/EDT and both 2027 DST transition days (2027-03-14 and 2027-11-07)', () => {
    run(() => {
      // Winter (EST = UTC-5): 12:59Z = 07:59 EST; 13:00Z = 08:00 EST
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-15T12:59:00.000Z'),
        }),
      ).toBe(false);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-15T13:00:00.000Z'),
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-15',
          timezone: 'America/New_York',
          now: new Date('2027-01-15T14:00:00.000Z'),
        }),
      ).toBe(false);

      // Spring forward 2027-03-14 (clocks jump 02:00 EST -> 03:00 EDT; 08:00 EDT = 12:00Z)
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-03-13',
          timezone: 'America/New_York',
          now: new Date('2027-03-14T11:59:00.000Z'),
        }),
      ).toBe(false);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-03-13',
          timezone: 'America/New_York',
          now: new Date('2027-03-14T12:00:00.000Z'),
        }),
      ).toBe(true);
      expect(
        isDeadlinePassed('2027-03-14', 'America/New_York', new Date('2027-03-15T03:59:59.000Z')),
      ).toBe(false);
      expect(
        isDeadlinePassed('2027-03-14', 'America/New_York', new Date('2027-03-15T04:00:00.000Z')),
      ).toBe(true);

      // Fall back 2027-11-07 (clocks repeat 01:00..01:59; 08:00 EST = 13:00Z)
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-11-06',
          timezone: 'America/New_York',
          now: new Date('2027-11-07T12:59:00.000Z'),
        }),
      ).toBe(false);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-11-06',
          timezone: 'America/New_York',
          now: new Date('2027-11-07T13:00:00.000Z'),
        }),
      ).toBe(true);
      expect(
        isDeadlinePassed('2027-11-07', 'America/New_York', new Date('2027-11-08T04:59:59.000Z')),
      ).toBe(false);
      expect(
        isDeadlinePassed('2027-11-07', 'America/New_York', new Date('2027-11-08T05:00:00.000Z')),
      ).toBe(true);
    });
  });

  it('handles first-ever digest (null), custom windowMinutes, and bounds delivery window', () => {
    run(() => {
      // First-ever digest (lastDigestSentLocalDate: null)
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: null,
          timezone: 'America/New_York',
          now: new Date('2027-01-15T12:59:00.000Z'),
        }),
      ).toBe(false);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: null,
          timezone: 'America/New_York',
          now: new Date('2027-01-15T13:00:00.000Z'),
        }),
      ).toBe(true);

      // Default 2-hour window bounds
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-15T14:59:00.000Z'), // 09:59 EST
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-15T15:00:00.000Z'), // 10:00 EST
        }),
      ).toBe(false);

      // Custom windowMinutes (30 min)
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          windowMinutes: 30,
          now: new Date('2027-01-15T13:29:00.000Z'), // 08:29 EST
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          windowMinutes: 30,
          now: new Date('2027-01-15T13:30:00.000Z'), // 08:30 EST
        }),
      ).toBe(false);
    });
  });

  it('wraps late-night digest windows past midnight without double-sending or skipping days', () => {
    run(() => {
      // 23:30 EST with default 120m window => [2027-01-15 23:30, 2027-01-16 01:30)
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T04:29:00.000Z'), // 2027-01-15 23:29 EST
        }),
      ).toBe(false);
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T04:30:00.000Z'), // 2027-01-15 23:30 EST
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T05:00:00.000Z'), // 2027-01-16 00:00 EST (after midnight)
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T06:29:00.000Z'), // 2027-01-16 01:29 EST
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T06:30:00.000Z'), // 2027-01-16 01:30 EST
        }),
      ).toBe(false);

      // Already sent for window starting 2027-01-15 -> must NOT double-send after midnight
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-15',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T05:00:00.000Z'),
        }),
      ).toBe(false);
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2027-01-15',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T06:00:00.000Z'),
        }),
      ).toBe(false);

      // Year rollover: 2027-01-01 00:30 EST belongs to window started 2026-12-31
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2026-12-30',
          timezone: 'America/New_York',
          now: new Date('2027-01-01T05:30:00.000Z'),
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '23:30',
          lastDigestSentLocalDate: '2026-12-31',
          timezone: 'America/New_York',
          now: new Date('2027-01-01T05:30:00.000Z'),
        }),
      ).toBe(false);

      // 7-day hourly sweep simulation at :00 for digestTimeLocal: '23:30'
      let lastSent: string | null = null;
      const startMs = Date.parse('2027-01-15T05:00:00.000Z'); // 2027-01-15 00:00 EST
      let sendCount = 0;
      const sentWindowDates: string[] = [];
      for (let hour = 0; hour < 7 * 24; hour += 1) {
        const now = new Date(startMs + hour * 3_600_000);
        if (
          isDigestDue({
            digestTimeLocal: '23:30',
            lastDigestSentLocalDate: lastSent,
            timezone: 'America/New_York',
            now,
          })
        ) {
          const windowStart = getDigestWindowStartDate({
            digestTimeLocal: '23:30',
            timezone: 'America/New_York',
            now,
          });
          expect(windowStart).not.toBeNull();
          sentWindowDates.push(windowStart as string);
          lastSent = windowStart;
          sendCount += 1;
        }
      }
      expect(sendCount).toBe(7);
      // Starting at 2027-01-15 00:00 EST hits the tail of the 2027-01-14 23:30 window,
      // then fires once per evening window at 00:00 EST through 2027-01-20 (7 total).
      expect(sentWindowDates).toEqual([
        '2027-01-14',
        '2027-01-15',
        '2027-01-16',
        '2027-01-17',
        '2027-01-18',
        '2027-01-19',
        '2027-01-20',
      ]);
    });
  });

  it('recognizes real calendar dates only', () => {
    expect(isValidCalendarDate('2028-02-29')).toBe(true);
    for (const bad of ['2027-02-30', '2027-02-29', '2027-13-01', '2027-1-5', 'soon', '']) {
      expect(isValidCalendarDate(bad)).toBe(false);
    }
  });

  it('converts local deadlines to exact UTC 23:59:59 instants across EST and EDT', () => {
    run(() => {
      expect(localDeadlineToUtcDate('2027-01-15', 'America/New_York').toISOString()).toBe(
        '2027-01-16T04:59:59.000Z',
      );
      expect(localDeadlineToUtcDate('2027-07-15', 'America/New_York').toISOString()).toBe(
        '2027-07-16T03:59:59.000Z',
      );
    });
  });

  it('formats winter (EST) and summer (EDT) deadlines with accurate abbreviations', () => {
    run(() => {
      expect(formatLocalDeadline('2027-01-15', 'America/New_York')).toBe(
        'Friday, Jan 15, 2027 — Apply by 11:59 PM EST',
      );
      expect(formatLocalDeadline('2027-07-15', 'America/New_York')).toBe(
        'Thursday, Jul 15, 2027 — Apply by 11:59 PM EDT',
      );
      expect(formatLocalDeadline('2027-01-15', 'Asia/Tokyo')).toBe(
        'Friday, Jan 15, 2027 — Apply by 11:59 PM GMT+9',
      );
    });
  });

  it('throws on invalid timezone, invalid digest time, invalid windowMinutes, and impossible dates', () => {
    run(() => {
      expect(() =>
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: null,
          timezone: 'Not/A_Zone',
        }),
      ).toThrow();
      expect(() =>
        isDigestDue({
          digestTimeLocal: '25:00',
          lastDigestSentLocalDate: null,
          timezone: 'America/New_York',
        }),
      ).toThrow();
      expect(() =>
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2026-02-30',
          timezone: 'America/New_York',
        }),
      ).toThrow();
      for (const badWindow of [0, -1, 1440]) {
        expect(() =>
          isDigestDue({
            digestTimeLocal: '08:00',
            lastDigestSentLocalDate: null,
            timezone: 'America/New_York',
            windowMinutes: badWindow,
          }),
        ).toThrow();
      }
      expect(() => isDeadlinePassed('2026-02-30', 'America/New_York')).toThrow();
      expect(() => isDeadlinePassed('2027-01-15', 'Not/A_Zone')).toThrow();
      expect(() => formatLocalDeadline('2026-02-30', 'America/New_York')).toThrow();
      expect(() => formatLocalDeadline('2027-01-15', 'Not/A_Zone')).toThrow();
    });
  });
});

describe.each([
  { mode: 'Temporal', run: <T>(fn: () => T) => fn() },
  { mode: 'Intl fallback', run: withTemporalDisabled },
])('startOfRecentLocalDays ($mode)', ({ run }) => {
  const start = (days: number, tz: string, now: string) =>
    run(() => startOfRecentLocalDays(days, tz, new Date(now)).toISOString());

  it('counts the local day containing now as day one', () => {
    // 03:00Z on Dec 31 is still Dec 30 in New York.
    expect(start(1, 'America/New_York', '2026-12-31T03:00:00Z')).toBe('2026-12-30T05:00:00.000Z');
    expect(start(30, 'America/New_York', '2026-12-31T03:00:00Z')).toBe('2026-12-01T05:00:00.000Z');
  });

  it('uses local midnight on the far side of both clock changes', () => {
    expect(start(30, 'America/New_York', '2027-03-20T16:00:00Z')).toBe('2027-02-19T05:00:00.000Z');
    expect(start(30, 'America/New_York', '2026-11-15T16:00:00Z')).toBe('2026-10-17T04:00:00.000Z');
  });

  it('rejects invalid input', () => {
    expect(() => start(0, 'America/New_York', '2026-12-31T03:00:00Z')).toThrow(/day count/);
    expect(() => start(30, 'Not/AZone', '2026-12-31T03:00:00Z')).toThrow(/timezone/);
  });
});

describe('Temporal vs Intl fallback agreement', () => {
  it('produces identical formatLocalDeadline output across UTC+7..UTC+14 and DST zones', () => {
    const cases: Array<{ date: string; tz: string }> = [
      { date: '2027-01-15', tz: 'Asia/Tokyo' },
      { date: '2027-01-15', tz: 'Pacific/Auckland' },
      { date: '2027-01-15', tz: 'Pacific/Honolulu' },
      { date: '2027-01-15', tz: 'America/New_York' },
      { date: '2027-07-15', tz: 'America/New_York' },
      { date: '2027-03-14', tz: 'America/New_York' },
      { date: '2027-11-07', tz: 'America/New_York' },
    ];
    const temporalOutputs = cases.map(({ date, tz }) => formatLocalDeadline(date, tz));
    const fallbackOutputs = withTemporalDisabled(() =>
      cases.map(({ date, tz }) => formatLocalDeadline(date, tz)),
    );
    expect(fallbackOutputs).toEqual(temporalOutputs);
  });
});
