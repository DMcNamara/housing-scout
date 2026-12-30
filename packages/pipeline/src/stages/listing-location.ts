import type { ListingLocationHint } from './hard-filter.js';
import { expandJurisdictionArea, getKnownPlaceNames } from './hud-resolver.js';

type SupportedState = 'NY' | 'MA';

const STATE_PATTERNS: Record<SupportedState, string> = {
  NY: '(?:NY|N\\.Y\\.|New York)',
  MA: '(?:MA|Mass\\.|Massachusetts)',
};

// Counties spanning several HUD income areas: naming only the county is not enough.
const AMBIGUOUS_COUNTY_ONLY: Record<SupportedState, ReadonlySet<string>> = {
  NY: new Set(),
  MA: new Set(['suffolk', 'middlesex', 'norfolk', 'essex', 'plymouth', 'greater boston']),
};

/** ZIP prefixes that fall inside a single county (mixed prefixes such as 110 and 117 are omitted). */
const NY_ZIP_PREFIX_TO_COUNTY: Record<string, string> = {
  '100': 'Manhattan',
  '101': 'Manhattan',
  '102': 'Manhattan',
  '103': 'Staten Island',
  '104': 'Bronx',
  '111': 'Queens',
  '112': 'Brooklyn',
  '113': 'Queens',
  '114': 'Queens',
  '115': 'Nassau',
  '116': 'Queens',
  '118': 'Nassau',
  '119': 'Suffolk',
};

interface LocationMatch {
  state: SupportedState;
  place: string;
  normalized: string;
  isTown: boolean;
  isBroad: boolean;
  counties: string;
}

function countiesKey(state: SupportedState, place: string): string {
  return [...(expandJurisdictionArea(state, place) ?? [])].sort().join('|');
}

function titleCase(value: string): string {
  return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

const BROAD_AREA_NAMES: Record<SupportedState, ReadonlySet<string>> = {
  NY: new Set(['nyc', 'new york', 'new york city', 'long island']),
  MA: new Set(['greater boston']),
};

const COUNTY_OR_BOROUGH_NAMES: Record<SupportedState, ReadonlySet<string>> = {
  NY: new Set([
    'nassau',
    'suffolk',
    'queens',
    'brooklyn',
    'kings',
    'manhattan',
    'bronx',
    'staten island',
    'westchester',
    'rockland',
  ]),
  MA: new Set(['suffolk', 'middlesex', 'norfolk', 'essex', 'plymouth']),
};

const STREET_OR_TRANSIT_SUFFIX_RE =
  /^\s+(?:st|street|ave|avenue|rd|road|blvd|boulevard|tpke|turnpike|hwy|highway|pkwy|parkway|ln|lane|dr|drive|pl|place|way|ct|court|plaza|sq|square|line|train|subway|expressway|expy|bridge|tunnel|mall)\b/i;

const COMMUTER_PREFIX_RE =
  /\b(?:commute|ride|minutes?|mins?|close|easy\s+access)\s+to\s+$|\b(?:to|from|toward|towards|into|near)\s+$/i;

function mentionsOtherCounty(text: string, chosen: LocationMatch): boolean {
  const names = getKnownPlaceNames(chosen.state)
    .filter(
      (name) =>
        !AMBIGUOUS_COUNTY_ONLY[chosen.state].has(name) && !BROAD_AREA_NAMES[chosen.state].has(name),
    )
    .map((name) => name.replace(/ /g, '\\s+'));
  const mentionRe = new RegExp(`(?<!\\bnew\\s)\\b(${names.join('|')})\\b`, 'gi');
  for (const match of text.matchAll(mentionRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (STREET_OR_TRANSIT_SUFFIX_RE.test(text.slice(end))) {
      continue;
    }
    const prefix = text.slice(Math.max(0, start - 32), start);
    if (COMMUTER_PREFIX_RE.test(prefix)) {
      continue;
    }
    const counties = countiesKey(chosen.state, match[1] ?? '');
    if (counties !== chosen.counties) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the listing's own location from text such as `Astoria, NY 11102`.
 *
 * Only state-qualified places and unambiguous ZIP codes count, and every match must agree.
 * Returns `null` when unsure: a wrong county applies the wrong income limits and can
 * reject an eligible home, while an unknown one only adds a question for the landlord.
 */
export function detectListingLocation(text: string): ListingLocationHint | null {
  const matches: LocationMatch[] = [];

  for (const state of ['NY', 'MA'] as const) {
    const names = getKnownPlaceNames(state).map((name) => name.replace(/ /g, '\\s+'));
    const placeRe = new RegExp(
      `(?<!\\bnew\\s)\\b(${names.join('|')})(?:\\s+county)?\\s*,?\\s+${STATE_PATTERNS[state]}(?![a-z])`,
      'gi',
    );
    for (const match of text.matchAll(placeRe)) {
      const place = (match[1] ?? '').replace(/\s+/g, ' ');
      const normalized = place.toLowerCase();
      if (AMBIGUOUS_COUNTY_ONLY[state].has(normalized)) continue;
      const counties = countiesKey(state, place);
      const isBroad = BROAD_AREA_NAMES[state].has(normalized);
      const isTown = !COUNTY_OR_BOROUGH_NAMES[state].has(normalized) && !isBroad;
      matches.push({ state, place, normalized, isTown, isBroad, counties });
    }
  }

  for (const match of text.matchAll(/\b(?:NY|N\.Y\.|New York)\s*,?\s+(\d{5})(?:-\d{4})?\b/gi)) {
    const county = NY_ZIP_PREFIX_TO_COUNTY[(match[1] ?? '').slice(0, 3)];
    if (county) {
      matches.push({
        state: 'NY',
        place: county,
        normalized: county.toLowerCase(),
        isTown: false,
        isBroad: false,
        counties: countiesKey('NY', county),
      });
    }
  }

  // `New York, NY` is a postal label for any borough, so a more specific match wins.
  const specific = matches.filter((match) => !match.isBroad);
  const candidates = specific.length > 0 ? specific : matches;
  const first = candidates[0];
  if (!first || candidates.some((m) => m.state !== first.state || m.counties !== first.counties)) {
    return null;
  }

  // Another county named anywhere (e.g. a leasing office address) makes the match unreliable.
  if (specific.length > 0 && mentionsOtherCounty(text, first)) {
    return null;
  }

  const towns = [...new Set(candidates.filter((m) => m.isTown).map((m) => m.place.toLowerCase()))];
  if (towns.length === 1) {
    const town = candidates.find((match) => match.isTown) ?? first;
    return { state: town.state, municipality: town.place };
  }
  if (towns.length > 1) {
    // MA income areas follow towns, not counties, so two towns there are inconclusive.
    return first.state === 'MA'
      ? null
      : { state: first.state, countyOrBorough: titleCase(first.counties) };
  }
  return { state: first.state, countyOrBorough: first.place };
}
