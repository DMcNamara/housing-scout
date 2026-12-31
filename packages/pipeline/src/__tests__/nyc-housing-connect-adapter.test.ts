import { describe, expect, it, vi } from 'vitest';
import {
  buildNycHcSearchRequestBody,
  buildNycHousingConnectCandidate,
  DEFAULT_NYC_HC_API_BASE_URL,
  DEFAULT_NYC_HC_PORTAL_BASE_URL,
  type NycHcLotteryDetail,
  type NycHcSearchItem,
  NycHousingConnectAdapter,
  normalizeNycBorough,
  resolveNycBoroughIdsFromCriteria,
} from '../adapters/nyc-housing-connect-adapter.js';
import type { AdapterCriteria, AdapterExecutionContext } from '../adapters/types.js';
import { computeCanonicalAddressHash, computeContentHash } from '../ingestion/hashing.js';
import { createDefaultAdapterRegistry } from '../ingestion/run-hunt.js';
import type { SafeFetchedText, SafeTextFetchOptions } from '../net/ssrf-fetch.js';
import { SsrfBlockedError } from '../net/ssrf-fetch.js';
import { resolveStaticHudLimitsForLocation } from '../stages/hud-resolver.js';

function makeCriteria(jurisdictions: AdapterCriteria['jurisdictions']): AdapterCriteria {
  return {
    jurisdictions,
    maxMonthlyRent: 2200,
    minBedrooms: 1,
    pets: { required: false },
    accessibility: {
      stepFreeEntranceRequired: true,
      elevatorOrGroundFloorRequired: true,
      adaBathroomRequired: false,
    },
    amenities: {
      laundry: 'in_building',
      parkingRequired: false,
      centralAcPreferred: true,
      nearTransitPreferred: true,
    },
    eligibility: {
      householdSize: 1,
      ageTier: '65_plus',
      vouchers: ['section_8'],
      includeWaitlistsAndLotteries: true,
    },
  };
}

function makeCtx(overrides: Partial<AdapterExecutionContext> = {}): AdapterExecutionContext {
  return {
    huntId: '01950000-0000-7000-8000-000000000001',
    sourceId: '01950000-0000-7000-8000-000000000002',
    criteria: makeCriteria([{ state: 'NY', countyOrBorough: 'Queens' }]),
    config: {},
    signal: new AbortController().signal,
    ...overrides,
  };
}

function jsonResponse(url: string, body: unknown): SafeFetchedText {
  return {
    finalUrl: url,
    status: 200,
    headers: { 'content-type': 'application/json' },
    bodyText: JSON.stringify(body),
    contentType: 'application/json',
    byteLength: 100,
  };
}

const sampleQueensSearchItem: NycHcSearchItem = {
  lotteryId: 7732,
  lotteryName: 'The Waterlyn',
  lotteryDescription: 'Initial lottery for 33 units in Astoria, Queens.',
  endIn: 14,
  rents: '967,1500,2100',
  lotteryEndDate: '2027-02-15T00:00:00',
  propertyTypeId: 2,
  borough: 'Queens\r\n',
  neighborhood: 'Northwest Queens',
  trains: 'N,W,F',
  markers: [
    {
      address: '30-17 12th St',
      city: 'Queens',
      state: 'NY',
      zip: '11102',
    },
  ],
};

