import {
  fetchSafeText,
  type SafeFetchedText,
  type SafeTextFetchOptions,
  validateManualFetchUrl,
} from '../net/ssrf-fetch.js';
import { resolveCountyAlias } from '../stages/hud-resolver.js';
import { htmlToListingText, truncateUtf8Bytes } from '../text/html-to-text.js';
import type {
  AdapterCriteria,
  AdapterExecutionContext,
  IngestionAdapter,
  RawCandidate,
} from './types.js';

export const DEFAULT_HN_MA_API_URL = 'https://search.housingnavigatorma.org/graphql';
export const DEFAULT_HN_MA_PORTAL_BASE_URL = 'https://search.housingnavigatorma.org';
export const DEFAULT_HN_MA_REQUEST_DELAY_MS = 350;
export const DEFAULT_HN_MA_MAX_LISTINGS = 50;

const DEFAULT_SEED = 1;
const MIN_RENT_HINT_USD = 100;
const MAX_RENT_HINT_USD = 20_000;
const MAX_PAGES_SAFETY = 20;

export interface HnMaBounds {
  south: number;
  north: number;
  west: number;
  east: number;
}

const MA_STATEWIDE_BOUNDS: HnMaBounds = {
  south: 41.23,
  north: 42.89,
  west: -73.51,
  east: -69.92,
};

const MA_AREA_BOUNDS: Readonly<Record<string, HnMaBounds>> = {
  'greater boston': { south: 42.18, north: 42.55, west: -71.4, east: -70.85 },
  boston: { south: 42.22, north: 42.4, west: -71.19, east: -70.92 },
  suffolk: { south: 42.22, north: 42.46, west: -71.19, east: -70.92 },
  cambridge: { south: 42.35, north: 42.41, west: -71.16, east: -71.06 },
  quincy: { south: 42.21, north: 42.31, west: -71.06, east: -70.95 },
  middlesex: { south: 42.15, north: 42.74, west: -71.9, east: -71.02 },
  norfolk: { south: 41.98, north: 42.35, west: -71.5, east: -70.85 },
  essex: { south: 42.41, north: 42.89, west: -71.26, east: -70.59 },
  plymouth: { south: 41.62, north: 42.32, west: -71.07, east: -70.52 },
  lowell: { south: 42.55, north: 42.71, west: -71.45, east: -71.2 },
  billerica: { south: 42.51, north: 42.6, west: -71.33, east: -71.2 },
  chelmsford: { south: 42.55, north: 42.64, west: -71.43, east: -71.3 },
  tewksbury: { south: 42.57, north: 42.65, west: -71.3, east: -71.18 },
  brockton: { south: 42.02, north: 42.13, west: -71.08, east: -70.97 },
  abington: { south: 42.09, north: 42.15, west: -70.99, east: -70.92 },
  bridgewater: { south: 41.93, north: 42.05, west: -71.03, east: -70.91 },
  middleborough: { south: 41.78, north: 41.96, west: -70.97, east: -70.79 },
  whitman: { south: 42.06, north: 42.12, west: -70.97, east: -70.91 },
  lawrence: { south: 42.67, north: 42.74, west: -71.2, east: -71.12 },
  andover: { south: 42.6, north: 42.71, west: -71.24, east: -71.09 },
  haverhill: { south: 42.73, north: 42.84, west: -71.17, east: -71.0 },
  methuen: { south: 42.7, north: 42.77, west: -71.26, east: -71.13 },
  'north andover': { south: 42.62, north: 42.75, west: -71.16, east: -71.03 },
  worcester: { south: 42.18, north: 42.35, west: -71.95, east: -71.7 },
};

const BUILDING_SEARCH_QUERY = `
  query Buildings($input: BuildingSearchInput!, $page: Int, $seed: Int) {
    buildingSearch(input: $input, page: $page, seed: $seed) {
      pageSize
      currentPage
      totalPages
      totalCount
      results {
        id
        slug
        name
        housingType
        showRbi
        isChamp
        hasAccessibleUnits
        description
        accessibilityDetails
        additionalDetails
        amenities
        amenitiesDetails
        includedUtilities
        utilitiesIncluded
        petPolicy
        petFriendly
        contactName
        contactPhone
        contactEmail
        url
        applicationUrl
        ageRestrictionType
        ageRestrictionDetail
        ageRestrictionOrDisabled
        ageRestrictionSize
        address {
          street1
          street2
          city
          state
          zipCode
        }
        availability {
          status
          bedrooms
          accessibleBedrooms
          minRent
          maxRent
          rbi
          allRbi
        }
        unitGroups {
          id
          deleted
          unitType
          unitCount
          fcfsUnitCount
          bathroomCount
          mobilityAccessible
          visionAccessible
          hearingAccessible
          rentType
          ami
          minIncome
          rentalCost
          isAffordable
          maxIncomes {
            householdSize
            maxIncome
          }
        }
        housingLottery {
          id
          startDate
          endDate
          details
          contactName
          contactEmail
          contactPhone
          url
          waitlistStatus
        }
        housingWaitlist {
          openDate
          closeDate
          status
          statusIsGlobal
          units {
            unitType
            status
            openDate
            closeDate
          }
        }
        housingVacancy {
          id
          details
          isActive
          isExpired
          isCurrent
        }
        housingSetAsides {
          type
          details
          unitCount
        }
      }
    }
  }
`;

