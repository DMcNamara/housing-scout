import { buildHudFy2026SeedRows, type Database, lookupHudIncomeLimit } from '@housing-scout/db';
import type { HudProgram } from '@housing-scout/shared';

export interface HudLimitSnapshot {
  areaName: string;
  state: string;
  fiscalYear: number;
  program: HudProgram;
  householdSize: number;
  limitsByAmiPercent: Record<string, number>;
}

export interface HudLimitPair {
  section8: HudLimitSnapshot | null;
  mtspLihtc: HudLimitSnapshot | null;
}

const MUNICIPALITY_TO_COUNTY: Record<string, Record<string, string>> = {
  NY: {
    // Nassau County
    nassau: 'nassau',
    'great neck': 'nassau',
    mineola: 'nassau',
    westbury: 'nassau',
    'garden city': 'nassau',
    hempstead: 'nassau',
    farmingdale: 'nassau',
    'long beach': 'nassau',
    roslyn: 'nassau',
    freeport: 'nassau',
    rockville: 'nassau',
    'rockville centre': 'nassau',
    hicksville: 'nassau',
    levittown: 'nassau',
    'valley stream': 'nassau',
    lynbrook: 'nassau',
    'glen cove': 'nassau',
    'new hyde park': 'nassau',
    'floral park': 'nassau',
    // Suffolk County
    suffolk: 'suffolk',
    'bay shore': 'suffolk',
    'central islip': 'suffolk',
    hauppauge: 'suffolk',
    huntington: 'suffolk',
    'huntington station': 'suffolk',
    islip: 'suffolk',
    babylon: 'suffolk',
    patchogue: 'suffolk',
    riverhead: 'suffolk',
    smithtown: 'suffolk',
    brentwood: 'suffolk',
    lindenhurst: 'suffolk',
    amityville: 'suffolk',
    copiague: 'suffolk',
    medford: 'suffolk',
    coram: 'suffolk',
    commack: 'suffolk',
    ronkonkoma: 'suffolk',
    // NYC Metro
    queens: 'queens',
    astoria: 'queens',
    flushing: 'queens',
    jamaica: 'queens',
    'long island city': 'queens',
    'forest hills': 'queens',
    'jackson heights': 'queens',
    sunnyside: 'queens',
    brooklyn: 'brooklyn',
    kings: 'brooklyn',
    williamsburg: 'brooklyn',
    flatbush: 'brooklyn',
    'park slope': 'brooklyn',
    'crown heights': 'brooklyn',
    'bay ridge': 'brooklyn',
    'downtown brooklyn': 'brooklyn',
    manhattan: 'manhattan',
    bronx: 'bronx',
    'staten island': 'staten island',
    nyc: 'nyc',
    'new york': 'new york',
    'new york city': 'nyc',
    // Lower Hudson NY
    westchester: 'westchester',
    yonkers: 'westchester',
    'white plains': 'westchester',
    'new rochelle': 'westchester',
    'mount vernon': 'westchester',
    rockland: 'rockland',
    'spring valley': 'rockland',
    nyack: 'rockland',
    'new city': 'rockland',
    haverstraw: 'rockland',
  },
  MA: {
    'greater boston': 'greater boston',
    boston: 'boston',
    cambridge: 'cambridge',
    quincy: 'quincy',
    // Suffolk County (Boston-Cambridge-Quincy HUD Metro FMR Area)
    suffolk: 'suffolk',
    chelsea: 'suffolk',
    revere: 'suffolk',
    winthrop: 'suffolk',
    // Middlesex County (Boston-Cambridge-Quincy HUD Metro FMR Area)
    middlesex: 'middlesex',
    somerville: 'middlesex',
    medford: 'middlesex',
    malden: 'middlesex',
    newton: 'middlesex',
    waltham: 'middlesex',
    framingham: 'middlesex',
    everett: 'middlesex',
    stoneham: 'middlesex',
    watertown: 'middlesex',
    arlington: 'middlesex',
    belmont: 'middlesex',
    woburn: 'middlesex',
    burlington: 'middlesex',
    lexington: 'middlesex',
    melrose: 'middlesex',
    wakefield: 'middlesex',
    reading: 'middlesex',
    winchester: 'middlesex',
    natick: 'middlesex',
    concord: 'middlesex',
    bedford: 'middlesex',
    marlborough: 'middlesex',
    // Norfolk County (Boston-Cambridge-Quincy HUD Metro FMR Area)
    norfolk: 'norfolk',
    brookline: 'norfolk',
    weymouth: 'norfolk',
    braintree: 'norfolk',
    milton: 'norfolk',
    dedham: 'norfolk',
    needham: 'norfolk',
    norwood: 'norfolk',
    randolph: 'norfolk',
    canton: 'norfolk',
    stoughton: 'norfolk',
    wellesley: 'norfolk',
    holbrook: 'norfolk',
    medfield: 'norfolk',
    walpole: 'norfolk',
    westwood: 'norfolk',
    // Essex County (Boston-Cambridge-Quincy HUD Metro FMR Area)
    essex: 'essex',
    lynn: 'essex',
    salem: 'essex',
    peabody: 'essex',
    beverly: 'essex',
    saugus: 'essex',
    swampscott: 'essex',
    marblehead: 'essex',
    danvers: 'essex',
    gloucester: 'essex',
    newburyport: 'essex',
    // Plymouth County (Boston-Cambridge-Quincy HUD Metro FMR Area)
    plymouth: 'plymouth',
    hingham: 'plymouth',
    hull: 'plymouth',
    marshfield: 'plymouth',
    norwell: 'plymouth',
    scituate: 'plymouth',
    rockland: 'plymouth',
    hanover: 'plymouth',
    pembroke: 'plymouth',
    // Separate town-level HUD Metro FMR Areas (must not remap to parent counties)
    lowell: 'lowell',
    billerica: 'billerica',
    chelmsford: 'chelmsford',
    tewksbury: 'tewksbury',
    brockton: 'brockton',
    abington: 'abington',
    bridgewater: 'bridgewater',
    middleborough: 'middleborough',
    whitman: 'whitman',
    lawrence: 'lawrence',
    andover: 'andover',
    haverhill: 'haverhill',
    methuen: 'methuen',
    'north andover': 'north andover',
  },
};

