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
  /** Official FY 2026 statutory Section 8 limits indexed by household size 1..8 (when seeded). */
  section8ByHouseholdSize?: ReadonlyArray<readonly [eli30: number, vli50: number, li80: number]>;
  /** Official FY 2026 HUD MTSP (LIHTC) 50% and 60% limits indexed by household size 1..8. */
  mtspByHouseholdSize: ReadonlyArray<readonly [lim50: number, lim60: number]>;
}

/**
 * Official FY 2026 HUD Income Limits & MTSP (LIHTC) Limits for Housing Scout's
 * core metros and adjacent Eastern MA / Lower Hudson NY areas.
 * Remember: statutory limits are NON-LINEAR with respect to nominal MFI (e.g.
 * Nassau-Suffolk MFI is $164,300 while 1-person 50% AMI is $57,550).
 *
 * Note: For areas designated HERA_Lim_type26 = "Special" (such as Lawrence, MA
 * and Westchester County, NY), this seed stores the regular 2026 MTSP limits
 * because HERA Special limits apply only to pre-2009 hold-harmless projects.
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
    mtspByHouseholdSize: [
      [57_550, 69_060],
      [65_750, 78_900],
      [73_950, 88_740],
      [82_150, 98_580],
      [88_750, 106_500],
      [95_300, 114_360],
      [101_900, 122_280],
      [108_450, 130_140],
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
    mtspByHouseholdSize: [
      [59_400, 71_280],
      [67_850, 81_420],
      [76_350, 91_620],
      [84_800, 101_760],
      [91_600, 109_920],
      [98_400, 118_080],
      [105_200, 126_240],
      [111_950, 134_340],
    ],
  },
  {
    hudAreaEntityId: 'METRO14460MM1120',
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
    mtspByHouseholdSize: [
      [60_000, 72_000],
      [68_600, 82_320],
      [77_150, 92_580],
      [85_700, 102_840],
      [92_600, 111_120],
      [99_450, 119_340],
      [106_300, 127_560],
      [113_150, 135_780],
    ],
  },
  {
    hudAreaEntityId: 'METRO14460MM1200',
    areaName: 'Brockton, MA HUD Metro FMR Area',
    state: 'MA',
    countiesOrMunicipalities: [
      'brockton',
      'abington',
      'avon',
      'bridgewater',
      'east bridgewater',
      'halifax',
      'hanson',
      'lakeville',
      'marion',
      'mattapoisett',
      'middleborough',
      'plympton',
      'rochester',
      'west bridgewater',
      'whitman',
    ],
    medianFamilyIncomeUsd: 127_800,
    mtspByHouseholdSize: [
      [47_150, 56_580],
      [53_900, 64_680],
      [60_650, 72_780],
      [67_350, 80_820],
      [72_750, 87_300],
      [78_150, 93_780],
      [83_550, 100_260],
      [88_950, 106_740],
    ],
  },
  {
    hudAreaEntityId: 'METRO14460MM4560',
    areaName: 'Lowell, MA HUD Metro FMR Area',
    state: 'MA',
    countiesOrMunicipalities: [
      'lowell',
      'billerica',
      'chelmsford',
      'dracut',
      'dunstable',
      'groton',
      'pepperell',
      'tewksbury',
      'tyngsborough',
      'westford',
    ],
    medianFamilyIncomeUsd: 143_000,
    mtspByHouseholdSize: [
      [50_050, 60_060],
      [57_200, 68_640],
      [64_350, 77_220],
      [71_500, 85_800],
      [77_250, 92_700],
      [82_950, 99_540],
      [88_700, 106_440],
      [94_400, 113_280],
    ],
  },
  {
    hudAreaEntityId: 'METRO14460MM4160',
    areaName: 'Lawrence, MA-NH HUD Metro FMR Area',
    state: 'MA',
    countiesOrMunicipalities: [
      'lawrence',
      'andover',
      'boxford',
      'georgetown',
      'groveland',
      'haverhill',
      'merrimac',
      'methuen',
      'north andover',
      'west newbury',
    ],
    medianFamilyIncomeUsd: 137_300,
    mtspByHouseholdSize: [
      [48_100, 57_720],
      [54_950, 65_940],
      [61_800, 74_160],
      [68_650, 82_380],
      [74_150, 88_980],
      [79_650, 95_580],
      [85_150, 102_180],
      [90_650, 108_780],
    ],
  },
  {
    hudAreaEntityId: 'METRO48325M48325',
    areaName: 'Westchester County, NY Statutory Exception Area',
    state: 'NY',
    countiesOrMunicipalities: [
      'westchester',
      'yonkers',
      'white plains',
      'new rochelle',
      'mount vernon',
    ],
    medianFamilyIncomeUsd: 164_200,
    mtspByHouseholdSize: [
      [59_400, 71_280],
      [67_850, 81_420],
      [76_350, 91_620],
      [84_800, 101_760],
      [91_600, 109_920],
      [98_400, 118_080],
      [105_200, 126_240],
      [111_950, 134_340],
    ],
  },
  {
    hudAreaEntityId: 'METRO40525M40525',
    areaName: 'Rockland, NY HUD Income Limit Area',
    state: 'NY',
    countiesOrMunicipalities: ['rockland', 'spring valley', 'nyack', 'new city', 'haverstraw'],
    medianFamilyIncomeUsd: 128_800,
    mtspByHouseholdSize: [
      [59_400, 71_280],
      [67_850, 81_420],
      [76_350, 91_620],
      [84_800, 101_760],
      [91_600, 109_920],
      [98_400, 118_080],
      [105_200, 126_240],
      [111_950, 134_340],
    ],
  },
];

function mtspBand(lim50: number, percent: number): number {
  return Math.round((lim50 * percent) / 50);
}

export function buildHudFy2026SeedRows() {
  const rows: Array<typeof hudIncomeLimits.$inferInsert> = [];
  for (const area of HUD_FY2026_AREAS) {
    if (area.section8ByHouseholdSize) {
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
      });
    }

    area.mtspByHouseholdSize.forEach(([lim50, lim60], idx) => {
      const householdSize = idx + 1;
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
          '30': mtspBand(lim50, 30),
          '40': mtspBand(lim50, 40),
          '50': lim50,
          '60': lim60,
          '70': mtspBand(lim50, 70),
          '80': mtspBand(lim50, 80),
          '100': mtspBand(lim50, 100),
          '120': mtspBand(lim50, 120),
          '130': mtspBand(lim50, 130),
        },
      });
    });
  }
  return rows;
}

/**
 * Idempotently seeds all 88 FY 2026 HUD Section 8 & MTSP/LIHTC rows.
 */
export async function seedHudFy2026(db: Database): Promise<number> {
  // Clean up legacy Boston entity ID so re-seeding leaves no stale FY 2026 rows.
  await db
    .delete(hudIncomeLimits)
    .where(
      and(
        eq(hudIncomeLimits.hudAreaEntityId, 'METRO14460M14460'),
        eq(hudIncomeLimits.fiscalYear, HUD_FY_2026),
      ),
    );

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