export interface HnMaConfig {
  baseUrl: string;
  portalBaseUrl: string;
  maxListings: number;
  requestDelayMs: number;
  includeOpenWaitlists: boolean;
  includeClosed: boolean;
  statewide: boolean;
  boundsOverride?: HnMaBounds;
}

export interface HousingNavigatorMaAdapterOptions {
  fetchText?: (url: string, options?: SafeTextFetchOptions) => Promise<SafeFetchedText>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => Date;
  defaultRequestDelayMs?: number;
}

export interface HnMaAddress {
  street1?: string | null;
  street2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
}

export interface HnMaAvailability {
  status?: string | null;
  bedrooms?: Array<string | null> | null;
  accessibleBedrooms?: Array<string | null> | null;
  minRent?: number | null;
  maxRent?: number | null;
  rbi?: boolean | null;
  allRbi?: boolean | null;
}

export interface HnMaMaxIncome {
  householdSize?: number | null;
  maxIncome?: number | null;
}

export interface HnMaUnitGroup {
  id?: string | null;
  deleted?: boolean | null;
  unitType?: string | null;
  unitCount?: number | null;
  fcfsUnitCount?: number | null;
  bathroomCount?: number | null;
  mobilityAccessible?: boolean | null;
  visionAccessible?: boolean | null;
  hearingAccessible?: boolean | null;
  rentType?: string | null;
  ami?: number | null;
  minIncome?: number | null;
  rentalCost?: number | null;
  isAffordable?: boolean | null;
  maxIncomes?: HnMaMaxIncome[] | null;
}

export interface HnMaLottery {
  id?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  details?: string | null;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  url?: string | null;
  waitlistStatus?: string | null;
}

export interface HnMaWaitlistUnit {
  unitType?: string | null;
  status?: string | null;
  openDate?: string | null;
  closeDate?: string | null;
}

export interface HnMaWaitlist {
  openDate?: string | null;
  closeDate?: string | null;
  status?: string | null;
  statusIsGlobal?: boolean | null;
  units?: HnMaWaitlistUnit[] | null;
}

export interface HnMaVacancy {
  id?: string | null;
  details?: string | null;
  isActive?: boolean | null;
  isExpired?: boolean | null;
  isCurrent?: boolean | null;
}

export interface HnMaSetAside {
  type?: string | null;
  details?: string | null;
  unitCount?: number | null;
}

export interface HnMaBuilding {
  id?: string | null;
  slug?: string | null;
  name?: string | null;
  housingType?: string | null;
  showRbi?: boolean | null;
  isChamp?: boolean | null;
  hasAccessibleUnits?: boolean | null;
  description?: string | null;
  accessibilityDetails?: string | null;
  additionalDetails?: string | null;
  amenities?: Array<string | null> | null;
  amenitiesDetails?: string | null;
  includedUtilities?: Array<string | null> | null;
  utilitiesIncluded?: boolean | null;
  petPolicy?: string | null;
  petFriendly?: boolean | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  url?: string | null;
  applicationUrl?: string | null;
  ageRestrictionType?: string | null;
  ageRestrictionDetail?: string | null;
  ageRestrictionOrDisabled?: boolean | null;
  ageRestrictionSize?: number | null;
  address?: HnMaAddress | null;
  availability?: HnMaAvailability[] | null;
  unitGroups?: HnMaUnitGroup[] | null;
  housingLottery?: HnMaLottery | null;
  housingWaitlist?: HnMaWaitlist | null;
  housingVacancy?: HnMaVacancy | null;
  housingSetAsides?: HnMaSetAside[] | null;
}

interface HnMaSearchResponse {
  data?: {
    buildingSearch?: {
      pageSize?: number;
      currentPage?: number;
      totalPages?: number;
      totalCount?: number;
      results?: HnMaBuilding[];
    } | null;
  };
  errors?: Array<{ message?: string }>;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(value)));
}

