import { describe, expect, it } from 'vitest';
import {
  ADAPTER_TYPES,
  AGE_TIERS,
  APPLICATION_STATUSES,
  ExtractedFeaturesSchema,
  formatLocalDeadline,
  getLocalDateString,
  getLocalTimeString,
  HouseHuntMemoryDocSchema,
  IanaTimezoneSchema,
  isDeadlinePassed,
  isDigestDue,
  isValidIanaTimezone,
  isValidLocalTimeHHMM,
  LocalTimeHHMMSchema,
  MAX_MEMORY_RULES,
  StructuredCriteriaSchema,
  sanitizeCriteriaForLlm,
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

describe('StructuredCriteriaSchema, enums & privacy sanitization', () => {
  it('validates a full senior housing criteria payload without duplicated timezone fields', () => {
    const parsed = StructuredCriteriaSchema.parse(baseCriteria);
    expect(parsed.eligibility.annualGrossIncomeUsd).toBe(28500);
    expect('timezone' in parsed).toBe(false);
    expect('digestTimeLocal' in parsed).toBe(false);
  });

  it('excludes craigslist adapter, includes interested status, and uses unambiguous age tiers', () => {
    expect(ADAPTER_TYPES).not.toContain('craigslist');
    expect(APPLICATION_STATUSES).toContain('interested');
    expect(AGE_TIERS).toEqual(['unspecified', 'under_55', '55_to_61', '62_to_64', '65_plus']);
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

  it('validates multi-offering ExtractedFeaturesSchema including hasParking', () => {
    const unknownBool = { value: null, confidence: 'unknown' as const, quote: null };
    const parsed = ExtractedFeaturesSchema.parse({
      unitOfferings: [
        {
          label: '1BR 50% AMI',
          bedrooms: { value: 1, confidence: 'high', quote: '1 Bedroom' },
          monthlyRent: { value: 1250, confidence: 'high', quote: '$1,250/month' },
          rentIsIncomeBased: { value: false, confidence: 'high', quote: '$1,250/month' },
          amiTiers: { value: [50], confidence: 'high', quote: '50% AMI' },
          minAnnualIncomeRequiredUsd: { value: 42858, confidence: 'high', quote: '$42,858' },
          maxAnnualIncomeCapUsd: { value: 57550, confidence: 'high', quote: '$57,550' },
          householdSizeMin: { value: 1, confidence: 'high', quote: '1-2 persons' },
          householdSizeMax: { value: 2, confidence: 'high', quote: '1-2 persons' },
        },
        {
          label: 'Studio 30% AMI',
          bedrooms: { value: 0, confidence: 'high', quote: 'Studio' },
          monthlyRent: { value: 850, confidence: 'high', quote: '$850/month' },
          rentIsIncomeBased: { value: false, confidence: 'high', quote: '$850/month' },
          amiTiers: { value: [30], confidence: 'high', quote: '30% AMI' },
          minAnnualIncomeRequiredUsd: { value: 29143, confidence: 'high', quote: '$29,143' },
          maxAnnualIncomeCapUsd: { value: 34550, confidence: 'high', quote: '$34,550' },
        },
      ],
      utilitiesIncluded: {
        value: ['heat', 'hot_water'],
        confidence: 'high',
        quote: 'heat/HW incl',
      },
      petsAllowed: unknownBool,
      petNotes: { value: null, confidence: 'unknown', quote: null },
      acType: { value: 'central', confidence: 'medium', quote: 'central air' },
      laundry: { value: 'in_building', confidence: 'high', quote: 'laundry room on site' },
      hasParking: { value: true, confidence: 'high', quote: 'off-street parking included' },
      accessibility: {
        hasElevator: { value: true, confidence: 'high', quote: 'elevator building' },
        isGroundFloor: unknownBool,
        isUpperFloorWalkup: { value: false, confidence: 'high', quote: 'elevator building' },
        stepFreeEntrance: { value: true, confidence: 'medium', quote: 'ramp at entrance' },
        adaAccommodations: { value: null, confidence: 'unknown', quote: null },
      },
      eligibility: {
        isIncomeRestricted: { value: true, confidence: 'high', quote: 'AMI lottery' },
        ageRestrictedMin: { value: 62, confidence: 'high', quote: '62+ senior housing' },
        acceptsVouchers: { value: true, confidence: 'high', quote: 'vouchers welcome' },
      },
      availability: {
        type: { value: 'lottery', confidence: 'high', quote: 'open lottery' },
        availableDate: { value: null, confidence: 'unknown', quote: null },
        applicationDeadline: { value: '2027-01-15', confidence: 'high', quote: 'Due Jan 15, 2027' },
      },
      contactPhone: { value: '516-555-0199', confidence: 'high', quote: '516-555-0199' },
      scamOrDuplicateRedFlags: [],
    });
    expect(parsed.unitOfferings).toHaveLength(2);
    expect(parsed.hasParking.value).toBe(true);
  });
});

describe('HouseHuntMemoryDocSchema', () => {
  it(`enforces the ${MAX_MEMORY_RULES}-rule ceiling`, () => {
    const makeRule = (i: number) => ({
      ruleId: `rule-${i}`,
      category: 'soft_signal' as const,
      statement: `Preference statement ${i}`,
      updatedAt: '2026-12-29T12:00:00Z',
    });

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
});

describe('Temporal timezone utilities', () => {
  it('evaluates lottery deadline at 23:59:59 local time rather than UTC midnight', () => {
    // 2027-01-16T03:30:00Z is 2027-01-15 22:30 EST -> deadline 2027-01-15 is NOT passed
    const stillOpen = new Date('2027-01-16T03:30:00.000Z');
    expect(getLocalDateString(stillOpen, 'America/New_York')).toBe('2027-01-15');
    expect(getLocalTimeString(stillOpen, 'America/New_York')).toBe('22:30');
    expect(isDeadlinePassed('2027-01-15', 'America/New_York', stillOpen)).toBe(false);

    // 2027-01-16T05:00:01Z is 2027-01-16 00:00:01 EST -> deadline 2027-01-15 IS passed
    const expired = new Date('2027-01-16T05:00:01.000Z');
    expect(isDeadlinePassed('2027-01-15', 'America/New_York', expired)).toBe(true);
  });

  it('handles EST and EDT DST boundaries for daily digest eligibility without double-sending', () => {
    // Winter (EST = UTC-5): 12:59Z = 07:59 EST (not due); 13:00Z = 08:00 EST (due)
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
    // Already sent on 2027-01-15 -> never double-send
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-01-15',
        timezone: 'America/New_York',
        now: new Date('2027-01-15T18:00:00.000Z'),
      }),
    ).toBe(false);

    // Summer (EDT = UTC-4): 11:59Z = 07:59 EDT (not due); 12:00Z = 08:00 EDT (due)
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-07-14',
        timezone: 'America/New_York',
        now: new Date('2027-07-15T11:59:00.000Z'),
      }),
    ).toBe(false);
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-07-14',
        timezone: 'America/New_York',
        now: new Date('2027-07-15T12:00:00.000Z'),
      }),
    ).toBe(true);
  });

  it('formats deadlines with explicit local timezone abbreviation', () => {
    const formatted = formatLocalDeadline('2027-01-15', 'America/New_York');
    expect(formatted).toContain('Friday');
    expect(formatted).toContain('Jan 15, 2027');
    expect(formatted).toContain('11:59 PM EST');
  });

  it('bounds isDigestDue to the 2-hour delivery window so late-night sweeps wait for morning', () => {
    // 08:00 EST (13:00Z) -> due
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-01-14',
        timezone: 'America/New_York',
        now: new Date('2027-01-15T13:00:00.000Z'),
      }),
    ).toBe(true);
    // 09:59 EST (14:59Z) -> still inside 2h window
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-01-14',
        timezone: 'America/New_York',
        now: new Date('2027-01-15T14:59:00.000Z'),
      }),
    ).toBe(true);
    // 10:00 EST (15:00Z) -> outside 2h window
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-01-14',
        timezone: 'America/New_York',
        now: new Date('2027-01-15T15:00:00.000Z'),
      }),
    ).toBe(false);
    // 23:00 EST (04:00Z next day) -> must NOT send late at night
    expect(
      isDigestDue({
        digestTimeLocal: '08:00',
        lastDigestSentLocalDate: '2027-01-14',
        timezone: 'America/New_York',
        now: new Date('2027-01-16T04:00:00.000Z'),
      }),
    ).toBe(false);
  });

  it('falls back cleanly to Intl.DateTimeFormat when globalThis.Temporal is unavailable (older iPads)', () => {
    const host = globalThis as { Temporal?: unknown };
    const originalTemporal = host.Temporal;
    host.Temporal = undefined;
    try {
      const stillOpen = new Date('2027-01-16T03:30:00.000Z');
      expect(getLocalDateString(stillOpen, 'America/New_York')).toBe('2027-01-15');
      expect(getLocalTimeString(stillOpen, 'America/New_York')).toBe('22:30');
      expect(isDeadlinePassed('2027-01-15', 'America/New_York', stillOpen)).toBe(false);
      expect(
        isDeadlinePassed('2027-01-15', 'America/New_York', new Date('2027-01-16T05:00:01.000Z')),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-15T13:30:00.000Z'),
        }),
      ).toBe(true);
      expect(
        isDigestDue({
          digestTimeLocal: '08:00',
          lastDigestSentLocalDate: '2027-01-14',
          timezone: 'America/New_York',
          now: new Date('2027-01-16T04:00:00.000Z'),
        }),
      ).toBe(false);
      const formatted = formatLocalDeadline('2027-01-15', 'America/New_York');
      expect(formatted).toContain('Friday');
      expect(formatted).toContain('Jan 15, 2027');
      expect(formatted).toContain('11:59 PM EST');
    } finally {
      host.Temporal = originalTemporal;
    }
  });
});
