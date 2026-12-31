import { type StructuredCriteria, sanitizeCriteriaForLlm } from '@housing-scout/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHnMaSearchVariables,
  buildHousingNavigatorMaCandidate,
  DEFAULT_HN_MA_API_URL,
  type HnMaBuilding,
  HousingNavigatorMaAdapter,
  hasMaJurisdiction,
  isClosedOnlyHnMaBuilding,
  parseHnMaConfig,
  resolveMaSearchBoundsFromCriteria,
} from '../adapters/housing-navigator-ma-adapter.js';
import type { SafeFetchedText, SafeTextFetchOptions } from '../net/ssrf-fetch.js';
import { SsrfBlockedError } from '../net/ssrf-fetch.js';

function makeCriteria(overrides: Partial<StructuredCriteria> = {}): StructuredCriteria {
  return {
    jurisdictions: [{ state: 'MA', countyOrBorough: 'Greater Boston' }],
    maxMonthlyRent: 2400,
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
      householdSize: 2,
      ageTier: '65_plus',
      annualGrossIncomeUsd: 52_000,
      vouchers: ['section_8'],
      includeWaitlistsAndLotteries: true,
    },
    ...overrides,
  };
}

function jsonResponse(url: string, body: unknown): SafeFetchedText {
  const bodyText = JSON.stringify(body);
  return {
    finalUrl: url,
    status: 200,
    headers: { 'content-type': 'application/json' },
    bodyText,
    contentType: 'application/json',
    byteLength: Buffer.byteLength(bodyText, 'utf8'),
  };
}

function makeFcfsBuilding(overrides: Partial<HnMaBuilding> = {}): HnMaBuilding {
  return {
    id: '55056',
    slug: 'HN-MA-010142',
    name: 'Mystic Place',
    housingType: 'family',
    showRbi: false,
    isChamp: false,
    hasAccessibleUnits: false,
    description: '<p>Newly renovated apartments in Medford.</p>',
    amenities: ['Air Conditioning', 'Laundry Facilities', 'Parking'],
    includedUtilities: ['Water/Sewer', 'Heat & Hot Water'],
    utilitiesIncluded: true,
    petPolicy: 'Cats and dogs allowed.',
    petFriendly: true,
    contactName: 'Winn Residential',
    contactPhone: '1(781) 633-6823',
    contactEmail: 'leasing@example.org',
    url: 'www.mysticplace-example.com',
    address: {
      street1: '3610 Mystic Valley Pkwy.',
      city: 'Medford',
      state: 'MA',
      zipCode: '02155',
    },
    availability: [
      {
        status: 'fcfs',
        bedrooms: ['ONE', 'TWO'],
        minRent: 2150,
        maxRent: 2571,
        rbi: false,
        allRbi: false,
      },
    ],
    unitGroups: [
      {
        id: 'ug-1',
        deleted: false,
        unitType: 'ONE',
        unitCount: 70,
        fcfsUnitCount: 4,
        bathroomCount: 1,
        mobilityAccessible: true,
        rentType: 'belowMarketRate',
        ami: 80,
        minIncome: 72_000,
        rentalCost: 2150,
        isAffordable: true,
        maxIncomes: [
          { householdSize: 2, maxIncome: 109_700 },
          { householdSize: 1, maxIncome: 96_000 },
        ],
      },
      {
        id: 'ug-market',
        deleted: false,
        unitType: 'TWO',
        unitCount: 100,
        rentType: 'marketRate',
        rentalCost: 4200,
        isAffordable: false,
      },
      {
        id: 'ug-deleted',
        deleted: true,
        unitType: 'STUDIO',
        unitCount: 5,
        rentType: 'belowMarketRate',
        rentalCost: 900,
        isAffordable: true,
      },
    ],
    housingVacancy: {
      id: 'vac-1',
      details: '<p>Immediate move-ins available.</p>',
      isActive: true,
      isExpired: false,
      isCurrent: true,
    },
    housingSetAsides: [{ type: 'supportive_services', unitCount: 5 }],
    ...overrides,
  };
}

