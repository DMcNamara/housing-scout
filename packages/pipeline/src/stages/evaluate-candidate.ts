import type {
  ExtractedFeatures,
  HardFilterRuleCode,
  JudgeEvaluation,
  StructuredCriteria,
} from '@housing-scout/shared';
import type { StructuredObjectRunner } from '../llm/client.js';
import { estimateLlmCostUsd, isMonthlyBudgetExceeded, LlmBudgetExceededError } from './budget.js';
import {
  evaluateHardFilters,
  type HardFilterResult,
  type ListingLocationHint,
} from './hard-filter.js';
import type { HudLimitPair } from './hud-resolver.js';
import { extractListingFeatures } from './stage1-extract.js';
import { judgeListing } from './stage2-judge.js';

export interface EvaluateCandidateInput {
  criteria: StructuredCriteria;
  renderedPrompt: string;
  timezone: string;
  now?: Date;
  title?: string;
  url?: string;
  rawText: string;
  location?: ListingLocationHint;
  hudLimits?: HudLimitPair;
  forcePersist?: boolean;
  budgetStatus?: {
    spentUsd: number;
    budgetUsd: number;
  };
}

export interface PipelineTokenTotals {
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  byStage: {
    stage1?: {
      modelId: string;
      inputTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
    };
    stage2?: {
      modelId: string;
      inputTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
    };
  };
}

export type EvaluateCandidateResult =
  | {
      disposition: 'rejected_hard_filter';
      extractedFeatures: ExtractedFeatures;
      hardFilter: HardFilterResult;
      rejectRuleCode: HardFilterRuleCode;
      rejectReason: string;
      tokenTotals: PipelineTokenTotals;
    }
  | {
      disposition: 'rejected_judge';
      extractedFeatures: ExtractedFeatures;
      hardFilter: HardFilterResult;
      evaluation: JudgeEvaluation;
      tokenTotals: PipelineTokenTotals;
    }
  | {
      disposition: 'matched';
      extractedFeatures: ExtractedFeatures;
      hardFilter: HardFilterResult;
      evaluation: JudgeEvaluation;
      tokenTotals: PipelineTokenTotals;
    };

export interface EvaluateCandidateDeps {
  runner?: StructuredObjectRunner;
  fastModelId?: string;
  reasoningModelId?: string;
}

/**
 * Composes budget check -> Stage 1 Extract -> Quote Verify -> Deterministic Hard Filter Gate
 * -> Stage 2 Judge into a single pipeline evaluation call.
 */
export async function evaluateCandidate(
  input: EvaluateCandidateInput,
  deps: EvaluateCandidateDeps = {},
): Promise<EvaluateCandidateResult> {
  if (
    input.budgetStatus &&
    isMonthlyBudgetExceeded(input.budgetStatus.spentUsd, input.budgetStatus.budgetUsd)
  ) {
    throw new LlmBudgetExceededError(input.budgetStatus.spentUsd, input.budgetStatus.budgetUsd);
  }

  const stage1 = await extractListingFeatures(
    {
      title: input.title,
      url: input.url,
      municipality: input.location?.municipality ?? undefined,
      state: input.location?.state ?? undefined,
      rawText: input.rawText,
    },
    { runner: deps.runner, modelId: deps.fastModelId },
  );

  const stage1Cost = estimateLlmCostUsd(stage1.modelId, stage1.usage);
  const tokenTotals: PipelineTokenTotals = {
    promptTokens: stage1.usage.inputTokens ?? 0,
    completionTokens: stage1.usage.outputTokens ?? 0,
    estimatedCostUsd: stage1Cost,
    byStage: {
      stage1: {
        modelId: stage1.modelId,
        inputTokens: stage1.usage.inputTokens ?? 0,
        outputTokens: stage1.usage.outputTokens ?? 0,
        estimatedCostUsd: stage1Cost,
      },
    },
  };

  const hardFilter = evaluateHardFilters({
    criteria: input.criteria,
    features: stage1.extractedFeatures,
    rawText: [input.title, input.rawText].filter(Boolean).join('\n'),
    timezone: input.timezone,
    now: input.now,
    location: input.location,
    hudLimits: input.hudLimits,
  });

  if (!hardFilter.passed && !input.forcePersist) {
    return {
      disposition: 'rejected_hard_filter',
      extractedFeatures: hardFilter.verifiedFeatures,
      hardFilter,
      rejectRuleCode: hardFilter.rejectRuleCode ?? 'INELIGIBLE_INCOME_OR_AMI',
      rejectReason: hardFilter.rejectReason ?? 'Listing did not pass deterministic criteria.',
      tokenTotals,
    };
  }

  const stage2 = await judgeListing(
    {
      structuredCriteria: input.criteria,
      eligibilityCheckSummary: hardFilter.passed
        ? hardFilter.eligibilityCheckSummary
        : `override_warning: user forced persistence despite hard filter (${hardFilter.rejectRuleCode}: ${hardFilter.rejectReason})`,
      renderedPrompt: input.renderedPrompt,
      extractedFeatures: hardFilter.verifiedFeatures,
      rawText: input.rawText,
      title: input.title,
      url: input.url,
      mandatoryVerifyQuestions: hardFilter.mandatoryVerifyQuestions,
      budgetStatus: input.budgetStatus,
    },
    { runner: deps.runner, modelId: deps.reasoningModelId },
  );

  const stage2Cost = estimateLlmCostUsd(stage2.modelId, stage2.usage);
  tokenTotals.promptTokens += stage2.usage.inputTokens ?? 0;
  tokenTotals.completionTokens += stage2.usage.outputTokens ?? 0;
  tokenTotals.estimatedCostUsd = Number((tokenTotals.estimatedCostUsd + stage2Cost).toFixed(6));
  tokenTotals.byStage.stage2 = {
    modelId: stage2.modelId,
    inputTokens: stage2.usage.inputTokens ?? 0,
    outputTokens: stage2.usage.outputTokens ?? 0,
    estimatedCostUsd: stage2Cost,
  };

  if (!stage2.evaluation.shouldPersist || stage2.evaluation.tier === 'weak') {
    return {
      disposition: 'rejected_judge',
      extractedFeatures: hardFilter.verifiedFeatures,
      hardFilter,
      evaluation: stage2.evaluation,
      tokenTotals,
    };
  }

  return {
    disposition: 'matched',
    extractedFeatures: hardFilter.verifiedFeatures,
    hardFilter,
    evaluation: stage2.evaluation,
    tokenTotals,
  };
}