function cleanText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanSingleLine(raw?: string | null): string {
  if (!raw) return '';
  return raw.replace(/\s+/g, ' ').trim();
}

function stripMaybeHtml(raw?: string | null): string {
  const cleaned = cleanText(raw);
  if (!cleaned) return '';
  if (/<[a-z][\s\S]*>/i.test(cleaned)) {
    return htmlToListingText(cleaned);
  }
  return cleaned;
}

function normalizeMaZip(raw?: string | null): string | undefined {
  const match = raw ? /^\s*(\d{5})(?:-\d{4})?\s*$/.exec(raw) : null;
  return match?.[1];
}

function isSaneMonthlyRent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_RENT_HINT_USD &&
    value <= MAX_RENT_HINT_USD
  );
}

function formatUsd(value: number): string {
  return `$${Math.round(value).toLocaleString('en-US')}`;
}

function normalizePlaceName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+county$/i, '')
    .replace(/\s+/g, ' ');
}

function unionBounds(boxes: HnMaBounds[]): HnMaBounds {
  return {
    south: Math.min(...boxes.map((b) => b.south)),
    north: Math.max(...boxes.map((b) => b.north)),
    west: Math.min(...boxes.map((b) => b.west)),
    east: Math.max(...boxes.map((b) => b.east)),
  };
}

function lookupMaAreaBounds(name: string): HnMaBounds | null {
  const normalized = normalizePlaceName(name);
  if (!normalized) return null;
  if (MA_AREA_BOUNDS[normalized]) {
    return MA_AREA_BOUNDS[normalized];
  }
  const alias = resolveCountyAlias('MA', normalized);
  if (alias && MA_AREA_BOUNDS[alias]) {
    return MA_AREA_BOUNDS[alias];
  }
  return null;
}

function parseBoundsOverride(raw: unknown): HnMaBounds | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const south = obj.south;
  const north = obj.north;
  const west = obj.west;
  const east = obj.east;
  if (
    typeof south !== 'number' ||
    typeof north !== 'number' ||
    typeof west !== 'number' ||
    typeof east !== 'number' ||
    !Number.isFinite(south) ||
    !Number.isFinite(north) ||
    !Number.isFinite(west) ||
    !Number.isFinite(east) ||
    north <= south ||
    east <= west
  ) {
    throw new Error(
      'Invalid boundsOverride: expected finite { south, north, west, east } with north > south and east > west.',
    );
  }
  return { south, north, west, east };
}

/**
 * Returns `true` when any jurisdiction in `criteria` targets Massachusetts (`MA`).
 */
export function hasMaJurisdiction(criteria: Pick<AdapterCriteria, 'jurisdictions'>): boolean {
  return criteria.jurisdictions.some((j) => j.state === 'MA');
}

/**
 * Derives a geographic bounding box for Housing Navigator MA's GraphQL `buildingSearch`
 * from `criteria.jurisdictions`. Returns `null` when the hunt has no `MA` jurisdiction,
 * and falls back to statewide MA bounds when a jurisdiction is statewide or unrecognized.
 */
export function resolveMaSearchBoundsFromCriteria(
  criteria: Pick<AdapterCriteria, 'jurisdictions'>,
): HnMaBounds | null {
  const maEntries = criteria.jurisdictions.filter((j) => j.state === 'MA');
  if (maEntries.length === 0) {
    return null;
  }

  const boxes: HnMaBounds[] = [];
  for (const entry of maEntries) {
    const names: string[] = [];
    if (entry.countyOrBorough?.trim()) {
      names.push(entry.countyOrBorough);
    }
    if (entry.municipalities && entry.municipalities.length > 0) {
      names.push(...entry.municipalities);
    }
    if (names.length === 0) {
      return { ...MA_STATEWIDE_BOUNDS };
    }
    for (const name of names) {
      const box = lookupMaAreaBounds(name);
      if (!box) {
        return { ...MA_STATEWIDE_BOUNDS };
      }
      boxes.push(box);
    }
  }

  return boxes.length > 0 ? unionBounds(boxes) : { ...MA_STATEWIDE_BOUNDS };
}

function normalizeUrlConfig(raw: unknown, fallback: string, key: string): string {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  if (typeof raw !== 'string') {
    throw new Error(`Housing Navigator MA ${key} must be a valid HTTPS URL.`);
  }
  const validated = validateManualFetchUrl(raw);
  return validated.toString().replace(/\/+$/, '');
}

/**
 * Validates and normalizes `ingestion_sources.config` for `housing_navigator_ma`.
 */
