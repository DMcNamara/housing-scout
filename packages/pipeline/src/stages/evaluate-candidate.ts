import type {
  ExtractedFeatures,
  HardFilterRuleCode,
  JudgeEvaluation,
  StructuredCriteria,
} from '@housing-scout/shared';
import { type LanguageModelUsage, NoObjectGeneratedError } from 'ai';
import type { StructuredObjectRunner } from '../llm/client.js';
import { getLlmModelFast, getLlmModelReasoning } from '../llm/config.js';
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
  /** Cancels in-flight LLM calls. */
  abortSignal?: AbortSignal;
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

/** Thrown when an LLM stage fails; carries the tokens already paid for so callers can record them. */
export class CandidateEvaluationError extends Error {
  readonly stage: 'stage1' | 'stage2';
  readonly tokenTotals: PipelineTokenTotals;

  constructor(stage: 'stage1' | 'stage2', tokenTotals: PipelineTokenTotals, cause: unknown) {
    super(`Candidate evaluation failed during ${stage}.`, { cause });
    this.name = 'CandidateEvaluationError';
    this.stage = stage;
    this.tokenTotals = tokenTotals;
  }
}

function addStageUsage(
  totals: PipelineTokenTotals,
  stage: 'stage1' | 'stage2',
  modelId: string,
  usage: LanguageModelUsage,
): void {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const estimatedCostUsd = estimateLlmCostUsd(modelId, usage);
  totals.promptTokens += inputTokens;
  totals.completionTokens += outputTokens;
  totals.estimatedCostUsd = Number((totals.estimatedCostUsd + estimatedCostUsd).toFixed(6));
  totals.byStage[stage] = { modelId, inputTokens, outputTokens, estimatedCostUsd };
}

/** Runs one LLM stage, adding its usage to `totals` whether it succeeds or returns unusable output. */
async function runStage<T extends { usage: LanguageModelUsage; modelId: string }>(
  stage: 'stage1' | 'stage2',
  totals: PipelineTokenTotals,
  modelId: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    const result = await call();
    addStageUsage(totals, stage, result.modelId, result.usage);
    return result;
  } catch (err) {
    if (err instanceof LlmBudgetExceededError) {
      throw err;
    }
    if (NoObjectGeneratedError.isInstance(err) && err.usage) {
      addStageUsage(totals, stage, modelId, err.usage);
    }
    throw new CandidateEvaluationError(stage, totals, err);
  }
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

  const tokenTotals: PipelineTokenTotals = {
    promptTokens: 0,
    completionTokens: 0,
    estimatedCostUsd: 0,
    byStage: {},
  };

  const fastModelId = deps.fastModelId ?? getLlmModelFast();
  const stage1 = await runStage('stage1', tokenTotals, fastModelId, () =>
    extractListingFeatures(
      {
        title: input.title,
        url: input.url,
        municipality: input.location?.municipality ?? undefined,
        state: input.location?.state ?? undefined,
        rawText: input.rawText,
      },
      { runner: deps.runner, modelId: fastModelId, abortSignal: input.abortSignal },
    ),
  );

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

  const reasoningModelId = deps.reasoningModelId ?? getLlmModelReasoning();
  const stage2 = await runStage('stage2', tokenTotals, reasoningModelId, () =>
    judgeListing(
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
      { runner: deps.runner, modelId: reasoningModelId, abortSignal: input.abortSignal },
    ),
  );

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
