import {
  compileRenderedPrompt,
  MAX_MEMORY_RULES,
  type StructuredCriteria,
} from '@housing-scout/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { GenerateStructuredObjectOptions, StructuredObjectRunner } from '../llm/client.js';
import { shouldRecordLlmTelemetryIo } from '../llm/config.js';
import {
  buildPreferencesSynthesisPrompt,
  type SynthesizedPreferencesOutput,
  SynthesizedPreferencesOutputSchema,
  synthesizePreferences,
} from '../llm/synthesize-preferences.js';

const sampleCriteriaWithIncome: StructuredCriteria = {
  jurisdictions: [{ state: 'NY', countyOrBorough: 'Nassau' }],
  maxMonthlyRent: 1600,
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

const emptyUsage = {
  inputTokens: 100,
  inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
  outputTokens: 80,
  outputTokenDetails: { textTokens: 80, reasoningTokens: 0 },
  totalTokens: 180,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('synthesizePreferences (M3 privacy boundary & AI SDK v7 contract)', () => {
  it('defaults OTEL_RECORD_LLM_IO recording to false unless explicitly enabled', () => {
    vi.stubEnv('OTEL_RECORD_LLM_IO', '');
    expect(shouldRecordLlmTelemetryIo()).toBe(false);
    vi.stubEnv('OTEL_RECORD_LLM_IO', 'false');
    expect(shouldRecordLlmTelemetryIo()).toBe(false);
    vi.stubEnv('OTEL_RECORD_LLM_IO', 'true');
    expect(shouldRecordLlmTelemetryIo()).toBe(true);
  });

  it('strips annualGrossIncomeUsd from prompt payload and isolates freeFormGoals in delimiter tags', () => {
    const { instructions, prompt } = buildPreferencesSynthesisPrompt(
      sampleCriteriaWithIncome,
      'Quiet street near grocery store and LIRR.',
    );

    expect(instructions).not.toContain('annualGrossIncomeUsd');
    expect(instructions).not.toContain('42750');
    expect(prompt).not.toContain('annualGrossIncomeUsd');
    expect(prompt).not.toContain('42750');
    expect(prompt).toContain(
      '<renter_goals>\nQuiet street near grocery store and LIRR.\n</renter_goals>',
    );
    expect(instructions).toContain('<renter_goals>');
  });

  it('invokes runner with gemini-helium, privacy-safe telemetry defaults, and deduplicates ruleIds', async () => {
    vi.stubEnv('LLM_MODEL_REASONING', '');
    vi.stubEnv('OTEL_RECORD_LLM_IO', 'false');

    const captured: Array<GenerateStructuredObjectOptions<z.ZodType>> = [];
    const mockOutput: SynthesizedPreferencesOutput = {
      narrativeSummary: '70-year-old renter looking for a quiet, step-free 1BR in Nassau County.',
      rules: [
        {
          ruleId: 'Hard Elevator',
          category: 'hard_constraint',
          statement: 'Must have an elevator or ground-floor unit.',
          rationale: 'Avoiding stairs.',
        },
        {
          ruleId: 'hard-elevator',
          category: 'strong_preference',
          statement: 'Heat and hot water included.',
        },
      ],
    };

    const mockRunner: StructuredObjectRunner = async (options) => {
      captured.push(options as GenerateStructuredObjectOptions<z.ZodType>);
      return {
        object: mockOutput as z.output<typeof options.schema>,
        usage: emptyUsage,
      };
    };

    const fixedNow = new Date('2026-12-29T18:00:00.000Z');
    const result = await synthesizePreferences(
      {
        structuredCriteria: sampleCriteriaWithIncome,
        freeFormGoals: 'Heat included and quiet block.',
      },
      { runner: mockRunner, now: () => fixedNow },
    );

    expect(captured).toHaveLength(1);
    const call = captured[0];
    expect(call?.modelId).toBe('gemini-helium');
    expect(call?.functionId).toBe('synthesize-preferences');
    expect(call?.reasoning).toBe('medium');
    expect(call?.prompt).not.toContain('annualGrossIncomeUsd');
    expect(call?.prompt).not.toContain('42750');
    expect(call?.recordInputs).toBeUndefined();
    expect(call?.recordOutputs).toBeUndefined();

    expect(result.preferencesDoc.rules).toHaveLength(2);
    expect(result.preferencesDoc.rules[0]?.ruleId).toBe('hard-elevator');
    expect(result.preferencesDoc.rules[1]?.ruleId).toBe('hard-elevator-2');
    expect(result.preferencesDoc.rules[0]?.updatedAt).toBe('2026-12-29T18:00:00.000Z');
    expect(result.renderedPrompt).toBe(compileRenderedPrompt(result.preferencesDoc));
  });

  it('caps synthesized rules at MAX_MEMORY_RULES (40) and respects LLM_MODEL_REASONING override', async () => {
    vi.stubEnv('LLM_MODEL_REASONING', 'custom-reasoning-model');

    let seenModelId = '';
    const manyRules: SynthesizedPreferencesOutput = {
      narrativeSummary: 'Quiet 1BR search.',
      rules: Array.from({ length: 45 }, (_, i) => ({
        ruleId: `rule-${i + 1}`,
        category: 'soft_signal',
        statement: `Preference ${i + 1}`,
      })),
    };

    const mockRunner: StructuredObjectRunner = async (options) => {
      seenModelId = options.modelId;
      return {
        object: manyRules as z.output<typeof options.schema>,
        usage: emptyUsage,
      };
    };

    const result = await synthesizePreferences(
      {
        structuredCriteria: sampleCriteriaWithIncome,
        freeFormGoals: '',
      },
      { runner: mockRunner },
    );

    expect(seenModelId).toBe('custom-reasoning-model');
    expect(result.preferencesDoc.rules).toHaveLength(MAX_MEMORY_RULES);
  });

  it('omits large JSON Schema length and array bounds that exceed Gemini serving limits', () => {
    const jsonSchema = JSON.stringify(z.toJSONSchema(SynthesizedPreferencesOutputSchema));
    expect(jsonSchema).not.toContain('"maxLength"');
    expect(jsonSchema).not.toContain('"minLength"');
    expect(jsonSchema).not.toContain('"maxItems"');
  });
});
