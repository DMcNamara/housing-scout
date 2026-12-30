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
  },
  MA: {
    'greater boston': 'greater boston',
    boston: 'boston',
    cambridge: 'cambridge',
    quincy: 'quincy',
    somerville: 'middlesex',
    medford: 'middlesex',
    malden: 'middlesex',
    newton: 'middlesex',
    waltham: 'middlesex',
    lowell: 'middlesex',
    framingham: 'middlesex',
    brookline: 'norfolk',
    weymouth: 'norfolk',
    braintree: 'norfolk',
    suffolk: 'suffolk',
    middlesex: 'middlesex',
    norfolk: 'norfolk',
    essex: 'essex',
    lynn: 'essex',
    salem: 'essex',
    plymouth: 'plymouth',
    brockton: 'plymouth',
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
  const candidates: string[] = [];
  if (countyOrBorough?.trim()) {
    const norm = normalizePlace(countyOrBorough);
    candidates.push(norm);
    const alias = resolveCountyAlias(state, norm);
    if (alias && alias !== norm) candidates.push(alias);
  }
  if (municipality?.trim()) {
    const norm = normalizePlace(municipality);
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
  let section8: HudLimitSnapshot | null = null;
  let mtspLihtc: HudLimitSnapshot | null = null;

  for (const candidate of candidates) {
    if (!section8) {
      section8 = findStaticRow(state, candidate, 'section_8', params.householdSize);
    }
    if (!mtspLihtc) {
      mtspLihtc = findStaticRow(state, candidate, 'mtsp_lihtc', params.householdSize);
    }
    if (section8 && mtspLihtc) break;
  }

  return { section8, mtspLihtc };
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
  let section8: HudLimitSnapshot | null = null;
  let mtspLihtc: HudLimitSnapshot | null = null;

  for (const candidate of candidates) {
    if (!section8) {
      const row = await lookupHudIncomeLimit(db, {
        state,
        jurisdiction: candidate,
        program: 'section_8',
        householdSize: params.householdSize,
      });
      if (row) {
        section8 = {
          areaName: row.areaName,
          state: row.state,
          fiscalYear: row.fiscalYear,
          program: row.program,
          householdSize: row.householdSize,
          limitsByAmiPercent: row.limitsByAmiPercent,
        };
      }
    }
    if (!mtspLihtc) {
      const row = await lookupHudIncomeLimit(db, {
        state,
        jurisdiction: candidate,
        program: 'mtsp_lihtc',
        householdSize: params.householdSize,
      });
      if (row) {
        mtspLihtc = {
          areaName: row.areaName,
          state: row.state,
          fiscalYear: row.fiscalYear,
          program: row.program,
          householdSize: row.householdSize,
          limitsByAmiPercent: row.limitsByAmiPercent,
        };
      }
    }
    if (section8 && mtspLihtc) break;
  }

  return { section8, mtspLihtc };
}