const sampleQueensDetail: NycHcLotteryDetail = {
  lotteryId: 7732,
  lotteryName: 'The Waterlyn',
  lotteryDescription: 'Initial lottery for 33 units in Astoria, Queens.',
  endDate: '2027-02-15T00:00:00',
  propertyTypeId: 2,
  isMitchelLamaLottery: false,
  lotteryBuildings: [
    {
      buildingId: 9001,
      address: '30-17 12th St',
      city: 'Queens',
      state: 'NY',
      zip: '11102',
      nearbyPlaces: [
        { placeType: 'SubwayStation', trainName: 'N,W' },
        { placeType: 'SubwayStation', trainName: 'W, F' },
        { placeType: 'School', trainName: 'IGNORED' },
      ],
    },
  ],
  amenities: [
    { name: 'Elevator' },
    { name: 'Shared laundry room' },
    { name: 'Accessible entrance' },
    { name: 'Elevator' },
  ],
  units: [
    {
      unitLayoutTypeId: 2,
      unitLayoutTypeName: '1 Bedroom',
      actualRent: 967,
      unitRegulatoryMechanismAmi: 40,
      minimumHouseholdSize: 1,
      maximumHouseholdSize: 3,
      unitIncome: [
        { houseHoldSize: 3, minimumIncome: 41795, maximumIncome: 61080 },
        { houseHoldSize: 1, minimumIncome: 41795, maximumIncome: 47520 },
        { houseHoldSize: 2, minimumIncome: 41795, maximumIncome: 54280 },
      ],
    },
    {
      unitLayoutTypeId: 2,
      unitLayoutTypeName: '1 Bedroom',
      actualRent: 967,
      unitRegulatoryMechanismAmi: 40,
      minimumHouseholdSize: 1,
      maximumHouseholdSize: 3,
      unitIncome: [
        { houseHoldSize: 1, minimumIncome: 41795, maximumIncome: 47520 },
        { houseHoldSize: 2, minimumIncome: 41795, maximumIncome: 54280 },
        { houseHoldSize: 3, minimumIncome: 41795, maximumIncome: 61080 },
      ],
    },
    {
      unitLayoutTypeId: 1,
      unitLayoutTypeName: 'Studio',
      actualRent: 840,
      unitRegulatoryMechanismAmi: 40,
      minimumHouseholdSize: 1,
      maximumHouseholdSize: 2,
      unitIncome: [],
    },
  ],
  lotterySetAsidePreferences: [
    {
      name: 'Vision/Hearing',
      requirementAllocation: 2,
      priority: 3,
      minAgePreference: null,
      isSetAside: true,
    },
    {
      name: 'Mobility',
      requirementAllocation: 5,
      priority: 2,
      minAgePreference: null,
      isSetAside: true,
    },
    {
      name: 'Preference-Age (62+)',
      requirementAllocation: 100,
      priority: 1,
      minAgePreference: 62,
      isSetAside: false,
    },
  ],
  lotteryTasks: [
    {
      taskInventoryId: 7,
      paperApplicationDelivery: [
        {
          address: 'The Waterlyn C/O AFNY 365 Flushing Avenue Suite 505',
          city: 'Brooklyn',
          state: 'NY',
          zip: '11205',
        },
      ],
    },
    {
      taskInventoryId: 10,
      advertisementContent: {
        developmentWebsite: `${DEFAULT_NYC_HC_PORTAL_BASE_URL}/`,
        projectSpecificDetails: '<p>Tenant pays electricity including electric stove.</p>',
        affordableHousingProgram: '421-a Tax Incentive Program',
        depositsAndOrApplicationFees: false,
        adContentAgency: ['Department of Housing Preservation and Development'],
      },
    },
  ],
};

/**
 * Unit tests for `NycHousingConnectAdapter`.
 * Covers `specs/04-ingestion-adapters.md §2` & `§5`.
 */
