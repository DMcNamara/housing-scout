import { createHash } from 'node:crypto';
import type { ExtractedFeatures } from '@housing-scout/shared';
import type { RawCandidate } from '../adapters/types.js';

const TRACKING_QUERY_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid']);

const USPS_SUFFIX_MAP: Record<string, string> = {
  street: 'st',
  str: 'st',
  avenue: 'ave',
  av: 'ave',
  road: 'rd',
  boulevard: 'blvd',
  boul: 'blvd',
  drive: 'dr',
  lane: 'ln',
  court: 'ct',
  place: 'pl',
  terrace: 'ter',
  parkway: 'pkwy',
  highway: 'hwy',
  turnpike: 'tpke',
  circle: 'cir',
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  northeast: 'ne',
  northwest: 'nw',
  southeast: 'se',
  southwest: 'sw',
};

const OPEN_AVAILABILITY_TYPES = new Set(['immediate', 'upcoming_date', 'open_waitlist', 'lottery']);

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Strips URL hash fragments and tracking query params (`utm_*`, `fbclid`, etc.),
 * sorting remaining parameters deterministically for deduplication.
 */
export function canonicalizeUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = '';
  const keysToDelete: string[] = [];
  url.searchParams.forEach((_val, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.toString();
}

/**
 * Normalizes a unit/apartment designator (e.g. `'Apt. 4-B'` -> `'4b'`).
 */
export function normalizeUnitNumber(unit?: string | null): string | null {
  if (!unit) return null;
  const cleaned = unit
    .trim()
    .toLowerCase()
    .replace(/^(?:apt\.?|apartment|unit|suite|ste\.?|bldg\.?|building|ph|fl\.?|floor|#)\s*/i, '')
    .replace(/[^a-z0-9]+/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Splits off an inline unit/apt designator if present and applies USPS street
 * suffix & directional abbreviations.
 */
export function normalizeStreetAddress(address: string): {
  street: string;
  inlineUnit: string | null;
} {
  let working = address.trim();
  let inlineUnit: string | null = null;

  const inlineMatch =
    /(?:,\s*|\s+)(?:apt\.?|apartment|unit|suite|ste\.?|#)\s*([a-z0-9][a-z0-9-]*)\s*$/i.exec(
      working,
    );
  if (inlineMatch) {
    inlineUnit = normalizeUnitNumber(inlineMatch[1]);
    working = working.slice(0, inlineMatch.index).trim();
  }

  const tokens = working
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/[^a-z0-9\s-]/g, '')
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => USPS_SUFFIX_MAP[token] ?? token);

  return {
    street: tokens.join(' '),
    inlineUnit,
  };
}

/**
 * Computes `canonical_address_hash` (SHA-256) including the normalized unit number
 * so distinct apartments in one building never collapse into a single triage card.
 * Prefers 5-digit `postalCode`, falling back to `municipality + state`.
 * Returns `null` if street address or location anchor is undisclosed.
 */
export function computeCanonicalAddressHash(
  candidate: Pick<RawCandidate, 'address' | 'unitNumber' | 'postalCode' | 'municipality' | 'state'>,
): string | null {
  if (!candidate.address?.trim()) {
    return null;
  }

  const { street, inlineUnit } = normalizeStreetAddress(candidate.address);
  if (!street) {
    return null;
  }

  const unit = normalizeUnitNumber(candidate.unitNumber) ?? inlineUnit ?? '';

  let locationAnchor: string | null = null;
  const zipMatch = candidate.postalCode
    ? /^\s*(\d{5})(?:-\d{4})?\s*$/.exec(candidate.postalCode)
    : null;
  if (zipMatch?.[1]) {
    locationAnchor = zipMatch[1];
  } else if (candidate.municipality?.trim() && candidate.state?.trim()) {
    const muni = candidate.municipality.trim().toLowerCase().replace(/\s+/g, ' ');
    const st = candidate.state.trim().toUpperCase();
    locationAnchor = `${muni}|${st}`;
  }

  if (!locationAnchor) {
    return null;
  }

  return sha256Hex(`${street}|${unit}|${locationAnchor}`);
}

/**
 * Strips volatile tracking params, crawl/update timestamps, and whitespace jitter
 * before hashing listing text for change detection.
 */
export function normalizeBodyForContentHash(rawText: string): string {
  const withoutUrlsTracking = rawText.replace(/https?:\/\/[^\s<>)"']+/gi, (match) => {
    try {
      return canonicalizeUrl(match);
    } catch {
      return match;
    }
  });

  return withoutUrlsTracking
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})\b/gi, '')
    .replace(
      /\b(?:last\s+updated|updated\s+on|page\s+generated|fetched\s+at)\s*:?\s*(?:[a-z]+\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?(?:\s+[a-z]{2,4})?)?/gi,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Computes `content_hash` (SHA-256) of `(listedRentHint ?? '', title, normalizedBodyText)`.
 */
export function computeContentHash(
  candidate: Pick<RawCandidate, 'listedRentHint' | 'title' | 'rawText'>,
): string {
  const rentPart = candidate.listedRentHint !== undefined ? String(candidate.listedRentHint) : '';
  const titlePart = candidate.title.replace(/\s+/g, ' ').trim().toLowerCase();
  const bodyPart = normalizeBodyForContentHash(candidate.rawText);
  return sha256Hex(`${rentPart}\n${titlePart}\n${bodyPart}`);
}

function getLowestMonthlyRent(features: ExtractedFeatures): number | null {
  let lowest: number | null = null;
  for (const offering of features.unitOfferings) {
    const rent = offering.monthlyRent.value;
    if (typeof rent === 'number' && Number.isFinite(rent) && rent > 0) {
      if (lowest === null || rent < lowest) {
        lowest = rent;
      }
    }
  }
  return lowest;
}

/**
 * Returns `true` when a re-evaluated listing warrants re-notifying subscribers
 * (`notified_at = NULL`):
 * - Rent decreased by at least `$50`, OR
 * - Availability transitioned from `'closed'` (either in stored features or prior
 *   `seen_listings` hard-filter rejection) to open/waitlist/lottery.
 */
export function shouldResetNotifiedAt(
  previousFeatures: ExtractedFeatures,
  nextFeatures: ExtractedFeatures,
  options: { wasPreviouslyClosed?: boolean } = {},
): boolean {
  const prevRent = getLowestMonthlyRent(previousFeatures);
  const nextRent = getLowestMonthlyRent(nextFeatures);
  if (prevRent !== null && nextRent !== null && prevRent - nextRent >= 50) {
    return true;
  }

  const prevStatus = previousFeatures.availability.type.value;
  const nextStatus = nextFeatures.availability.type.value;
  if (
    (prevStatus === 'closed' || options.wasPreviouslyClosed === true) &&
    nextStatus !== null &&
    OPEN_AVAILABILITY_TYPES.has(nextStatus)
  ) {
    return true;
  }

  return false;
}