function normalizePlace(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+county$/i, '')
    .replace(/\s+borough$/i, '')
    .replace(/\s+/g, ' ');
}

/**
 * Resolves a known municipality, borough, or county name into its normalized
 * county/HUD alias within `state` (distinguishing Suffolk, NY vs Suffolk, MA).
 */
export function resolveCountyAlias(state: string, municipalityOrCounty: string): string | null {
  const normalizedState = state.trim().toUpperCase();
  const normalizedPlace = normalizePlace(municipalityOrCounty);
  const table = MUNICIPALITY_TO_COUNTY[normalizedState];
  if (!table || !normalizedPlace) {
    return null;
  }
  return table[normalizedPlace] ?? null;
}

const NYC_BOROUGHS = ['manhattan', 'brooklyn', 'queens', 'bronx', 'staten island'];

/** Broad or town-level aliases mapped to the counties they cover (or belong to). */
const AREA_TO_COUNTIES: Record<string, Record<string, readonly string[]>> = {
  NY: {
    'long island': ['nassau', 'suffolk'],
    nyc: NYC_BOROUGHS,
    'new york': NYC_BOROUGHS,
  },
  MA: {
    'greater boston': [
      'suffolk',
      'boston',
      'middlesex',
      'cambridge',
      'lowell',
      'norfolk',
      'quincy',
      'essex',
      'lawrence',
      'haverhill',
      'plymouth',
      'brockton',
    ],
    suffolk: ['suffolk', 'boston'],
    middlesex: ['middlesex', 'cambridge', 'lowell'],
    norfolk: ['norfolk', 'quincy'],
    essex: ['essex', 'lawrence', 'haverhill'],
    plymouth: ['plymouth', 'brockton'],
  },
};

/**
 * Expands a county, borough, town, or broad area name (e.g. `Long Island`, `NYC`) into the
 * set of counties it covers. With `knownOnly`, returns `null` for unrecognized names.
 */
export function expandJurisdictionArea(
  state: string,
  name: string,
  options: { knownOnly?: boolean } = {},
): Set<string> | null {
  const normalizedState = state.trim().toUpperCase();
  const normalizedName = normalizePlace(name);
  const alias = resolveCountyAlias(normalizedState, normalizedName);
  const area = alias ?? normalizedName;
  const counties = AREA_TO_COUNTIES[normalizedState]?.[area];
  if (counties) {
    return new Set(counties);
  }
  return alias || !options.knownOnly ? new Set([area]) : null;
}

/** Recognized place names per state, longest first so `huntington station` beats `huntington`. */
export function getKnownPlaceNames(state: 'NY' | 'MA'): string[] {
  return Object.keys(MUNICIPALITY_TO_COUNTY[state] ?? {}).sort((a, b) => b.length - a.length);
}