export function parseHnMaConfig(
  rawConfig: Record<string, unknown>,
  defaultRequestDelayMs: number = DEFAULT_HN_MA_REQUEST_DELAY_MS,
): HnMaConfig {
  const baseUrl = normalizeUrlConfig(rawConfig.baseUrl, DEFAULT_HN_MA_API_URL, 'baseUrl');
  const portalBaseUrl = normalizeUrlConfig(
    rawConfig.portalBaseUrl,
    DEFAULT_HN_MA_PORTAL_BASE_URL,
    'portalBaseUrl',
  );
  const maxListings = clampInt(rawConfig.maxListings, DEFAULT_HN_MA_MAX_LISTINGS, 1, 200);
  const requestDelayMs = clampInt(rawConfig.requestDelayMs, defaultRequestDelayMs, 0, 10_000);
  const includeOpenWaitlists = rawConfig.includeOpenWaitlists === true;
  const includeClosed = rawConfig.includeClosed === true;
  const statewide = rawConfig.statewide === true;
  const boundsOverride = parseBoundsOverride(rawConfig.boundsOverride);

  return {
    baseUrl,
    portalBaseUrl,
    maxListings,
    requestDelayMs,
    includeOpenWaitlists,
    includeClosed,
    statewide,
    ...(boundsOverride ? { boundsOverride } : {}),
  };
}

/**
 * Builds GraphQL `buildingSearch` variables strictly from public geography and
 * availability flags. Never sends income, household size, age, or voucher data.
 */
export function buildHnMaSearchVariables(
  criteria: Pick<AdapterCriteria, 'eligibility'>,
  bounds: HnMaBounds,
  config: Pick<HnMaConfig, 'includeOpenWaitlists'>,
  page: number,
  seed: number = DEFAULT_SEED,
): {
  input: Record<string, unknown>;
  page: number;
  seed: number;
} {
  const includeWaitlistsAndLotteries = criteria.eligibility.includeWaitlistsAndLotteries;
  const input: Record<string, unknown> = {
    bounds: {
      ne: { latitude: bounds.north, longitude: bounds.east },
      nw: { latitude: bounds.north, longitude: bounds.west },
      sw: { latitude: bounds.south, longitude: bounds.west },
      se: { latitude: bounds.south, longitude: bounds.east },
    },
    hasFcfs: true,
    ...(includeWaitlistsAndLotteries
      ? {
          hasLottery: true,
          hasShortWaitlist: true,
          ...(config.includeOpenWaitlists ? { hasOpenWaitlist: true } : {}),
        }
      : {}),
  };

  return { input, page, seed };
}

/**
 * Returns `true` when every availability entry is `waitlistClosed` and there is
 * no active non-expired lottery or vacancy.
 */
export function isClosedOnlyHnMaBuilding(building: HnMaBuilding): boolean {
  const hasActiveLottery =
    building.housingLottery !== null &&
    building.housingLottery !== undefined &&
    building.housingLottery.waitlistStatus !== 'closed';
  const hasActiveVacancy =
    building.housingVacancy?.isActive === true && building.housingVacancy.isExpired !== true;
  if (hasActiveLottery || hasActiveVacancy) {
    return false;
  }

  const statuses = (building.availability ?? [])
    .map((entry) => entry.status)
    .filter((s): s is string => typeof s === 'string' && s.length > 0);
  if (statuses.length === 0) {
    return false;
  }
  return statuses.every((s) => s === 'waitlistClosed');
}

const BEDROOM_LABELS: Readonly<Record<string, { label: string; rank: number }>> = {
  SRO: { label: 'SRO', rank: -1 },
  STUDIO: { label: 'Studio', rank: 0 },
  EFFICIENCY: { label: 'Studio', rank: 0 },
  ONE: { label: '1BR', rank: 1 },
  TWO: { label: '2BR', rank: 2 },
  THREE: { label: '3BR', rank: 3 },
  FOUR: { label: '4BR', rank: 4 },
  FIVE: { label: '5BR', rank: 5 },
};

function formatBedroomLabel(raw?: string | null): { label: string; rank: number } {
  const key = cleanSingleLine(raw).toUpperCase();
  return BEDROOM_LABELS[key] ?? { label: cleanSingleLine(raw) || 'Unit', rank: 99 };
}

const AVAILABILITY_STATUS_LABELS: Readonly<Record<string, string>> = {
  fcfs: 'First Come, First Served (Immediate Availability)',
  lottery: 'Open Lottery',
  shortWaitlist: 'Short Waitlist Open',
  waitlistOpen: 'Waitlist Open',
  waitlistClosed: 'Waitlist Closed',
};

