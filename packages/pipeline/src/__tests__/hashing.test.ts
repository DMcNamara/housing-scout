import type { ExtractedFeatures } from '@housing-scout/shared';
import { describe, expect, it } from 'vitest';
import {
  canonicalizeUrl,
  computeCanonicalAddressHash,
  computeContentHash,
  normalizeBodyForContentHash,
  normalizeStreetAddress,
  normalizeUnitNumber,
  shouldResetNotifiedAt,
} from '../ingestion/hashing.js';

const unknownField = { value: null, confidence: 'unknown' as const, quote: null };

function makeFeatures(params: {
  rents?: number[];
  availabilityType?: 'immediate' | 'upcoming_date' | 'open_waitlist' | 'lottery' | 'closed' | null;
}): ExtractedFeatures {
  const rents = params.rents ?? [1500];
  return {
    unitOfferings: rents.map((rent, idx) => ({
      label: `Unit ${idx + 1}`,
      bedrooms: { value: 1, confidence: 'high', quote: '1BR' },
      monthlyRent: { value: rent, confidence: 'high', quote: `$${rent}` },
      rentIsIncomeBased: { value: false, confidence: 'high', quote: `$${rent}` },
      amiTiers: { value: [80], confidence: 'high', quote: '80% AMI' },
      minAnnualIncomeRequiredUsd: unknownField,
      maxAnnualIncomeCapUsd: unknownField,
    })),
    utilitiesIncluded: unknownField,
    petsAllowed: unknownField,
    petNotes: unknownField,
    acType: unknownField,
    laundry: unknownField,
    hasParking: unknownField,
    accessibility: {
      hasElevator: unknownField,
      isGroundFloor: unknownField,
      isUpperFloorWalkup: unknownField,
      stepFreeEntrance: unknownField,
      adaAccommodations: unknownField,
    },
    eligibility: {
      isIncomeRestricted: unknownField,
      ageRestrictedMin: unknownField,
      acceptsVouchers: unknownField,
    },
    availability: {
      type:
        params.availabilityType === null
          ? unknownField
          : {
              value: params.availabilityType ?? 'open_waitlist',
              confidence: 'high',
              quote: params.availabilityType ?? 'open_waitlist',
            },
      availableDate: unknownField,
      applicationDeadline: unknownField,
    },
    contactPhone: unknownField,
    scamOrDuplicateRedFlags: [],
  };
}

describe('canonicalizeUrl', () => {
  it('strips hash fragments and tracking params and sorts query keys', () => {
    expect(
      canonicalizeUrl(
        'https://www.lihp.org/project/chelsea-commons/?utm_source=email&b=2&fbclid=xyz&a=1#apply',
      ),
    ).toBe('https://www.lihp.org/project/chelsea-commons/?a=1&b=2');
  });
});

describe('normalizeUnitNumber & normalizeStreetAddress', () => {
  it('normalizes unit designators consistently', () => {
    expect(normalizeUnitNumber('Apt. 4-B')).toBe('4b');
    expect(normalizeUnitNumber('Unit 4B')).toBe('4b');
    expect(normalizeUnitNumber('#4b')).toBe('4b');
    expect(normalizeUnitNumber('   ')).toBeNull();
  });

  it('abbreviates USPS suffixes/directionals and splits inline unit numbers', () => {
    expect(normalizeStreetAddress('227 North 4th Avenue, Apt. 2A')).toEqual({
      street: '227 n 4th ave',
      inlineUnit: '2a',
    });
    expect(normalizeStreetAddress('300 Carleton Avenue')).toEqual({
      street: '300 carleton ave',
      inlineUnit: null,
    });
  });
});