const STATIC_SEED_ROWS = buildHudFy2026SeedRows();

function findStaticRow(
  state: string,
  jurisdiction: string,
  program: HudProgram,
  householdSize: number,
): HudLimitSnapshot | null {
  const normState = state.trim().toUpperCase();
  const normJurisdiction = normalizePlace(jurisdiction);
  const match = STATIC_SEED_ROWS.find(
    (row) =>
      row.state === normState &&
      row.program === program &&
      row.householdSize === householdSize &&
      row.countiesOrMunicipalities.includes(normJurisdiction),
  );
  if (!match) {
    return null;
  }
  return {
    areaName: match.areaName,
    state: match.state,
    fiscalYear: match.fiscalYear,
    program: match.program,
    householdSize: match.householdSize,
    limitsByAmiPercent: match.limitsByAmiPercent,
  };
}

function getCandidateJurisdictions(
  state: string,
  countyOrBorough?: string | null,
  municipality?: string | null,
): string[] {
  // Emit municipality before county so New England town-level HUD FMR areas
  // (e.g., Lowell, Brockton, Lawrence) take precedence over parent counties.
  const candidates: string[] = [];
  if (municipality?.trim()) {
    const norm = normalizePlace(municipality);
    candidates.push(norm);
    const alias = resolveCountyAlias(state, norm);
    if (alias && alias !== norm) candidates.push(alias);
  }
  if (countyOrBorough?.trim()) {
    const norm = normalizePlace(countyOrBorough);
    candidates.push(norm);
    const alias = resolveCountyAlias(state, norm);
    if (alias && alias !== norm) candidates.push(alias);
  }
  return [...new Set(candidates)];
}

/**
 * Pure in-memory FY 2026 HUD lookup backed by the exact same static seed
 * rows persisted in PostgreSQL (`hud_income_limits`).
 */
export function resolveStaticHudLimitsForLocation(params: {
  state?: string | null;
  countyOrBorough?: string | null;
  municipality?: string | null;
  householdSize: number;
}): HudLimitPair {
  const state = params.state?.trim().toUpperCase();
  if (!state) {
    return { section8: null, mtspLihtc: null };
  }
  const candidates = getCandidateJurisdictions(state, params.countyOrBorough, params.municipality);

  for (const candidate of candidates) {
    const section8 = findStaticRow(state, candidate, 'section_8', params.householdSize);
    const mtspLihtc = findStaticRow(state, candidate, 'mtsp_lihtc', params.householdSize);
    if (section8 || mtspLihtc) {
      return { section8, mtspLihtc };
    }
  }

  return { section8: null, mtspLihtc: null };
}

/**
 * Queries PostgreSQL `hud_income_limits` for both Section 8 and MTSP/LIHTC limits.
 */
export async function loadHudLimitsForLocation(
  db: Database,
  params: {
    state?: string | null;
    countyOrBorough?: string | null;
    municipality?: string | null;
    householdSize: number;
  },
): Promise<HudLimitPair> {
  const state = params.state?.trim().toUpperCase();
  if (!state) {
    return { section8: null, mtspLihtc: null };
  }
  const candidates = getCandidateJurisdictions(state, params.countyOrBorough, params.municipality);

  for (const candidate of candidates) {
    const [section8Row, mtspRow] = await Promise.all([
      lookupHudIncomeLimit(db, {
        state,
        jurisdiction: candidate,
        program: 'section_8',
        householdSize: params.householdSize,
      }),
      lookupHudIncomeLimit(db, {
        state,
        jurisdiction: candidate,
        program: 'mtsp_lihtc',
        householdSize: params.householdSize,
      }),
    ]);

    if (section8Row || mtspRow) {
      return {
        section8: section8Row
          ? {
              areaName: section8Row.areaName,
              state: section8Row.state,
              fiscalYear: section8Row.fiscalYear,
              program: section8Row.program,
              householdSize: section8Row.householdSize,
              limitsByAmiPercent: section8Row.limitsByAmiPercent,
            }
          : null,
        mtspLihtc: mtspRow
          ? {
              areaName: mtspRow.areaName,
              state: mtspRow.state,
              fiscalYear: mtspRow.fiscalYear,
              program: mtspRow.program,
              householdSize: mtspRow.householdSize,
              limitsByAmiPercent: mtspRow.limitsByAmiPercent,
            }
          : null,
      };
    }
  }

  return { section8: null, mtspLihtc: null };
}
