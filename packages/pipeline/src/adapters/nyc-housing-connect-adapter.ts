import {
  fetchSafeText,
  type SafeFetchedText,
  type SafeTextFetchOptions,
  validateManualFetchUrl,
} from '../net/ssrf-fetch.js';
import { expandJurisdictionArea, resolveCountyAlias } from '../stages/hud-resolver.js';
import { htmlToListingText, truncateUtf8Bytes } from '../text/html-to-text.js';
import type {
  AdapterCriteria,
  AdapterExecutionContext,
  IngestionAdapter,
  RawCandidate,
} from './types.js';

export const DEFAULT_NYC_HC_API_BASE_URL =
  'https://a806-housingconnectapi.nyc.gov/HPDPublicAPI/api';
export const DEFAULT_NYC_HC_PORTAL_BASE_URL = 'https://housingconnect.nyc.gov/PublicWeb';
export const DEFAULT_NYC_HC_REQUEST_DELAY_MS = 350;

const DEFAULT_MAX_LISTINGS = 50;
const MIN_RENT_HINT_USD = 100;
const MAX_RENT_HINT_USD = 20_000;
const OWNER_PROPERTY_TYPE_ID = 1;
const RENTAL_HOUSEHOLD_TYPE = 2;

export type NycBoroughName = 'Manhattan' | 'Bronx' | 'Brooklyn' | 'Queens' | 'Staten Island';

export const NYC_BOROUGH_NAME_TO_ID: Readonly<Record<string, number>> = {
  manhattan: 1,
  bronx: 2,
  brooklyn: 3,
  queens: 4,
  'staten island': 5,
};

const NYC_BOROUGH_ID_TO_NAME: Readonly<Record<number, NycBoroughName>> = {
  1: 'Manhattan',
  2: 'Bronx',
  3: 'Brooklyn',
  4: 'Queens',
  5: 'Staten Island',
};

const ALL_NYC_BOROUGH_IDS: readonly number[] = [1, 2, 3, 4, 5];

export interface NycHcConfig {
  baseUrl: string;
  portalBaseUrl: string;
  maxListings: number;
  requestDelayMs: number;
  /** Undefined means derive from `ctx.criteria.jurisdictions`. */
  boroughIdsOverride?: number[];
}

export interface NycHousingConnectAdapterOptions {
  fetchText?: (url: string, options?: SafeTextFetchOptions) => Promise<SafeFetchedText>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => Date;
  defaultRequestDelayMs?: number;
}

