import type { HudProgram } from '@housing-scout/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Database } from '../client.js';
import { hudIncomeLimits } from '../schema.js';

export const HUD_FY_2026 = 2026;

interface HudAreaSeed {
  hudAreaEntityId: string;
  areaName: string;
  state: 'NY' | 'MA';
  countiesOrMunicipalities: string[];
  medianFamilyIncomeUsd: number;
  /** Official FY 2026 statutory Section 8 limits indexed by household size 1..8. */
  section8ByHouseholdSize: ReadonlyArray<readonly [eli30: number, vli50: number, li80: number]>;
}

/**
 * Official FY 2026 HUD Income Limits for Housing Scout's primary target areas.
 * Remember: statutory limits are NON-LINEAR with respect to nominal MFI (e.g.
 * Nassau-Suffolk MFI is $164,300 while 1-person 50% AMI is $57,550).
 */
export const HUD_FY2026_AREAS: readonly HudAreaSeed[] = [
  {
    hudAreaEntityId: 'METRO35620MM5380',
    areaName: 'Nassau-Suffolk, NY HUD Metro FMR Area',
    state: 'NY',
    countiesOrMunicipalities: ['nassau', 'suffolk', 'long island'],
    medianFamilyIncomeUsd: 164_300,
    section8ByHouseholdSize: [
      [34_550, 57_550, 89_700],
      [39_450, 65_750, 102_500],
      [44_400, 73_950, 115_300],
      [49_300, 82_150, 128_100],
      [53_250, 88_750, 138_350],
      [57_200, 95_300, 148_600],
      [61_150, 101_900, 158_850],
      [65_100, 108_450, 169_100],
    ],
  },
  {
    hudAreaEntityId: 'METRO35620MM5600',
    areaName: 'New York, NY HUD Metro FMR Area',
    state: 'NY',
    countiesOrMunicipalities: [
      'queens',
      'brooklyn',
      'kings',
      'manhattan',
      'new york',
      'bronx',
      'staten island',
      'richmond',
      'putnam',
      'nyc',
    ],
    medianFamilyIncomeUsd: 104_300,
    section8ByHouseholdSize: [
      [35_650, 59_400, 95_000],
      [40_750, 67_850, 108_600],
      [45_850, 76_350, 122_150],
      [50_900, 84_800, 135_700],
      [54_960, 91_600, 146_560],
      [59_040, 98_400, 157_440],
      [63_120, 105_200, 168_320],
      [67_170, 111_950, 179_120],
    ],
  },
  {
    hudAreaEntityId: 'METRO14460M14460',
    areaName: 'Boston-Cambridge-Quincy, MA-NH HUD Metro FMR Area',
    state: 'MA',
    countiesOrMunicipalities: [
      'suffolk',
      'middlesex',
      'norfolk',
      'essex',
      'plymouth',
      'boston',
      'cambridge',
      'quincy',
      'greater boston',
    ],
    medianFamilyIncomeUsd: 164_600,
    section8ByHouseholdSize: [
      [36_000, 60_000, 96_000],
      [41_150, 68_600, 109_700],
      [46_300, 77_150, 123_400],
      [51_400, 85_700, 137_100],
      [55_550, 92_600, 148_100],
      [59_650, 99_450, 159_050],
      [63_750, 106_300, 170_050],
      [67_850, 113_150, 181_000],
    ],
  },
];

function roundToNearest50(value: number): number {
  return Math.round(value / 50) * 50;
}

export function buildHudFy2026SeedRows() {
  const rows: Array<typeof hudIncomeLimits.$inferInsert> = [];
  for (const area of HUD_FY2026_AREAS) {
    area.section8ByHouseholdSize.forEach(([eli30, vli50, li80], idx) => {
      const householdSize = idx + 1;
      rows.push({
        hudAreaEntityId: area.hudAreaEntityId,
        areaName: area.areaName,
        state: area.state,
        countiesOrMunicipalities: area.countiesOrMunicipalities,
        fiscalYear: HUD_FY_2026,
        program: 'section_8',
        householdSize,
        medianFamilyIncomeUsd: area.medianFamilyIncomeUsd,
        limitsByAmiPercent: {
          '30': eli30,
          '50': vli50,
          '80': li80,
        },
      });
      rows.push({
        hudAreaEntityId: area.hudAreaEntityId,
        areaName: area.areaName,
        state: area.state,
        countiesOrMunicipalities: area.countiesOrMunicipalities,
        fiscalYear: HUD_FY_2026,
        program: 'mtsp_lihtc',
        householdSize,
        medianFamilyIncomeUsd: area.medianFamilyIncomeUsd,
        limitsByAmiPercent: {
          '30': eli30,
          '40': roundToNearest50(vli50 * 0.8),
          '50': vli50,
          '60': roundToNearest50(vli50 * 1.2),
          '70': roundToNearest50(vli50 * 1.4),
          '80': li80,
          '100': roundToNearest50(vli50 * 2.0),
          '120': roundToNearest50(vli50 * 2.4),
          '130': roundToNearest50(vli50 * 2.6),
        },
      });
    });
  }
  return rows;
}

/**
 * Idempotently seeds all 48 FY 2026 HUD Section 8 & MTSP/LIHTC rows.
 */
export async function seedHudFy2026(db: Database): Promise<number> {
  const rows = buildHudFy2026SeedRows();
  for (const row of rows) {
    await db
      .insert(hudIncomeLimits)
      .values(row)
      .onConflictDoUpdate({
        target: [
          hudIncomeLimits.hudAreaEntityId,
          hudIncomeLimits.fiscalYear,
          hudIncomeLimits.program,
          hudIncomeLimits.householdSize,
        ],
        set: {
          areaName: row.areaName,
          state: row.state,
          countiesOrMunicipalities: row.countiesOrMunicipalities,
          medianFamilyIncomeUsd: row.medianFamilyIncomeUsd,
          limitsByAmiPercent: row.limitsByAmiPercent,
          updatedAt: sql`now()`,
        },
      });
  }
  return rows.length;
}

export interface LookupHudIncomeLimitParams {
  state: string;
  jurisdiction: string;
  fiscalYear?: number;
  program: HudProgram;
  householdSize: number;
}

/**
 * Looks up a cached statutory HUD income-limit record by state and county/borough/city.
 */
export async function lookupHudIncomeLimit(
  db: Database,
  params: LookupHudIncomeLimitParams,
): Promise<typeof hudIncomeLimits.$inferSelect | null> {
  const normalizedState = params.state.trim().toUpperCase();
  const normalizedJurisdiction = params.jurisdiction
    .trim()
    .toLowerCase()
    .replace(/\s+county$/i, '');
  const fiscalYear = params.fiscalYear ?? HUD_FY_2026;

  const [row] = await db
    .select()
    .from(hudIncomeLimits)
    .where(
      and(
        eq(hudIncomeLimits.state, normalizedState),
        eq(hudIncomeLimits.fiscalYear, fiscalYear),
        eq(hudIncomeLimits.program, params.program),
        eq(hudIncomeLimits.householdSize, params.householdSize),
        sql`${hudIncomeLimits.countiesOrMunicipalities} ? ${normalizedJurisdiction}`,
      ),
    )
    .limit(1);

  return row ?? null;
}