describe('NYC Housing Connect borough normalization & derivation (specs/04 §2)', () => {
  it('normalizes borough names, county aliases, CRLF noise, and NYC neighborhoods', () => {
    expect(normalizeNycBorough('Brooklyn\r\n')).toBe('Brooklyn');
    expect(normalizeNycBorough('Kings County')).toBe('Brooklyn');
    expect(normalizeNycBorough('New York')).toBe('Manhattan');
    expect(normalizeNycBorough('The Bronx')).toBe('Bronx');
    expect(normalizeNycBorough('Richmond')).toBe('Staten Island');
    expect(normalizeNycBorough('Astoria')).toBe('Queens');
    expect(normalizeNycBorough('Nassau')).toBeUndefined();
  });

  it('derives server-side borough IDs from hunt jurisdictions', () => {
    expect(
      resolveNycBoroughIdsFromCriteria(makeCriteria([{ state: 'NY', countyOrBorough: 'Queens' }])),
    ).toEqual([4]);
    expect(
      resolveNycBoroughIdsFromCriteria(
        makeCriteria([
          { state: 'NY', countyOrBorough: 'Brooklyn' },
          { state: 'NY', countyOrBorough: 'Queens' },
        ]),
      ),
    ).toEqual([3, 4]);
    expect(
      resolveNycBoroughIdsFromCriteria(makeCriteria([{ state: 'NY', countyOrBorough: 'NYC' }])),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(
      resolveNycBoroughIdsFromCriteria(
        makeCriteria([{ state: 'NY', municipalities: ['Astoria'] }]),
      ),
    ).toEqual([4]);
    expect(resolveNycBoroughIdsFromCriteria(makeCriteria([{ state: 'NY' }]))).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(
      resolveNycBoroughIdsFromCriteria(makeCriteria([{ state: 'NY', countyOrBorough: 'Nassau' }])),
    ).toEqual([]);
    expect(
      resolveNycBoroughIdsFromCriteria(makeCriteria([{ state: 'MA', countyOrBorough: 'Suffolk' }])),
    ).toEqual([]);
  });

  it('builds a privacy-safe SearchLotteries payload preserving exact upstream keys', () => {
    const body = JSON.parse(buildNycHcSearchRequestBody([4, 3])) as Record<string, unknown>;
    expect(body).toEqual({
      UnitTypes: [],
      NearbyPlaces: [],
      NearbySubways: [],
      Amenities: [],
      Applied: null,
      HPDUserId: null,
      Boroughs: [3, 4],
      Neighborhoods: [],
      HouseholdSize: null,
      Income: '',
      HouseholdType: 2,
      OwnerTypes: [],
      PreferanceTypes: [],
      LotteryTypes: [],
      Min: null,
      Max: null,
      RentalSubsidy: null,
    });

    const allBody = JSON.parse(buildNycHcSearchRequestBody([1, 2, 3, 4, 5])) as Record<
      string,
      unknown
    >;
    expect(allBody.Boroughs).toEqual([]);
  });
});

describe('buildNycHousingConnectCandidate (specs/04 §2, §5)', () => {
  it('groups duplicate units, sorts deterministically, excludes volatile endIn, and keeps building location separate from C/O agent', () => {
    const candidate = buildNycHousingConnectCandidate(sampleQueensDetail, sampleQueensSearchItem, {
      fetchedAt: '2026-12-30T12:00:00.000Z',
    });

    expect(candidate.externalId).toBe('nyc_hc:7732');
    expect(candidate.sourceType).toBe('nyc_housing_connect');
    expect(candidate.url).toBe(`${DEFAULT_NYC_HC_PORTAL_BASE_URL}/details/7732`);
    expect(candidate.address).toBe('30-17 12th St');
    expect(candidate.municipality).toBe('Queens');
    expect(candidate.state).toBe('NY');
    expect(candidate.postalCode).toBe('11102');
    expect(candidate.listedRentHint).toBe(840);

    // Excludes volatile `endIn` and `fetchedAt`
    expect(candidate.rawText).not.toContain('2026-12-30T12:00:00.000Z');
    expect(candidate.rawText).not.toContain('endIn');
    expect(candidate.rawText).not.toContain('14 days');

    // Grouped unit rows & deterministic ordering
    expect(candidate.rawText).toContain(
      '- Studio (1 unit) | 40% AMI | Monthly Rent: $840 | Household Size: 1-2',
    );
    expect(candidate.rawText).toContain(
      '- 1 Bedroom (2 units) | 40% AMI | Monthly Rent: $967 | 1 person household: $41,795 - $47,520',
    );
    // All lines under Available Units stay well under 160 chars for verbatim quote verification.
    const unitLines = candidate.rawText.split('\n').filter((line) => line.startsWith('- '));
    for (const line of unitLines) {
      expect(line.length).toBeLessThanOrEqual(160);
    }

    // Preferences sorted by priority with age threshold rendered explicitly
    expect(candidate.rawText).toContain('- Preference-Age (62+) (100% preference, minimum age 62)');
    expect(candidate.rawText).toContain('- Mobility (5% set-aside)');
    expect(candidate.rawText).toContain('- Vision/Hearing (2% set-aside)');

    // Subway lines & HTML stripped & default portal devWebsite suppressed
    expect(candidate.rawText).toContain('Nearby Subway Lines: F, N, W');
    expect(candidate.rawText).toContain('Tenant pays electricity including electric stove.');
    expect(candidate.rawText).not.toContain('<p>');
    expect(candidate.rawText).not.toContain('Development Website:');

    // C/O mail address clearly labeled and does NOT override Queens building location
    expect(candidate.rawText).toContain(
      'Mail-in paper application address (C/O marketing agent): The Waterlyn C/O AFNY 365 Flushing Avenue Suite 505, Brooklyn, NY 11205',
    );

    // Compatible with canonical address hashing and HUD lookup
    expect(computeCanonicalAddressHash(candidate)).not.toBeNull();
    const hud = resolveStaticHudLimitsForLocation({
      state: candidate.state,
      municipality: candidate.municipality,
      householdSize: 1,
    });
    expect(hud.mtspLihtc?.areaName).toContain('New York, NY');
  });

  it('produces identical content_hash across endIn changes and reordered nested arrays', () => {
    const first = buildNycHousingConnectCandidate(sampleQueensDetail, sampleQueensSearchItem, {
      fetchedAt: '2026-12-30T08:00:00.000Z',
    });

    const reorderedDetail: NycHcLotteryDetail = {
      ...sampleQueensDetail,
      amenities: [...(sampleQueensDetail.amenities ?? [])].reverse(),
      lotterySetAsidePreferences: [
        ...(sampleQueensDetail.lotterySetAsidePreferences ?? []),
      ].reverse(),
      units: [...(sampleQueensDetail.units ?? [])].reverse(),
    };
    const nextDaySearch: NycHcSearchItem = {
      ...sampleQueensSearchItem,
      endIn: 13,
    };

    const second = buildNycHousingConnectCandidate(reorderedDetail, nextDaySearch, {
      fetchedAt: '2026-12-31T08:00:00.000Z',
    });

    expect(computeContentHash(first)).toBe(computeContentHash(second));
  });

  it('treats SARA/PBV actualRent: 0 as income-based and omits listedRentHint', () => {
    const seniorDetail: NycHcLotteryDetail = {
      lotteryId: 7678,
      lotteryName: 'The Louella Senior Apartments',
      lotteryDescription: 'SARA 62+ senior building; tenants pay 30% of adjusted gross income.',
      endDate: '2027-01-14T00:00:00',
      propertyTypeId: 2,
      lotteryBuildings: [
        {
          address: '2064 Grand Concourse',
          city: 'Bronx',
          state: 'NY',
          zip: '10457',
        },
      ],
      units: Array.from({ length: 25 }, () => ({
        unitLayoutTypeId: 1,
        unitLayoutTypeName: 'Studio',
        actualRent: 0,
        unitRegulatoryMechanismAmi: 50,
        minimumHouseholdSize: 1,
        maximumHouseholdSize: 2,
        unitIncome: [{ houseHoldSize: 1, minimumIncome: 0, maximumIncome: 59400 }],
      })),
      lotteryTasks: [
        {
          paperApplicationDelivery: [
            {
              address: 'THE LOUELLA c/o K&G UPRIGHT',
              poBoxNumber: '667',
              city: 'Yonkers',
              state: 'NY',
              zip: '10704',
            },
          ],
        },
      ],
    };

    const candidate = buildNycHousingConnectCandidate(seniorDetail);
    expect(candidate.listedRentHint).toBeUndefined();
    expect(candidate.municipality).toBe('Bronx');
    expect(candidate.postalCode).toBe('10457');
    expect(candidate.rawText).toContain(
      '- Studio (25 units) | 50% AMI | Monthly Rent: Income-based (see program details) | 1 person household: $0 - $59,400',
    );
    expect(candidate.rawText).not.toContain('Monthly Rent: $0');
    expect(candidate.rawText).toContain('PO Box 667, Yonkers, NY 10704');
  });
});

describe('NycHousingConnectAdapter (specs/04 §2)', () => {
  it('is registered in createDefaultAdapterRegistry', () => {
    expect(createDefaultAdapterRegistry().has('nyc_housing_connect')).toBe(true);
  });

  it('makes zero HTTP calls for non-NYC hunts', async () => {
    const fetchText =
      vi.fn<(url: string, options?: SafeTextFetchOptions) => Promise<SafeFetchedText>>();
    const adapter = new NycHousingConnectAdapter({
      fetchText,
      sleep: async () => undefined,
    });

    const results = await adapter.fetchCandidates(
      makeCtx({ criteria: makeCriteria([{ state: 'NY', countyOrBorough: 'Nassau' }]) }),
    );
    expect(results).toEqual([]);
    expect(fetchText).not.toHaveBeenCalled();
  });

  it('filters by borough, skips Owner/Sales rows, deduplicates lotteryId, and survives partial detail errors', async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchText = vi.fn(async (url: string, options?: SafeTextFetchOptions) => {
      if (url === `${DEFAULT_NYC_HC_API_BASE_URL}/Lottery/SearchLotteries`) {
        expect(options?.method).toBe('POST');
        const payload = JSON.parse(options?.body ?? '{}') as Record<string, unknown>;
        expect(payload.Boroughs).toEqual([4]);
        expect(payload.Income).toBe('');
        expect(payload.HouseholdSize).toBeNull();
        expect(payload.RentalSubsidy).toBeNull();
        expect(payload.PreferanceTypes).toEqual([]);
        return jsonResponse(url, {
          rentals: [
            sampleQueensSearchItem,
            sampleQueensSearchItem,
            { lotteryId: 9999, lotteryName: 'Sale Condo', propertyTypeId: 1 },
            { lotteryId: 7788, lotteryName: 'Broken Lottery', propertyTypeId: 2 },
          ],
          sales: [{ lotteryId: 8888, lotteryName: 'Ignored Sale' }],
        });
      }
      if (url.endsWith('lotteryId=7732')) {
        return jsonResponse(url, sampleQueensDetail);
      }
      if (url.endsWith('lotteryId=7788')) {
        throw new Error('Upstream 500');
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const adapter = new NycHousingConnectAdapter({
      fetchText,
      sleep,
      defaultRequestDelayMs: 250,
    });

    const candidates = await adapter.fetchCandidates(makeCtx());
    expect(candidates.map((c) => c.externalId)).toEqual(['nyc_hc:7732']);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(fetchText).toHaveBeenCalledTimes(3);
  });

  it('supports config.boroughs override and rejects SSRF URLs in baseUrl/portalBaseUrl', async () => {
    const fetchText = vi.fn(async (url: string, options?: SafeTextFetchOptions) => {
      const payload = JSON.parse(options?.body ?? '{}') as Record<string, unknown>;
      expect(payload.Boroughs).toEqual([1, 3]);
      return jsonResponse(url, { rentals: [] });
    });

    const adapter = new NycHousingConnectAdapter({
      fetchText,
      sleep: async () => undefined,
    });

    await adapter.fetchCandidates(
      makeCtx({
        criteria: makeCriteria([{ state: 'NY', countyOrBorough: 'Nassau' }]),
        config: { boroughs: ['Brooklyn', 1] },
      }),
    );
    expect(fetchText).toHaveBeenCalledTimes(1);

    await expect(
      adapter.fetchCandidates(
        makeCtx({ config: { baseUrl: 'http://169.254.169.254/latest/meta-data/' } }),
      ),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      adapter.fetchCandidates(makeCtx({ config: { portalBaseUrl: 'https://127.0.0.1/portal' } })),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('throws when all detail fetches fail', async () => {
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith('/SearchLotteries')) {
        return jsonResponse(url, { rentals: [sampleQueensSearchItem] });
      }
      throw new Error('Detail unavailable');
    });

    const adapter = new NycHousingConnectAdapter({
      fetchText,
      sleep: async () => undefined,
    });

    await expect(adapter.fetchCandidates(makeCtx())).rejects.toThrow('Detail unavailable');
  });

  it('stops cleanly when AbortSignal is already aborted during detail loop', async () => {
    const controller = new AbortController();
    const fetchText = vi.fn(async (url: string) => {
      controller.abort();
      return jsonResponse(url, { rentals: [sampleQueensSearchItem] });
    });

    const adapter = new NycHousingConnectAdapter({
      fetchText,
      sleep: async () => undefined,
    });

    const candidates = await adapter.fetchCandidates(makeCtx({ signal: controller.signal }));
    expect(candidates).toEqual([]);
    expect(fetchText).toHaveBeenCalledTimes(1);
  });
});