describe('computeCanonicalAddressHash', () => {
  it('matches identical addresses across USPS abbreviations and unit formats', () => {
    const a = computeCanonicalAddressHash({
      address: '227 4th Avenue, Apt. 2-A',
      postalCode: '11706',
      municipality: 'Bay Shore',
      state: 'NY',
    });
    const b = computeCanonicalAddressHash({
      address: '227 4th Ave',
      unitNumber: 'Unit 2A',
      postalCode: '11706-1234',
      municipality: 'Bay Shore',
      state: 'NY',
    });
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it('keeps distinct unit numbers inside the same building separate', () => {
    const unit2a = computeCanonicalAddressHash({
      address: '227 4th Avenue',
      unitNumber: 'Apt 2A',
      postalCode: '11706',
      municipality: 'Bay Shore',
      state: 'NY',
    });
    const unit3b = computeCanonicalAddressHash({
      address: '227 4th Avenue',
      unitNumber: 'Apt 3B',
      postalCode: '11706',
      municipality: 'Bay Shore',
      state: 'NY',
    });
    expect(unit2a).not.toBe(unit3b);
  });

  it('falls back to municipality + state when postalCode is absent', () => {
    const a = computeCanonicalAddressHash({
      address: '15 Bond Street',
      municipality: 'Great Neck',
      state: 'ny',
    });
    const b = computeCanonicalAddressHash({
      address: '15 Bond St.',
      municipality: '  great neck ',
      state: 'NY',
    });
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it('prefers postalCode over municipality + state when available', () => {
    const zipOnly = computeCanonicalAddressHash({
      address: '300 Carleton Avenue',
      postalCode: '11722',
    });
    const zipAndMuni = computeCanonicalAddressHash({
      address: '300 Carleton Ave',
      postalCode: '11722',
      municipality: 'Central Islip',
      state: 'NY',
    });
    expect(zipOnly).toBe(zipAndMuni);
  });

  it('returns null when address or location anchor is missing', () => {
    expect(computeCanonicalAddressHash({ postalCode: '11722' })).toBeNull();
    expect(computeCanonicalAddressHash({ address: '300 Carleton Ave' })).toBeNull();
  });
});

describe('computeContentHash', () => {
  it('ignores whitespace jitter, utm params, and volatile timestamps', () => {
    const base = computeContentHash({
      listedRentHint: 2160,
      title: 'Chelsea Commons',
      rawText:
        'Studio $2,160/mo. Last updated: Dec 29, 2026 at 8:00 AM EST. Apply at https://www.lihp.org/apply?utm_source=web&id=5',
    });
    const noisy = computeContentHash({
      listedRentHint: 2160,
      title: '  Chelsea   Commons ',
      rawText:
        'Studio   $2,160/mo.\nLast updated: Dec 30, 2026 at 6:05 AM EST.\n2026-12-30T11:05:00Z\nApply at https://www.lihp.org/apply?id=5&utm_campaign=digest',
    });
    expect(base).toBe(noisy);
    expect(normalizeBodyForContentHash('Updated on 2026-12-30 14:55')).toBe('');
  });

  it('changes when listedRentHint or body description changes', () => {
    const original = computeContentHash({
      listedRentHint: 2160,
      title: 'Chelsea Commons',
      rawText: 'Studio $2,160/mo in Bay Shore, NY.',
    });
    const priceDrop = computeContentHash({
      listedRentHint: 1950,
      title: 'Chelsea Commons',
      rawText: 'Studio $2,160/mo in Bay Shore, NY.',
    });
    const textEdit = computeContentHash({
      listedRentHint: 2160,
      title: 'Chelsea Commons',
      rawText: 'Studio $2,160/mo in Bay Shore, NY. Elevator available.',
    });
    expect(original).not.toBe(priceDrop);
    expect(original).not.toBe(textEdit);
  });
});

describe('shouldResetNotifiedAt', () => {
  it('resets when lowest rent decreases by >= $50', () => {
    expect(
      shouldResetNotifiedAt(makeFeatures({ rents: [2160] }), makeFeatures({ rents: [2110] })),
    ).toBe(true);
    expect(
      shouldResetNotifiedAt(
        makeFeatures({ rents: [2138, 2417] }),
        makeFeatures({ rents: [1999, 2417] }),
      ),
    ).toBe(true);
  });

  it('does not reset for rent drop < $50 or rent increase', () => {
    expect(
      shouldResetNotifiedAt(makeFeatures({ rents: [2160] }), makeFeatures({ rents: [2111] })),
    ).toBe(false);
    expect(
      shouldResetNotifiedAt(makeFeatures({ rents: [1900] }), makeFeatures({ rents: [2000] })),
    ).toBe(false);
  });

  it('resets when availability transitions from closed to open/waitlist/lottery', () => {
    expect(
      shouldResetNotifiedAt(
        makeFeatures({ availabilityType: 'closed' }),
        makeFeatures({ availabilityType: 'open_waitlist' }),
      ),
    ).toBe(true);
    expect(
      shouldResetNotifiedAt(
        makeFeatures({ availabilityType: 'closed' }),
        makeFeatures({ availabilityType: 'lottery' }),
      ),
    ).toBe(true);
    expect(
      shouldResetNotifiedAt(
        makeFeatures({ availabilityType: 'open_waitlist' }),
        makeFeatures({ availabilityType: 'immediate' }),
      ),
    ).toBe(false);
    expect(
      shouldResetNotifiedAt(
        makeFeatures({ availabilityType: 'open_waitlist' }),
        makeFeatures({ availabilityType: 'open_waitlist' }),
        { wasPreviouslyClosed: true },
      ),
    ).toBe(true);
  });
});
