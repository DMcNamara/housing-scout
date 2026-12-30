import { describe, expect, it } from 'vitest';
import {
  AddMemberRequestSchema,
  CreateHuntRequestSchema,
  compileRenderedPrompt,
  type HouseHuntMemoryDoc,
  hasMinimumHuntRole,
  type StructuredCriteria,
  serializeStructuredCriteriaForRole,
  UpdateHuntCriteriaRequestSchema,
  UpdateHuntPreferencesRequestSchema,
  UpdateMemberRequestSchema,
} from '../index.js';

const baseCriteria: StructuredCriteria = {
  jurisdictions: [{ state: 'NY', countyOrBorough: 'Nassau' }],
  maxMonthlyRent: 1650,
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
    applicantAge: 70,
    annualGrossIncomeUsd: 42750,
    vouchers: ['section_8'],
    includeWaitlistsAndLotteries: true,
  },
};

describe('RBAC helpers & income redaction', () => {
  it('enforces viewer < editor < owner hierarchy', () => {
    expect(hasMinimumHuntRole('viewer', 'viewer')).toBe(true);
    expect(hasMinimumHuntRole('viewer', 'editor')).toBe(false);
    expect(hasMinimumHuntRole('viewer', 'owner')).toBe(false);
    expect(hasMinimumHuntRole('editor', 'viewer')).toBe(true);
    expect(hasMinimumHuntRole('editor', 'editor')).toBe(true);
    expect(hasMinimumHuntRole('editor', 'owner')).toBe(false);
    expect(hasMinimumHuntRole('owner', 'viewer')).toBe(true);
    expect(hasMinimumHuntRole('owner', 'editor')).toBe(true);
    expect(hasMinimumHuntRole('owner', 'owner')).toBe(true);
  });

  it('keeps annualGrossIncomeUsd for owner and strips it for editor and viewer', () => {
    const ownerView = serializeStructuredCriteriaForRole(baseCriteria, 'owner');
    expect('annualGrossIncomeUsd' in ownerView.eligibility).toBe(true);
    expect((ownerView as StructuredCriteria).eligibility.annualGrossIncomeUsd).toBe(42750);

    const editorView = serializeStructuredCriteriaForRole(baseCriteria, 'editor');
    expect('annualGrossIncomeUsd' in editorView.eligibility).toBe(false);
    expect(JSON.stringify(editorView)).not.toContain('42750');

    const viewerView = serializeStructuredCriteriaForRole(baseCriteria, 'viewer');
    expect('annualGrossIncomeUsd' in viewerView.eligibility).toBe(false);
    expect(JSON.stringify(viewerView)).not.toContain('42750');
  });
});

describe('compileRenderedPrompt', () => {
  it('renders the 5 deterministic sections in order with rationale and empty placeholders', () => {
    const doc: HouseHuntMemoryDoc = {
      narrativeSummary: '  70-year-old renter seeking a quiet, elevator-accessible 1BR.  ',
      rules: [
        {
          ruleId: 'dis-highways',
          category: 'dislike',
          statement: 'Avoid apartments directly facing major highways.',
          updatedAt: '2026-12-29T12:00:00.000Z',
        },
        {
          ruleId: 'hard-elevator',
          category: 'hard_constraint',
          statement: 'Must have an elevator or ground-floor entrance.',
          rationale: 'Cannot safely climb stairs.',
          updatedAt: '2026-12-29T12:00:00.000Z',
        },
        {
          ruleId: 'pref-heat',
          category: 'strong_preference',
          statement: 'Heat and hot water included in rent.',
          updatedAt: '2026-12-29T12:00:00.000Z',
        },
      ],
    };

    const rendered = compileRenderedPrompt(doc);
    expect(rendered).toBe(
      [
        '## Renter Summary\n70-year-old renter seeking a quiet, elevator-accessible 1BR.',
        '## Hard Constraints\n- [hard-elevator] Must have an elevator or ground-floor entrance. — Cannot safely climb stairs.',
        '## Strong Preferences\n- [pref-heat] Heat and hot water included in rent.',
        '## Positive Soft Signals\n- None specified.',
        '## Dislikes & Penalties\n- [dis-highways] Avoid apartments directly facing major highways.',
      ].join('\n\n'),
    );
  });
});

describe('M3 API Zod schemas', () => {
  it('rejects more than 40 rules and duplicate ruleIds', () => {
    const tooManyRules = Array.from({ length: 41 }, (_, i) => ({
      ruleId: `rule-${i}`,
      category: 'soft_signal' as const,
      statement: `Preference ${i}`,
      updatedAt: '2026-12-29T12:00:00.000Z',
    }));
    expect(
      UpdateHuntPreferencesRequestSchema.safeParse({
        narrativeSummary: 'Summary',
        rules: tooManyRules,
      }).success,
    ).toBe(false);

    expect(
      UpdateHuntPreferencesRequestSchema.safeParse({
        narrativeSummary: 'Summary',
        rules: [
          {
            ruleId: 'dup-id',
            category: 'soft_signal',
            statement: 'First',
            updatedAt: '2026-12-29T12:00:00.000Z',
          },
          {
            ruleId: 'dup-id',
            category: 'dislike',
            statement: 'Second',
            updatedAt: '2026-12-29T12:00:00.000Z',
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects empty PATCH bodies for criteria and members', () => {
    expect(UpdateHuntCriteriaRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateMemberRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateMemberRequestSchema.safeParse({ digestSubscribed: false }).success).toBe(true);
    expect(AddMemberRequestSchema.safeParse({ email: 'a@b.com', role: 'owner' }).success).toBe(
      false,
    );
  });

  it('validates hunt creation defaults cleanly', () => {
    const parsed = CreateHuntRequestSchema.parse({
      name: "  Mom's Search  ",
      structuredCriteria: baseCriteria,
    });
    expect(parsed.name).toBe("Mom's Search");
    expect(parsed.freeFormGoals).toBe('');
  });
});