function formatAgeRestriction(building: HnMaBuilding): string | null {
  const rawType = cleanSingleLine(building.ageRestrictionType);
  if (!rawType || rawType.toLowerCase() === 'family' || rawType.toLowerCase() === 'none') {
    return null;
  }
  const ageMatch = /(\d{2})/.exec(rawType);
  let label = ageMatch?.[1]
    ? `Age ${ageMatch[1]}+`
    : typeof building.ageRestrictionSize === 'number' && building.ageRestrictionSize > 0
      ? `Age ${building.ageRestrictionSize}+`
      : rawType;
  if (building.ageRestrictionOrDisabled) {
    label += ' or people with disabilities';
  }
  return label;
}

function normalizeExternalUrl(raw?: string | null): string | null {
  const cleaned = cleanSingleLine(raw);
  if (!cleaned) return null;
  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned;
  }
  if (/^www\./i.test(cleaned)) {
    return `https://${cleaned}`;
  }
  return null;
}

function getAffordableUnitGroups(building: HnMaBuilding): HnMaUnitGroup[] {
  return (building.unitGroups ?? []).filter(
    (g) => g.deleted !== true && g.isAffordable !== false && g.rentType !== 'marketRate',
  );
}

function extractListedRentHint(building: HnMaBuilding): number | undefined {
  let lowest: number | undefined;
  for (const unit of getAffordableUnitGroups(building)) {
    if (isSaneMonthlyRent(unit.rentalCost)) {
      lowest = lowest === undefined ? unit.rentalCost : Math.min(lowest, unit.rentalCost);
    }
  }
  if (lowest !== undefined) {
    return Math.round(lowest);
  }
  for (const avail of building.availability ?? []) {
    if (isSaneMonthlyRent(avail.minRent)) {
      lowest = lowest === undefined ? avail.minRent : Math.min(lowest, avail.minRent);
    }
  }
  return lowest !== undefined ? Math.round(lowest) : undefined;
}

function formatUnitGroupLine(unit: HnMaUnitGroup): string {
  const { label: bedroomLabel } = formatBedroomLabel(unit.unitType);
  const parts: string[] = [`- ${bedroomLabel}`];

  if (typeof unit.bathroomCount === 'number' && unit.bathroomCount > 0) {
    parts.push(`${unit.bathroomCount} bath`);
  }

  const countBits: string[] = [];
  if (typeof unit.fcfsUnitCount === 'number' && unit.fcfsUnitCount > 0) {
    countBits.push(`${unit.fcfsUnitCount} available now`);
  }
  if (typeof unit.unitCount === 'number' && unit.unitCount > 0) {
    countBits.push(`${unit.unitCount} total`);
  }
  if (countBits.length > 0) {
    parts.push(`(${countBits.join(', ')})`);
  }

  if (unit.rentType === 'pctOfIncome') {
    parts.push('Rent: Income-based (30% of income)');
  } else if (isSaneMonthlyRent(unit.rentalCost)) {
    parts.push(`Rent: ${formatUsd(unit.rentalCost)}/month`);
  }

  if (typeof unit.ami === 'number' && unit.ami > 0) {
    parts.push(`${unit.ami}% AMI`);
  }

  if (typeof unit.minIncome === 'number' && unit.minIncome > 0) {
    parts.push(`Min Annual Income: ${formatUsd(unit.minIncome)}`);
  }

  const validMaxIncomes = (unit.maxIncomes ?? [])
    .filter(
      (m): m is { householdSize: number; maxIncome: number } =>
        typeof m.householdSize === 'number' &&
        typeof m.maxIncome === 'number' &&
        m.householdSize > 0 &&
        m.maxIncome > 0,
    )
    .sort((a, b) => a.householdSize - b.householdSize);
  if (validMaxIncomes.length > 0) {
    const capList = validMaxIncomes
      .map((m) => `${m.householdSize}-person: ${formatUsd(m.maxIncome)}`)
      .join(', ');
    parts.push(`Max Annual Income by Household Size: ${capList}`);
  }

  const accessFlags: string[] = [];
  if (unit.mobilityAccessible) accessFlags.push('mobility accessible');
  if (unit.visionAccessible) accessFlags.push('vision accessible');
  if (unit.hearingAccessible) accessFlags.push('hearing accessible');
  if (accessFlags.length > 0) {
    parts.push(`Accessibility: ${accessFlags.join(', ')}`);
  }

  return parts.join(' | ');
}