export interface NycHcMarker {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

export interface NycHcSearchItem {
  lotteryId?: number;
  lotteryName?: string | null;
  lotteryDescription?: string | null;
  endIn?: number | null;
  rents?: string | null;
  lotteryEndDate?: string | null;
  propertyTypeId?: number | null;
  isMitchelLamaLottery?: boolean | null;
  borough?: string | null;
  neighborhood?: string | null;
  amenities?: string | null;
  trains?: string | null;
  zip?: string | null;
  markers?: NycHcMarker[] | null;
}

export interface NycHcNearbyPlace {
  nearbyPlaceName?: string | null;
  placeType?: string | null;
  trainName?: string | null;
}

export interface NycHcBuilding {
  buildingId?: number | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  nearbyPlaces?: NycHcNearbyPlace[] | null;
}

export interface NycHcAmenity {
  isBuildingLevel?: boolean | null;
  name?: string | null;
}

export interface NycHcUnitIncome {
  houseHoldSize?: number | null;
  minimumIncome?: number | null;
  maximumIncome?: number | null;
}

export interface NycHcUnit {
  unitLayoutTypeId?: number | null;
  unitLayoutTypeName?: string | null;
  actualRent?: number | null;
  unitRegulatoryMechanismAmi?: number | null;
  minimumHouseholdSize?: number | null;
  maximumHouseholdSize?: number | null;
  unitIncome?: NycHcUnitIncome[] | null;
}

export interface NycHcPreference {
  requirementAllocation?: number | null;
  name?: string | null;
  priority?: number | null;
  minAgePreference?: number | null;
  isSetAside?: boolean | null;
}

export interface NycHcAdvertisementContent {
  developmentWebsite?: string | null;
  projectSpecificDetails?: string | null;
  affordableHousingProgram?: string | null;
  depositsAndOrApplicationFees?: boolean | null;
  refundable?: boolean | null;
  amount?: number | string | null;
  adContentAgency?: string[] | null;
}

export interface NycHcPaperApplicationDelivery {
  poBoxNumber?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

export interface NycHcLotteryTask {
  taskInventoryId?: number | null;
  advertisementContent?: NycHcAdvertisementContent | null;
  paperApplicationDelivery?: NycHcPaperApplicationDelivery[] | null;
}

export interface NycHcLotteryDetail {
  lotteryId?: number;
  lotteryNumber?: string | null;
  lotteryName?: string | null;
  lotteryDescription?: string | null;
  endDate?: string | null;
  propertyTypeId?: number | null;
  isMitchelLamaLottery?: boolean | null;
  lotteryBuildings?: NycHcBuilding[] | null;
  amenities?: NycHcAmenity[] | null;
  units?: NycHcUnit[] | null;
  lotterySetAsidePreferences?: NycHcPreference[] | null;
  lotteryTasks?: NycHcLotteryTask[] | null;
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

/**
 * Normalizes a NYC borough, county, or known NYC neighborhood name to its
 * canonical borough display name.
 */
export function normalizeNycBorough(raw?: string | null): NycBoroughName | undefined {
  const normalized = cleanSingleLine(raw)
    .toLowerCase()
    .replace(/\s+(?:county|borough)$/i, '');
  if (!normalized) return undefined;

  if (normalized === 'manhattan' || normalized === 'new york' || normalized === 'new york county') {
    return 'Manhattan';
  }
  if (normalized === 'bronx' || normalized === 'the bronx') {
    return 'Bronx';
  }
  if (normalized === 'brooklyn' || normalized === 'kings') {
    return 'Brooklyn';
  }
  if (normalized === 'queens') {
    return 'Queens';
  }
  if (normalized === 'staten island' || normalized === 'richmond') {
    return 'Staten Island';
  }

  const alias = resolveCountyAlias('NY', normalized);
  if (alias === 'manhattan') return 'Manhattan';
  if (alias === 'bronx') return 'Bronx';
  if (alias === 'brooklyn') return 'Brooklyn';
  if (alias === 'queens') return 'Queens';
  if (alias === 'staten island') return 'Staten Island';

  return undefined;
}

/**
 * Maps hunt jurisdictions to NYC Housing Connect server-side borough IDs.
 * Returns `[]` when the hunt does not target any NYC borough.
 */
export function resolveNycBoroughIdsFromCriteria(
  criteria: Pick<AdapterCriteria, 'jurisdictions'>,
): number[] {
  const boroughIds = new Set<number>();

  for (const jurisdiction of criteria.jurisdictions) {
    if (jurisdiction.state !== 'NY') continue;

    const countyOrBorough = jurisdiction.countyOrBorough?.trim();
    const municipalities = (jurisdiction.municipalities ?? [])
      .map((m) => m.trim())
      .filter((m) => m.length > 0);

    if (!countyOrBorough && municipalities.length === 0) {
      return [...ALL_NYC_BOROUGH_IDS];
    }

    const places = [...(countyOrBorough ? [countyOrBorough] : []), ...municipalities];
    for (const place of places) {
      const expanded = expandJurisdictionArea('NY', place, { knownOnly: true });
      if (!expanded) continue;
      for (const county of expanded) {
        const id = NYC_BOROUGH_NAME_TO_ID[county];
        if (id !== undefined) {
          boroughIds.add(id);
        }
      }
    }
  }

  return [...boroughIds].sort((a, b) => a - b);
}

function parseBoroughsOverride(rawBoroughs: unknown): number[] | undefined {
  if (rawBoroughs === undefined || rawBoroughs === null) {
    return undefined;
  }
  if (rawBoroughs === 'all') {
    return [...ALL_NYC_BOROUGH_IDS];
  }
  if (!Array.isArray(rawBoroughs) || rawBoroughs.length === 0) {
    return undefined;
  }

  const ids = new Set<number>();
  for (const entry of rawBoroughs) {
    if (typeof entry === 'number' && Number.isInteger(entry) && NYC_BOROUGH_ID_TO_NAME[entry]) {
      ids.add(entry);
      continue;
    }
    if (typeof entry === 'string') {
      const borough = normalizeNycBorough(entry);
      if (borough) {
        const id = NYC_BOROUGH_NAME_TO_ID[borough.toLowerCase()];
        if (id !== undefined) {
          ids.add(id);
        }
      }
    }
  }

  return ids.size > 0 ? [...ids].sort((a, b) => a - b) : undefined;
}

function parseNycHcConfig(rawConfig: Record<string, unknown>, defaultDelayMs: number): NycHcConfig {
  const rawBaseUrl =
    typeof rawConfig.baseUrl === 'string' && rawConfig.baseUrl.trim().length > 0
      ? rawConfig.baseUrl.trim()
      : DEFAULT_NYC_HC_API_BASE_URL;
  const validatedBaseUrl = validateManualFetchUrl(rawBaseUrl);

  const rawPortalBaseUrl =
    typeof rawConfig.portalBaseUrl === 'string' && rawConfig.portalBaseUrl.trim().length > 0
      ? rawConfig.portalBaseUrl.trim()
      : DEFAULT_NYC_HC_PORTAL_BASE_URL;
  const validatedPortalBaseUrl = validateManualFetchUrl(rawPortalBaseUrl);

  const maxListings = clampInt(rawConfig.maxListings, DEFAULT_MAX_LISTINGS, 1, 100);
  const requestDelayMs = clampInt(rawConfig.requestDelayMs, defaultDelayMs, 0, 10_000);
  const boroughIdsOverride = parseBoroughsOverride(rawConfig.boroughs);

  return {
    baseUrl: validatedBaseUrl.toString().replace(/\/+$/, ''),
    portalBaseUrl: validatedPortalBaseUrl.toString().replace(/\/+$/, ''),
    maxListings,
    requestDelayMs,
    ...(boroughIdsOverride ? { boroughIdsOverride } : {}),
  };
}

function extractZip(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const match = /\b(\d{5})(?:-\d{4})?\b/.exec(raw);
  return match?.[1];
}

function extractDatePrefix(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  return match?.[1];
}

function parseRentsHintString(rents?: string | null): number | undefined {
  if (!rents) return undefined;
  let lowest: number | undefined;
  for (const part of rents.split(',')) {
    const cleaned = part.replace(/[$,\s]/g, '');
    if (!cleaned) continue;
    const value = Math.round(Number(cleaned));
    if (Number.isFinite(value) && value >= MIN_RENT_HINT_USD && value <= MAX_RENT_HINT_USD) {
      if (lowest === undefined || value < lowest) {
        lowest = value;
      }
    }
  }
  return lowest;
}

function extractListedRentHint(
  detail: NycHcLotteryDetail,
  searchItem?: NycHcSearchItem,
): number | undefined {
  const units = Array.isArray(detail.units) ? detail.units : [];
  if (units.length > 0) {
    let lowest: number | undefined;
    for (const unit of units) {
      const rent = unit.actualRent;
      if (
        typeof rent === 'number' &&
        Number.isFinite(rent) &&
        rent >= MIN_RENT_HINT_USD &&
        rent <= MAX_RENT_HINT_USD
      ) {
        const rounded = Math.round(rent);
        if (lowest === undefined || rounded < lowest) {
          lowest = rounded;
        }
      }
    }
    return lowest;
  }
  return parseRentsHintString(searchItem?.rents);
}

function formatUsd(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

function collectSubwayLines(detail: NycHcLotteryDetail, searchItem?: NycHcSearchItem): string[] {
  const lines = new Set<string>();
  for (const building of detail.lotteryBuildings ?? []) {
    for (const place of building.nearbyPlaces ?? []) {
      if (place.placeType !== 'SubwayStation' || !place.trainName) continue;
      for (const token of place.trainName.split(',')) {
        const train = cleanSingleLine(token).toUpperCase();
        if (train) lines.add(train);
      }
    }
  }
  if (lines.size === 0 && searchItem?.trains) {
    for (const token of searchItem.trains.split(',')) {
      const train = cleanSingleLine(token).toUpperCase();
      if (train) lines.add(train);
    }
  }
  return [...lines].sort((a, b) => a.localeCompare(b));
}

function collectAmenities(detail: NycHcLotteryDetail, searchItem?: NycHcSearchItem): string[] {
  const names = new Set<string>();
  for (const amenity of detail.amenities ?? []) {
    const name = cleanSingleLine(amenity.name);
    if (name) names.add(name);
  }
  if (names.size === 0 && searchItem?.amenities) {
    for (const token of searchItem.amenities.split(',')) {
      const name = cleanSingleLine(token);
      if (name) names.add(name);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

interface NormalizedUnitGroup {
  unitLayoutTypeId: number | null;
  layoutName: string;
  ami: number | null;
  actualRent: number | null;
  minHouseholdSize: number | null;
  maxHouseholdSize: number | null;
  incomes: Array<{
    houseHoldSize: number;
    minimumIncome: number | null;
    maximumIncome: number | null;
  }>;
  count: number;
}

function buildUnitOfferingLines(units: NycHcUnit[]): string[] {
  if (units.length === 0) return [];

  const groups = new Map<string, NormalizedUnitGroup>();

  for (const unit of units) {
    const layoutTypeId =
      typeof unit.unitLayoutTypeId === 'number' && Number.isFinite(unit.unitLayoutTypeId)
        ? unit.unitLayoutTypeId
        : null;
    const layoutName = cleanSingleLine(unit.unitLayoutTypeName) || 'Unit';
    const ami =
      typeof unit.unitRegulatoryMechanismAmi === 'number' &&
      Number.isFinite(unit.unitRegulatoryMechanismAmi)
        ? Math.round(unit.unitRegulatoryMechanismAmi)
        : null;
    const actualRent =
      typeof unit.actualRent === 'number' &&
      Number.isFinite(unit.actualRent) &&
      unit.actualRent >= 0
        ? Math.round(unit.actualRent)
        : null;
    const minHouseholdSize =
      typeof unit.minimumHouseholdSize === 'number' && Number.isFinite(unit.minimumHouseholdSize)
        ? Math.round(unit.minimumHouseholdSize)
        : null;
    const maxHouseholdSize =
      typeof unit.maximumHouseholdSize === 'number' && Number.isFinite(unit.maximumHouseholdSize)
        ? Math.round(unit.maximumHouseholdSize)
        : null;

    const incomes = (Array.isArray(unit.unitIncome) ? unit.unitIncome : [])
      .filter(
        (entry): entry is NycHcUnitIncome & { houseHoldSize: number } =>
          typeof entry?.houseHoldSize === 'number' && Number.isFinite(entry.houseHoldSize),
      )
      .map((entry) => ({
        houseHoldSize: Math.round(entry.houseHoldSize),
        minimumIncome:
          typeof entry.minimumIncome === 'number' && Number.isFinite(entry.minimumIncome)
            ? Math.round(entry.minimumIncome)
            : null,
        maximumIncome:
          typeof entry.maximumIncome === 'number' && Number.isFinite(entry.maximumIncome)
            ? Math.round(entry.maximumIncome)
            : null,
      }))
      .sort((a, b) => a.houseHoldSize - b.houseHoldSize);

    const incomeKey = incomes
      .map((inc) => `${inc.houseHoldSize}:${inc.minimumIncome ?? ''}-${inc.maximumIncome ?? ''}`)
      .join(',');
    const key = [
      layoutTypeId ?? '',
      layoutName.toLowerCase(),
      ami ?? '',
      actualRent ?? '',
      minHouseholdSize ?? '',
      maxHouseholdSize ?? '',
      incomeKey,
    ].join('|');

    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(key, {
        unitLayoutTypeId: layoutTypeId,
        layoutName,
        ami,
        actualRent,
        minHouseholdSize,
        maxHouseholdSize,
        incomes,
        count: 1,
      });
    }
  }

  const sorted = [...groups.values()].sort((a, b) => {
    const layoutCmp = (a.unitLayoutTypeId ?? 99) - (b.unitLayoutTypeId ?? 99);
    if (layoutCmp !== 0) return layoutCmp;
    const nameCmp = a.layoutName.localeCompare(b.layoutName);
    if (nameCmp !== 0) return nameCmp;
    const amiCmp = (a.ami ?? 999) - (b.ami ?? 999);
    if (amiCmp !== 0) return amiCmp;
    const rentCmp = (a.actualRent ?? 0) - (b.actualRent ?? 0);
    if (rentCmp !== 0) return rentCmp;
    const minHhCmp = (a.minHouseholdSize ?? 0) - (b.minHouseholdSize ?? 0);
    if (minHhCmp !== 0) return minHhCmp;
    return (a.maxHouseholdSize ?? 0) - (b.maxHouseholdSize ?? 0);
  });

  const lines: string[] = [];
  for (const group of sorted) {
    const unitWord = group.count === 1 ? 'unit' : 'units';
    const parts = [`- ${group.layoutName} (${group.count} ${unitWord})`];
    if (group.ami !== null) {
      parts.push(`${group.ami}% AMI`);
    }
    if (group.actualRent === 0) {
      parts.push('Monthly Rent: Income-based (see program details)');
    } else if (group.actualRent !== null) {
      parts.push(`Monthly Rent: ${formatUsd(group.actualRent)}`);
    }

    if (group.incomes.length > 0) {
      for (const income of group.incomes) {
        const range =
          income.minimumIncome !== null && income.maximumIncome !== null
            ? `${formatUsd(income.minimumIncome)} - ${formatUsd(income.maximumIncome)}`
            : income.maximumIncome !== null
              ? `up to ${formatUsd(income.maximumIncome)}`
              : income.minimumIncome !== null
                ? `${formatUsd(income.minimumIncome)}+`
                : 'See program details';
        lines.push(`${parts.join(' | ')} | ${income.houseHoldSize} person household: ${range}`);
      }
    } else if (group.minHouseholdSize !== null || group.maxHouseholdSize !== null) {
      const hhText =
        group.minHouseholdSize !== null && group.maxHouseholdSize !== null
          ? `${group.minHouseholdSize}-${group.maxHouseholdSize}`
          : String(group.minHouseholdSize ?? group.maxHouseholdSize);
      lines.push(`${parts.join(' | ')} | Household Size: ${hhText}`);
    } else {
      lines.push(parts.join(' | '));
    }
  }

  return lines;
}

function isDefaultPortalUrl(url: string, portalBaseUrl: string): boolean {
  const normalizedUrl = url.replace(/\/+$/, '').toLowerCase();
  const normalizedPortal = portalBaseUrl.replace(/\/+$/, '').toLowerCase();
  return (
    normalizedUrl === normalizedPortal ||
    normalizedUrl === DEFAULT_NYC_HC_PORTAL_BASE_URL.replace(/\/+$/, '').toLowerCase()
  );
}

function formatMailAddress(entry: NycHcPaperApplicationDelivery): string {
  const street = cleanSingleLine(entry.address);
  const poBox = cleanSingleLine(entry.poBoxNumber);
  const city = cleanSingleLine(entry.city);
  const state = cleanSingleLine(entry.state);
  const zip = cleanSingleLine(entry.zip);
  const parts = [
    street,
    poBox ? `PO Box ${poBox}` : '',
    [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
  ].filter(Boolean);
  return parts.join(', ');
}

/**
 * Builds the privacy-safe, deterministic search request payload for
 * `POST /Lottery/SearchLotteries`. Never transmits income, household size, or vouchers.
 */
export function buildNycHcSearchRequestBody(boroughIds: readonly number[]): string {
  const serverBoroughs =
    boroughIds.length === 0 || boroughIds.length >= ALL_NYC_BOROUGH_IDS.length
      ? []
      : [...new Set(boroughIds)].sort((a, b) => a - b);

  return JSON.stringify({
    UnitTypes: [],
    NearbyPlaces: [],
    NearbySubways: [],
    Amenities: [],
    Applied: null,
    HPDUserId: null,
    Boroughs: serverBoroughs,
    Neighborhoods: [],
    HouseholdSize: null,
    Income: '',
    HouseholdType: RENTAL_HOUSEHOLD_TYPE,
    OwnerTypes: [],
    // Upstream API requires the misspelled key "PreferanceTypes".
    PreferanceTypes: [],
    LotteryTypes: [],
    Min: null,
    Max: null,
    RentalSubsidy: null,
  });
}

export interface BuildNycHcCandidateOptions {
  portalBaseUrl?: string;
  fetchedAt?: string;
}

/**
 * Converts a NYC Housing Connect advertisement payload (plus optional search summary row)
 * into a deterministic `RawCandidate`.
 *
 * Intentionally excludes volatile fields (`endIn`, `fetchedAt`) from `rawText` so
 * `seen_listings.content_hash` stays stable across daily runs.
 */
export function buildNycHousingConnectCandidate(
  detail: NycHcLotteryDetail,
  searchItem?: NycHcSearchItem,
  options: BuildNycHcCandidateOptions = {},
): RawCandidate {
  const lotteryId = detail.lotteryId ?? searchItem?.lotteryId;
  if (typeof lotteryId !== 'number' || !Number.isInteger(lotteryId) || lotteryId <= 0) {
    throw new Error('NYC Housing Connect lottery is missing a valid lotteryId.');
  }

  const portalBaseUrl = (options.portalBaseUrl ?? DEFAULT_NYC_HC_PORTAL_BASE_URL).replace(
    /\/+$/,
    '',
  );
  const url = `${portalBaseUrl}/details/${lotteryId}`;
  const title = (
    cleanSingleLine(detail.lotteryName) ||
    cleanSingleLine(searchItem?.lotteryName) ||
    `NYC Housing Connect Lottery #${lotteryId}`
  ).slice(0, 200);

  // Source location strictly from the building record, never paperApplicationDelivery (C/O agent).
  const primaryBuilding = detail.lotteryBuildings?.[0];
  const fallbackMarker = searchItem?.markers?.[0];

  const address =
    cleanSingleLine(primaryBuilding?.address) ||
    cleanSingleLine(fallbackMarker?.address) ||
    undefined;
  const municipality =
    normalizeNycBorough(primaryBuilding?.city) ??
    normalizeNycBorough(searchItem?.borough) ??
    normalizeNycBorough(fallbackMarker?.city);
  const state = 'NY';
  const postalCode =
    extractZip(primaryBuilding?.zip) ??
    extractZip(fallbackMarker?.zip) ??
    extractZip(searchItem?.zip);

  const deadline =
    extractDatePrefix(detail.endDate) ?? extractDatePrefix(searchItem?.lotteryEndDate);
  const neighborhood = cleanSingleLine(searchItem?.neighborhood);
  const subways = collectSubwayLines(detail, searchItem);
  const description = stripMaybeHtml(detail.lotteryDescription ?? searchItem?.lotteryDescription);

  const adContents: NycHcAdvertisementContent[] = [];
  const mailAddresses: string[] = [];
  for (const task of detail.lotteryTasks ?? []) {
    if (task.advertisementContent) {
      adContents.push(task.advertisementContent);
    }
    for (const delivery of task.paperApplicationDelivery ?? []) {
      const formatted = formatMailAddress(delivery);
      if (formatted) mailAddresses.push(formatted);
    }
  }

  const programNotes = [
    ...new Set(adContents.map((c) => stripMaybeHtml(c.affordableHousingProgram)).filter(Boolean)),
  ];
  const agencies = [
    ...new Set(
      adContents
        .flatMap((c) => c.adContentAgency ?? [])
        .map((agency) => cleanSingleLine(agency))
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b));

  const preferences = [...(detail.lotterySetAsidePreferences ?? [])]
    .filter((pref) => cleanSingleLine(pref.name).length > 0)
    .sort((a, b) => {
      const prioCmp = (a.priority ?? 999) - (b.priority ?? 999);
      if (prioCmp !== 0) return prioCmp;
      return cleanSingleLine(a.name).localeCompare(cleanSingleLine(b.name));
    });

  const unitLines = buildUnitOfferingLines(Array.isArray(detail.units) ? detail.units : []);
  const amenities = collectAmenities(detail, searchItem);

  const sections: string[] = [];

  const headerLines = [title, 'Availability: Open housing lottery'];
  if (deadline) {
    headerLines.push(`Application Deadline: ${deadline}`);
  }
  const locationParts = [
    address,
    municipality,
    [state, postalCode].filter(Boolean).join(' '),
  ].filter(Boolean);
  if (locationParts.length > 0) {
    headerLines.push(`Location: ${locationParts.join(', ')}`);
  }
  if (neighborhood) {
    headerLines.push(`Neighborhood: ${neighborhood}`);
  }
  if (subways.length > 0) {
    headerLines.push(`Nearby Subway Lines: ${subways.join(', ')}`);
  }
  sections.push(headerLines.join('\n'));

  const programLines: string[] = [];
  if (description) {
    programLines.push(description);
  }
  if (detail.isMitchelLamaLottery || searchItem?.isMitchelLamaLottery) {
    programLines.push('Program: Mitchell-Lama lottery');
  }
  for (const note of programNotes) {
    programLines.push(`Affordable Housing Program: ${note}`);
  }
  if (agencies.length > 0) {
    programLines.push(`Supervising Agencies: ${agencies.join('; ')}`);
  }
  if (programLines.length > 0) {
    sections.push(programLines.join('\n'));
  }

  if (preferences.length > 0) {
    const prefLines = ['Preferences & Set-Asides:'];
    for (const pref of preferences) {
      const name = cleanSingleLine(pref.name);
      const kind = pref.isSetAside ? 'set-aside' : 'preference';
      const alloc =
        typeof pref.requirementAllocation === 'number' &&
        Number.isFinite(pref.requirementAllocation)
          ? `${pref.requirementAllocation}% ${kind}`
          : kind;
      const agePart =
        typeof pref.minAgePreference === 'number' && Number.isFinite(pref.minAgePreference)
          ? `, minimum age ${pref.minAgePreference}`
          : '';
      prefLines.push(`- ${name} (${alloc}${agePart})`);
    }
    sections.push(prefLines.join('\n'));
  }

  if (unitLines.length > 0) {
    sections.push(['Available Units:', ...unitLines].join('\n'));
  }

  if (amenities.length > 0) {
    sections.push(`Amenities: ${amenities.join(', ')}`);
  }

  const buildingDetailLines: string[] = [];
  for (const ad of adContents) {
    const details = stripMaybeHtml(ad.projectSpecificDetails);
    if (details) {
      buildingDetailLines.push(details);
    }
    if (ad.depositsAndOrApplicationFees === false) {
      buildingDetailLines.push('Application / Deposit Fees: None');
    } else if (ad.depositsAndOrApplicationFees === true) {
      const feeText =
        ad.amount !== null && ad.amount !== undefined && String(ad.amount).trim() !== ''
          ? String(ad.amount).trim()
          : 'Yes (see listing details)';
      buildingDetailLines.push(`Application / Deposit Fees: ${feeText}`);
    }
    const devSite = cleanSingleLine(ad.developmentWebsite);
    if (devSite && !isDefaultPortalUrl(devSite, portalBaseUrl)) {
      buildingDetailLines.push(`Development Website: ${devSite}`);
    }
  }
  if (buildingDetailLines.length > 0) {
    sections.push(['Building Details:', ...buildingDetailLines].join('\n'));
  }

  const applyLines = ['How to Apply:', `Online application: ${url}`];
  const uniqueMailAddresses = [...new Set(mailAddresses)].sort((a, b) => a.localeCompare(b));
  for (const mailAddr of uniqueMailAddresses) {
    applyLines.push(`Mail-in paper application address (C/O marketing agent): ${mailAddr}`);
  }
  sections.push(applyLines.join('\n'));

  const rawText = truncateUtf8Bytes(sections.join('\n\n'));
  const listedRentHint = extractListedRentHint(detail, searchItem);

  return {
    externalId: `nyc_hc:${lotteryId}`,
    sourceType: 'nyc_housing_connect',
    url,
    title,
    rawText,
    ...(address ? { address } : {}),
    ...(municipality ? { municipality } : {}),
    state,
    ...(postalCode ? { postalCode } : {}),
    ...(listedRentHint !== undefined ? { listedRentHint } : {}),
    fetchedAt: options.fetchedAt ?? new Date().toISOString(),
  };
}

/**
 * Adapter for NYC Housing Connect's public anonymous JSON API
 * (`POST /Lottery/SearchLotteries` + `GET /Lottery/GetLotteryAdvertisement`).
 */
export class NycHousingConnectAdapter implements IngestionAdapter {
  readonly adapterType = 'nyc_housing_connect' as const;
  private readonly fetchTextFn: (
    url: string,
    options?: SafeTextFetchOptions,
  ) => Promise<SafeFetchedText>;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly nowFn: () => Date;
  private readonly defaultRequestDelayMs: number;

  constructor(options: NycHousingConnectAdapterOptions = {}) {
    this.fetchTextFn = options.fetchText ?? fetchSafeText;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.nowFn = options.now ?? (() => new Date());
    this.defaultRequestDelayMs = options.defaultRequestDelayMs ?? DEFAULT_NYC_HC_REQUEST_DELAY_MS;
  }

  async fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]> {
    const config = parseNycHcConfig(ctx.config, this.defaultRequestDelayMs);
    const targetBoroughIds =
      config.boroughIdsOverride ?? resolveNycBoroughIdsFromCriteria(ctx.criteria);

    // Non-NYC hunts make zero HTTP calls.
    if (targetBoroughIds.length === 0) {
      return [];
    }

    const searchUrl = `${config.baseUrl}/Lottery/SearchLotteries`;
    const searchResponse = await this.fetchTextFn(searchUrl, {
      method: 'POST',
      body: buildNycHcSearchRequestBody(targetBoroughIds),
      contentTypeHeader: 'application/json',
      allowedContentTypes: ['application/json', 'text/plain'],
      acceptHeader: 'application/json, text/plain;q=0.5',
      signal: ctx.signal,
    });

    const parsedSearch = JSON.parse(searchResponse.bodyText) as {
      isError?: boolean;
      message?: string;
      rentals?: unknown;
    };
    if (!parsedSearch || typeof parsedSearch !== 'object' || parsedSearch.isError === true) {
      throw new Error(
        parsedSearch?.message || 'NYC Housing Connect SearchLotteries returned an error.',
      );
    }
    if (!Array.isArray(parsedSearch.rentals)) {
      throw new Error(
        'NYC Housing Connect SearchLotteries response did not contain a rentals array.',
      );
    }

    const uniqueRentals = new Map<number, NycHcSearchItem>();
    for (const rawItem of parsedSearch.rentals) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as NycHcSearchItem;
      if (item.propertyTypeId === OWNER_PROPERTY_TYPE_ID) continue;
      if (
        typeof item.lotteryId !== 'number' ||
        !Number.isInteger(item.lotteryId) ||
        item.lotteryId <= 0
      ) {
        continue;
      }
      if (!uniqueRentals.has(item.lotteryId)) {
        uniqueRentals.set(item.lotteryId, item);
      }
    }

    const rentals = [...uniqueRentals.entries()]
      .sort(([idA], [idB]) => idA - idB)
      .slice(0, config.maxListings)
      .map(([, item]) => item);

    const candidates: RawCandidate[] = [];
    const fetchedAt = this.nowFn().toISOString();
    let lastDetailError: unknown;

    for (const item of rentals) {
      if (ctx.signal.aborted) break;
      await this.sleepFn(config.requestDelayMs, ctx.signal);
      if (ctx.signal.aborted) break;

      const lotteryId = item.lotteryId as number;
      const detailUrl = `${config.baseUrl}/Lottery/GetLotteryAdvertisement?lotteryId=${lotteryId}`;

      let detailResponse: SafeFetchedText;
      try {
        detailResponse = await this.fetchTextFn(detailUrl, {
          allowedContentTypes: ['application/json', 'text/plain'],
          acceptHeader: 'application/json, text/plain;q=0.5',
          signal: ctx.signal,
        });
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        lastDetailError = err;
        continue;
      }

      try {
        const detail = JSON.parse(detailResponse.bodyText) as NycHcLotteryDetail & {
          isError?: boolean;
          message?: string;
        };
        if (!detail || typeof detail !== 'object' || detail.isError === true) {
          lastDetailError = new Error(
            detail?.message || `NYC Housing Connect detail error for lottery ${lotteryId}.`,
          );
          continue;
        }
        if (detail.propertyTypeId === OWNER_PROPERTY_TYPE_ID) {
          continue;
        }
        candidates.push(
          buildNycHousingConnectCandidate(
            { ...detail, lotteryId: detail.lotteryId ?? lotteryId },
            item,
            {
              portalBaseUrl: config.portalBaseUrl,
              fetchedAt,
            },
          ),
        );
      } catch (err) {
        lastDetailError = err;
      }
    }

    if (!ctx.signal.aborted && rentals.length > 0 && candidates.length === 0) {
      throw lastDetailError instanceof Error
        ? lastDetailError
        : new Error('All NYC Housing Connect detail requests failed.');
    }

    return candidates;
  }
}
