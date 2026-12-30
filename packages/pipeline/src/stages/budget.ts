import { type Database, pipelineRuns, sql } from '@housing-scout/db';
import type { LanguageModelUsage } from 'ai';

export const DEFAULT_LLM_MONTHLY_BUDGET_USD = 10;

export function getLlmMonthlyBudgetUsd(): number {
  const raw = process.env.LLM_MONTHLY_BUDGET_USD?.trim();
  if (!raw) return DEFAULT_LLM_MONTHLY_BUDGET_USD;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_LLM_MONTHLY_BUDGET_USD;
  }
  return parsed;
}

export class LlmBudgetExceededError extends Error {
  readonly spentUsd: number;
  readonly budgetUsd: number;

  constructor(spentUsd: number, budgetUsd: number) {
    super(
      `Monthly LLM budget exceeded ($${spentUsd.toFixed(4)} spent of $${budgetUsd.toFixed(2)} limit).`,
    );
    this.name = 'LlmBudgetExceededError';
    this.spentUsd = spentUsd;
    this.budgetUsd = budgetUsd;
  }
}

interface ModelPricingPerMillion {
  inputUsd: number;
  outputUsd: number;
}

const DEFAULT_PRICING: ModelPricingPerMillion = {
  inputUsd: 0.5,
  outputUsd: 2.0,
};

const MODEL_PRICING_PER_MILLION: Record<string, ModelPricingPerMillion> = {
  'gemini-3.5-flash-lite': { inputUsd: 0.1, outputUsd: 0.4 },
  'gemini-helium': { inputUsd: 0.5, outputUsd: 2.0 },
};

/**
 * Estimates USD cost for a single model call from AI SDK v7 `LanguageModelUsage`.
 */
export function estimateLlmCostUsd(modelId: string, usage: LanguageModelUsage): number {
  const pricing = MODEL_PRICING_PER_MILLION[modelId] ?? DEFAULT_PRICING;
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const cost =
    (inputTokens / 1_000_000) * pricing.inputUsd + (outputTokens / 1_000_000) * pricing.outputUsd;
  return Number(cost.toFixed(6));
}

export function isMonthlyBudgetExceeded(
  spentUsd: number,
  budgetUsd: number = getLlmMonthlyBudgetUsd(),
): boolean {
  return spentUsd >= budgetUsd;
}

export interface MonthlyBudgetCheckResult {
  allowed: boolean;
  spentUsd: number;
  budgetUsd: number;
  remainingUsd: number;
}

/**
 * Checks cumulative monthly estimated LLM spend stored in `pipeline_runs.token_usage`
 * against `LLM_MONTHLY_BUDGET_USD` (UTC calendar month start).
 */
export async function checkMonthlyLlmBudget(
  db: Database,
  now: Date = new Date(),
  budgetUsd: number = getLlmMonthlyBudgetUsd(),
): Promise<MonthlyBudgetCheckResult> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  const [row] = await db
    .select({
      spent: sql<string>`COALESCE(SUM(COALESCE((${pipelineRuns.tokenUsage}->>'estimatedCostUsd')::numeric, 0)), 0)::text`,
    })
    .from(pipelineRuns)
    .where(sql`${pipelineRuns.startedAt} >= ${monthStart.toISOString()}::timestamptz`);

  const spentUsd = Number(row?.spent ?? 0);
  const remainingUsd = Math.max(0, Number((budgetUsd - spentUsd).toFixed(6)));
  return {
    allowed: !isMonthlyBudgetExceeded(spentUsd, budgetUsd),
    spentUsd,
    budgetUsd,
    remainingUsd,
  };
}