describe('HousingNavigatorMaAdapter (specs/04)', () => {
  describe('jurisdiction & bounding-box resolution', () => {
    it('detects MA jurisdictions and returns null bounds for non-MA hunts', () => {
      const nyOnly = makeCriteria({ jurisdictions: [{ state: 'NY', countyOrBorough: 'Suffolk' }] });
      expect(hasMaJurisdiction(nyOnly)).toBe(false);
      expect(resolveMaSearchBoundsFromCriteria(nyOnly)).toBeNull();

      const ma = makeCriteria({ jurisdictions: [{ state: 'MA', municipalities: ['Cambridge'] }] });
      expect(hasMaJurisdiction(ma)).toBe(true);
      expect(resolveMaSearchBoundsFromCriteria(ma)).toEqual({
        south: 42.35,
        north: 42.41,
        west: -71.16,
        east: -71.06,
      });
    });

    it('unions bounding boxes for multiple known MA jurisdictions and falls back to statewide for unknown or state-only entries', () => {
      const multi = resolveMaSearchBoundsFromCriteria(
        makeCriteria({
          jurisdictions: [
            { state: 'MA', municipalities: ['Boston'] },
            { state: 'MA', municipalities: ['Lowell'] },
          ],
        }),
      );
      expect(multi).toEqual({
        south: 42.22,
        north: 42.71,
        west: -71.45,
        east: -70.92,
      });

      const unknownTown = resolveMaSearchBoundsFromCriteria(
        makeCriteria({ jurisdictions: [{ state: 'MA', municipalities: ['Pittsfield'] }] }),
      );
      expect(unknownTown).toEqual({ south: 41.23, north: 42.89, west: -73.51, east: -69.92 });

      const statewide = resolveMaSearchBoundsFromCriteria(
        makeCriteria({ jurisdictions: [{ state: 'MA' }] }),
      );
      expect(statewide).toEqual({ south: 41.23, north: 42.89, west: -73.51, east: -69.92 });
    });

    it('maps municipality aliases like Somerville and Brookline to their county boxes', () => {
      const somerville = resolveMaSearchBoundsFromCriteria(
        makeCriteria({ jurisdictions: [{ state: 'MA', municipalities: ['Somerville'] }] }),
      );
      expect(somerville).toEqual({ south: 42.15, north: 42.74, west: -71.9, east: -71.02 });
    });
  });

  describe('config & SSRF validation', () => {
    it('blocks non-HTTPS and private/metadata URLs in baseUrl and portalBaseUrl', () => {
      expect(() =>
        parseHnMaConfig({ baseUrl: 'http://169.254.169.254/latest/meta-data/' }),
      ).toThrow(SsrfBlockedError);
      expect(() => parseHnMaConfig({ portalBaseUrl: 'https://127.0.0.1/internal' })).toThrow(
        SsrfBlockedError,
      );
    });

    it('validates boundsOverride and clamps numeric options', () => {
      expect(() =>
        parseHnMaConfig({ boundsOverride: { south: 43, north: 42, west: -72, east: -71 } }),
      ).toThrow(/Invalid boundsOverride/i);

      const cfg = parseHnMaConfig({
        maxListings: 999,
        requestDelayMs: -50,
        includeOpenWaitlists: true,
        includeClosed: true,
        statewide: true,
      });
      expect(cfg.maxListings).toBe(200);
      expect(cfg.requestDelayMs).toBe(0);
      expect(cfg.includeOpenWaitlists).toBe(true);
      expect(cfg.includeClosed).toBe(true);
      expect(cfg.statewide).toBe(true);
    });
  });

  describe('search variables & privacy', () => {
    it('builds availability flags without transmitting income, household size, age, or vouchers', () => {
      const sanitized = sanitizeCriteriaForLlm(makeCriteria());
      const bounds = { south: 42.18, north: 42.55, west: -71.4, east: -70.85 };

      const withLotteries = buildHnMaSearchVariables(
        sanitized,
        bounds,
        { includeOpenWaitlists: false },
        1,
      );
      expect(withLotteries.input).toMatchObject({
        hasFcfs: true,
        hasLottery: true,
        hasShortWaitlist: true,
      });
      expect(withLotteries.input).not.toHaveProperty('hasOpenWaitlist');

      const withOpenWaitlists = buildHnMaSearchVariables(
        sanitized,
        bounds,
        { includeOpenWaitlists: true },
        2,
      );
      expect(withOpenWaitlists.input).toHaveProperty('hasOpenWaitlist', true);
      expect(withOpenWaitlists.page).toBe(2);

      const fcfsOnly = buildHnMaSearchVariables(
        {
          eligibility: {
            ...sanitized.eligibility,
            includeWaitlistsAndLotteries: false,
          },
        },
        bounds,
        { includeOpenWaitlists: true },
        1,
      );
      expect(fcfsOnly.input).toHaveProperty('hasFcfs', true);
      expect(fcfsOnly.input).not.toHaveProperty('hasLottery');
      expect(fcfsOnly.input).not.toHaveProperty('hasShortWaitlist');
      expect(fcfsOnly.input).not.toHaveProperty('hasOpenWaitlist');

      const serialized = JSON.stringify(withOpenWaitlists);
      expect(serialized).not.toContain('52000');
      expect(serialized).not.toContain('annualGrossIncomeUsd');
      expect(serialized).not.toContain('householdSize');
      expect(serialized).not.toContain('section_8');
      expect(serialized).not.toContain('65_plus');
    });
  });

  describe('candidate normalization', () => {
    it('formats FCFS units, filters marketRate and deleted groups, and strips HTML', () => {
      const candidate = buildHousingNavigatorMaCandidate(makeFcfsBuilding(), {
        fetchedAt: '2026-12-31T15:00:00.000Z',
      });

      expect(candidate.externalId).toBe('hn_ma:HN-MA-010142');
      expect(candidate.sourceType).toBe('housing_navigator_ma');
      expect(candidate.url).toBe(
        'https://search.housingnavigatorma.org/navigator/listing/HN-MA-010142',
      );
      expect(candidate.municipality).toBe('Medford');
      expect(candidate.state).toBe('MA');
      expect(candidate.postalCode).toBe('02155');
      expect(candidate.listedRentHint).toBe(2150);
      expect(candidate.rawText).toContain('First Come, First Served (Immediate Availability)');
      expect(candidate.rawText).toContain(
        '1BR | 1 bath | (4 available now, 70 total) | Rent: $2,150/month | 80% AMI',
      );
      expect(candidate.rawText).toContain('1-person: $96,000, 2-person: $109,700');
      expect(candidate.rawText).toContain('Accessibility: mobility accessible');
      expect(candidate.rawText).toContain('Newly renovated apartments in Medford.');
      expect(candidate.rawText).toContain('Property Website: https://www.mysticplace-example.com');
      expect(candidate.rawText).not.toContain('<p>');
      expect(candidate.rawText).not.toContain('$4,200');
      expect(candidate.rawText).not.toContain('$900');
    });

    it('formats lottery deadlines, RBI units, explicit no utilities, and guards against anomalous rent hints', () => {
      const lotteryBuilding = makeFcfsBuilding({
        id: '55679',
        slug: 'HN-MA-018802',
        name: 'The Hancock at 247',
        showRbi: true,
        utilitiesIncluded: false,
        includedUtilities: [],
        ageRestrictionType: 'age62plus',
        ageRestrictionOrDisabled: true,
        availability: [
          {
            status: 'lottery',
            minRent: 113_040,
            maxRent: 113_040,
            rbi: true,
          },
        ],
        unitGroups: [
          {
            id: 'rbi-1',
            deleted: false,
            unitType: 'ONE',
            unitCount: 2,
            rentType: 'pctOfIncome',
            ami: 50,
            rentalCost: 113_040,
            isAffordable: true,
          },
        ],
        housingLottery: {
          id: 'lot-1',
          startDate: '2026-12-30',
          endDate: '2027-02-26',
          details: '<p>Move-ins expected April 2027.</p>',
          waitlistStatus: 'open',
        },
        housingVacancy: null,
      });

      const candidate = buildHousingNavigatorMaCandidate(lotteryBuilding);
      expect(candidate.listedRentHint).toBeUndefined();
      expect(candidate.rawText).toContain('Application Deadline: 2027-02-26');
      expect(candidate.rawText).toContain('Age Restriction: Age 62+ or people with disabilities');
      expect(candidate.rawText).toContain('Rent: Income-based (30% of income)');
      expect(candidate.rawText).toContain('Utilities Included: None');
      expect(candidate.rawText).not.toContain('113,040');
    });

    it('identifies waitlistClosed-only buildings accurately', () => {
      expect(
        isClosedOnlyHnMaBuilding({
          availability: [{ status: 'waitlistClosed' }],
          housingLottery: null,
          housingVacancy: null,
        }),
      ).toBe(true);
      expect(
        isClosedOnlyHnMaBuilding({
          availability: [{ status: 'waitlistClosed' }],
          housingLottery: { waitlistStatus: 'open' },
        }),
      ).toBe(false);
    });
  });

  describe('adapter fetchCandidates', () => {
    it('makes zero HTTP calls for non-MA hunts', async () => {
      const fetchText = vi.fn();
      const adapter = new HousingNavigatorMaAdapter({ fetchText });
      const result = await adapter.fetchCandidates({
        huntId: 'hunt-ny',
        sourceId: 'src-1',
        criteria: sanitizeCriteriaForLlm(
          makeCriteria({ jurisdictions: [{ state: 'NY', countyOrBorough: 'Queens' }] }),
        ),
        config: {},
        signal: new AbortController().signal,
      });
      expect(result).toEqual([]);
      expect(fetchText).not.toHaveBeenCalled();
    });

    it('paginates with deterministic seed, deduplicates, skips closed-only, sleeps politely, and honors maxListings', async () => {
      const capturedBodies: string[] = [];
      const fetchText = vi.fn(async (url: string, opts?: SafeTextFetchOptions) => {
        capturedBodies.push(opts?.body ?? '');
        const parsed = JSON.parse(opts?.body ?? '{}') as { variables: { page: number } };
        if (parsed.variables.page === 1) {
          return jsonResponse(url, {
            data: {
              buildingSearch: {
                pageSize: 2,
                currentPage: 1,
                totalPages: 2,
                totalCount: 3,
                results: [
                  makeFcfsBuilding({ id: '1', slug: 'HN-MA-000001', name: 'Open One' }),
                  makeFcfsBuilding({
                    id: '2',
                    slug: 'HN-MA-000002',
                    name: 'Closed One',
                    availability: [{ status: 'waitlistClosed' }],
                    housingVacancy: null,
                  }),
                ],
              },
            },
          });
        }
        return jsonResponse(url, {
          data: {
            buildingSearch: {
              pageSize: 2,
              currentPage: 2,
              totalPages: 2,
              totalCount: 3,
              results: [
                makeFcfsBuilding({ id: '1', slug: 'HN-MA-000001', name: 'Open One Duplicate' }),
                makeFcfsBuilding({ id: '3', slug: 'HN-MA-000003', name: 'Open Two' }),
                makeFcfsBuilding({ id: '4', slug: 'HN-MA-000004', name: 'Open Three (capped)' }),
              ],
            },
          },
        });
      });
      const sleep = vi.fn(async () => {});

      const adapter = new HousingNavigatorMaAdapter({
        fetchText,
        sleep,
        defaultRequestDelayMs: 250,
      });

      const candidates = await adapter.fetchCandidates({
        huntId: 'hunt-ma',
        sourceId: 'src-ma',
        criteria: sanitizeCriteriaForLlm(makeCriteria()),
        config: { maxListings: 2 },
        signal: new AbortController().signal,
      });

      expect(fetchText).toHaveBeenCalledTimes(2);
      expect(fetchText.mock.calls[0]?.[0]).toBe(DEFAULT_HN_MA_API_URL);
      expect(sleep).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveBeenCalledWith(250, expect.any(AbortSignal));
      expect(candidates.map((c) => c.externalId)).toEqual([
        'hn_ma:HN-MA-000001',
        'hn_ma:HN-MA-000003',
      ]);

      for (const body of capturedBodies) {
        expect(body).toContain('"seed":1');
        expect(body).not.toContain('annualGrossIncomeUsd');
        expect(body).not.toContain('52000');
      }
    });

    it('throws on GraphQL errors and stops cleanly when AbortSignal is aborted', async () => {
      const errorAdapter = new HousingNavigatorMaAdapter({
        fetchText: vi.fn(async (url: string) =>
          jsonResponse(url, { errors: [{ message: 'Invalid field selection' }] }),
        ),
      });
      await expect(
        errorAdapter.fetchCandidates({
          huntId: 'hunt-ma',
          sourceId: 'src-ma',
          criteria: sanitizeCriteriaForLlm(makeCriteria()),
          config: {},
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow('Invalid field selection');

      const controller = new AbortController();
      controller.abort();
      const abortFetch = vi.fn();
      const abortAdapter = new HousingNavigatorMaAdapter({ fetchText: abortFetch });
      const res = await abortAdapter.fetchCandidates({
        huntId: 'hunt-ma',
        sourceId: 'src-ma',
        criteria: sanitizeCriteriaForLlm(makeCriteria()),
        config: {},
        signal: controller.signal,
      });
      expect(res).toEqual([]);
      expect(abortFetch).not.toHaveBeenCalled();
    });
  });
});