function formatSetAsideLabel(raw?: string | null): string {
  const cleaned = cleanSingleLine(raw);
  if (!cleaned) return 'Special Set-Aside';
  return cleaned.replace(/_/g, ' ').replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Converts a Housing Navigator MA `BuildingInterface` record into a normalized
 * `RawCandidate` with deterministic unit rows and stripped HTML descriptions.
 */
export function buildHousingNavigatorMaCandidate(
  building: HnMaBuilding,
  options: { portalBaseUrl?: string; fetchedAt?: string } = {},
): RawCandidate {
  const portalBaseUrl = (options.portalBaseUrl ?? DEFAULT_HN_MA_PORTAL_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const identifier = cleanSingleLine(building.slug) || cleanSingleLine(building.id);
  if (!identifier) {
    throw new Error('Housing Navigator MA building record is missing both slug and id.');
  }

  const url = `${portalBaseUrl}/navigator/listing/${encodeURIComponent(identifier)}`;
  const street = [
    cleanSingleLine(building.address?.street1),
    cleanSingleLine(building.address?.street2),
  ]
    .filter(Boolean)
    .join(', ');
  const municipality = cleanSingleLine(building.address?.city) || undefined;
  const state = (cleanSingleLine(building.address?.state) || 'MA').toUpperCase();
  const postalCode = normalizeMaZip(building.address?.zipCode);
  const title = cleanSingleLine(building.name) || street || identifier;

  const sections: string[] = [];

  // 1. Header & Location
  const headerLines = [title, `Housing Navigator MA ID: ${identifier}`];
  const locationParts = [
    street,
    municipality,
    [state, postalCode].filter(Boolean).join(' '),
  ].filter(Boolean);
  if (locationParts.length > 0) {
    headerLines.push(`Location: ${locationParts.join(', ')}`);
  }
  const housingType = cleanSingleLine(building.housingType);
  if (housingType) {
    headerLines.push(`Housing Type: ${housingType}`);
  }
  if (building.isChamp) {
    headerLines.push('Program: CHAMP (Massachusetts state public housing)');
  }
  if (building.showRbi) {
    headerLines.push('Rent Structure: Includes income-based (rent-based-on-income) units');
  }
  sections.push(headerLines.join('\n'));

  // 2. Availability & Deadlines
  const availLines: string[] = [];
  const uniqueStatuses = [
    ...new Set(
      (building.availability ?? [])
        .map((a) => cleanSingleLine(a.status))
        .filter((s) => s.length > 0),
    ),
  ];
  for (const status of uniqueStatuses) {
    availLines.push(`Availability: ${AVAILABILITY_STATUS_LABELS[status] ?? status}`);
  }

  const lottery = building.housingLottery;
  if (lottery) {
    if (cleanSingleLine(lottery.startDate)) {
      availLines.push(`Lottery Open Date: ${cleanSingleLine(lottery.startDate)}`);
    }
    if (cleanSingleLine(lottery.endDate)) {
      availLines.push(`Application Deadline: ${cleanSingleLine(lottery.endDate)}`);
    }
    if (cleanSingleLine(lottery.waitlistStatus)) {
      availLines.push(`Lottery Status: ${cleanSingleLine(lottery.waitlistStatus)}`);
    }
    const lotteryDetails = stripMaybeHtml(lottery.details);
    if (lotteryDetails) {
      availLines.push(`Lottery Details: ${lotteryDetails}`);
    }
    const lotteryUrl = normalizeExternalUrl(lottery.url);
    if (lotteryUrl) {
      availLines.push(`Lottery Info URL: ${lotteryUrl}`);
    }
  }

  const waitlist = building.housingWaitlist;
  if (waitlist) {
    if (cleanSingleLine(waitlist.openDate)) {
      availLines.push(`Waitlist Open Date: ${cleanSingleLine(waitlist.openDate)}`);
    }
    if (cleanSingleLine(waitlist.closeDate)) {
      availLines.push(`Waitlist Close Date: ${cleanSingleLine(waitlist.closeDate)}`);
    }
    const unitStatuses = (waitlist.units ?? [])
      .filter((u) => cleanSingleLine(u.unitType) && cleanSingleLine(u.status))
      .map(
        (u) =>
          `${formatBedroomLabel(u.unitType).label}: ${cleanSingleLine(u.status)}${
            cleanSingleLine(u.closeDate) ? ` (closes ${cleanSingleLine(u.closeDate)})` : ''
          }`,
      );
    if (unitStatuses.length > 0) {
      availLines.push(`Waitlist Status by Unit: ${unitStatuses.join('; ')}`);
    }
  }

  const vacancy = building.housingVacancy;
  if (vacancy?.isActive && vacancy.isExpired !== true) {
    const vacancyDetails = stripMaybeHtml(vacancy.details);
    if (vacancyDetails) {
      availLines.push(`Current Vacancy Notes: ${vacancyDetails}`);
    }
  }
  if (availLines.length > 0) {
    sections.push(availLines.join('\n'));
  }

  // 3. Age & Set-Aside Eligibility
  const eligLines: string[] = [];
  const ageRestriction = formatAgeRestriction(building);
  if (ageRestriction) {
    eligLines.push(`Age Restriction: ${ageRestriction}`);
  }
  const ageDetail = stripMaybeHtml(building.ageRestrictionDetail);
  if (ageDetail) {
    eligLines.push(`Age Restriction Details: ${ageDetail}`);
  }
  for (const sa of building.housingSetAsides ?? []) {
    const label = formatSetAsideLabel(sa.type);
    const countPart =
      typeof sa.unitCount === 'number' && sa.unitCount > 0 ? ` (${sa.unitCount} units)` : '';
    const detailPart = stripMaybeHtml(sa.details);
    eligLines.push(`Set-Aside: ${label}${countPart}${detailPart ? ` - ${detailPart}` : ''}`);
  }
  if (eligLines.length > 0) {
    sections.push(eligLines.join('\n'));
  }

  // 4. Affordable Unit Groups (deterministic sort)
  const affordableUnits = getAffordableUnitGroups(building).sort((a, b) => {
    const brDiff = formatBedroomLabel(a.unitType).rank - formatBedroomLabel(b.unitType).rank;
    if (brDiff !== 0) return brDiff;
    const rentA = isSaneMonthlyRent(a.rentalCost) ? a.rentalCost : Number.MAX_SAFE_INTEGER;
    const rentB = isSaneMonthlyRent(b.rentalCost) ? b.rentalCost : Number.MAX_SAFE_INTEGER;
    if (rentA !== rentB) return rentA - rentB;
    return (a.ami ?? 0) - (b.ami ?? 0);
  });
  if (affordableUnits.length > 0) {
    sections.push(
      ['Available Affordable Units:', ...affordableUnits.map(formatUnitGroupLine)].join('\n'),
    );
  }

  // 5. Description & Additional Details
  const descLines: string[] = [];
  const description = stripMaybeHtml(building.description);
  if (description) {
    descLines.push(description);
  }
  const additional = stripMaybeHtml(building.additionalDetails);
  if (additional) {
    descLines.push(`Additional Details: ${additional}`);
  }
  if (descLines.length > 0) {
    sections.push(descLines.join('\n\n'));
  }

  // 6. Amenities, Utilities, Pets & Accessibility
  const featureLines: string[] = [];
  const amenities = (building.amenities ?? [])
    .map((a) => cleanSingleLine(a))
    .filter((a) => a.length > 0);
  if (amenities.length > 0) {
    featureLines.push(`Amenities: ${amenities.join(', ')}`);
  }
  const amenitiesDetails = stripMaybeHtml(building.amenitiesDetails);
  if (amenitiesDetails) {
    featureLines.push(`Amenity Details: ${amenitiesDetails}`);
  }

  const includedUtilities = (building.includedUtilities ?? [])
    .map((u) => cleanSingleLine(u))
    .filter((u) => u.length > 0);
  if (includedUtilities.length > 0) {
    featureLines.push(`Utilities Included: ${includedUtilities.join(', ')}`);
  } else if (building.utilitiesIncluded === false) {
    featureLines.push('Utilities Included: None');
  }

  if (building.petFriendly === true) {
    featureLines.push('Pets Allowed: Yes');
  } else if (building.petFriendly === false) {
    featureLines.push('Pets Allowed: No');
  }
  const petPolicy = stripMaybeHtml(building.petPolicy);
  if (petPolicy) {
    featureLines.push(`Pet Policy: ${petPolicy}`);
  }

  if (building.hasAccessibleUnits === true) {
    featureLines.push('Accessibility: Accessible units available');
  }
  const accessDetails = stripMaybeHtml(building.accessibilityDetails);
  if (accessDetails) {
    featureLines.push(`Accessibility Details: ${accessDetails}`);
  }
  if (featureLines.length > 0) {
    sections.push(featureLines.join('\n'));
  }

  // 7. Contact & How to Apply
  const applyLines: string[] = ['Contact & How to Apply:'];
  const contactName =
    cleanSingleLine(building.contactName) || cleanSingleLine(lottery?.contactName);
  const contactPhone =
    cleanSingleLine(building.contactPhone) || cleanSingleLine(lottery?.contactPhone);
  const contactEmail =
    cleanSingleLine(building.contactEmail) || cleanSingleLine(lottery?.contactEmail);
  if (contactName) applyLines.push(`Property Manager: ${contactName}`);
  if (contactPhone) applyLines.push(`Phone: ${contactPhone}`);
  if (contactEmail) applyLines.push(`Email: ${contactEmail}`);
  const appUrl = normalizeExternalUrl(building.applicationUrl);
  if (appUrl) applyLines.push(`Application URL: ${appUrl}`);
  const propUrl = normalizeExternalUrl(building.url);
  if (propUrl) applyLines.push(`Property Website: ${propUrl}`);
  applyLines.push(`Listing URL: ${url}`);
  sections.push(applyLines.join('\n'));

  const rawText = truncateUtf8Bytes(sections.join('\n\n'));
  const listedRentHint = extractListedRentHint(building);

  return {
    externalId: `hn_ma:${identifier}`,
    sourceType: 'housing_navigator_ma',
    url,
    title,
    rawText,
    ...(street ? { address: street } : {}),
    ...(municipality ? { municipality } : {}),
    state,
    ...(postalCode ? { postalCode } : {}),
    ...(listedRentHint !== undefined ? { listedRentHint } : {}),
    fetchedAt: options.fetchedAt ?? new Date().toISOString(),
  };
}

/**
 * Adapter for Housing Navigator Massachusetts' public GraphQL `buildingSearch` API
 * (`POST https://search.housingnavigatorma.org/graphql`).
 */
export class HousingNavigatorMaAdapter implements IngestionAdapter {
  readonly adapterType = 'housing_navigator_ma' as const;
  private readonly fetchTextFn: (
    url: string,
    options?: SafeTextFetchOptions,
  ) => Promise<SafeFetchedText>;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly nowFn: () => Date;
  private readonly defaultRequestDelayMs: number;

  constructor(options: HousingNavigatorMaAdapterOptions = {}) {
    this.fetchTextFn = options.fetchText ?? fetchSafeText;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.nowFn = options.now ?? (() => new Date());
    this.defaultRequestDelayMs = options.defaultRequestDelayMs ?? DEFAULT_HN_MA_REQUEST_DELAY_MS;
  }

  async fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]> {
    const config = parseHnMaConfig(ctx.config, this.defaultRequestDelayMs);
    const bounds =
      config.boundsOverride ??
      (config.statewide
        ? { ...MA_STATEWIDE_BOUNDS }
        : resolveMaSearchBoundsFromCriteria(ctx.criteria));

    // Non-MA hunts make zero HTTP calls.
    if (!bounds) {
      return [];
    }

    const candidates: RawCandidate[] = [];
    const seenIds = new Set<string>();
    const fetchedAt = this.nowFn().toISOString();

    let page = 1;
    let totalPages = 1;

    while (
      page <= totalPages &&
      page <= MAX_PAGES_SAFETY &&
      candidates.length < config.maxListings
    ) {
      if (ctx.signal.aborted) break;
      if (page > 1) {
        await this.sleepFn(config.requestDelayMs, ctx.signal);
        if (ctx.signal.aborted) break;
      }

      const variables = buildHnMaSearchVariables(ctx.criteria, bounds, config, page, DEFAULT_SEED);
      const response = await this.fetchTextFn(config.baseUrl, {
        method: 'POST',
        body: JSON.stringify({
          operationName: 'Buildings',
          variables,
          query: BUILDING_SEARCH_QUERY,
        }),
        contentTypeHeader: 'application/json',
        allowedContentTypes: ['application/json', 'text/plain'],
        acceptHeader: 'application/json',
        signal: ctx.signal,
      });

      const parsed = JSON.parse(response.bodyText) as HnMaSearchResponse;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Housing Navigator MA returned an invalid JSON response.');
      }
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        const msg = parsed.errors
          .map((e) => e.message)
          .filter(Boolean)
          .join('; ');
        throw new Error(msg || 'Housing Navigator MA GraphQL query returned an error.');
      }

      const search = parsed.data?.buildingSearch;
      if (!search || !Array.isArray(search.results)) {
        throw new Error(
          'Housing Navigator MA response did not contain data.buildingSearch.results.',
        );
      }

      if (typeof search.totalPages === 'number' && Number.isFinite(search.totalPages)) {
        totalPages = Math.max(0, Math.trunc(search.totalPages));
      } else {
        totalPages = page;
      }

      for (const building of search.results) {
        if (!building || typeof building !== 'object') continue;
        const identifier = cleanSingleLine(building.slug) || cleanSingleLine(building.id);
        if (!identifier || seenIds.has(identifier)) continue;
        seenIds.add(identifier);

        if (!config.includeClosed && isClosedOnlyHnMaBuilding(building)) {
          continue;
        }

        candidates.push(
          buildHousingNavigatorMaCandidate(building, {
            portalBaseUrl: config.portalBaseUrl,
            fetchedAt,
          }),
        );

        if (candidates.length >= config.maxListings) {
          break;
        }
      }

      page += 1;
    }

    return candidates;
  }
}
