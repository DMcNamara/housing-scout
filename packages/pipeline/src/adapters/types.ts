import type { AdapterType, StructuredCriteria } from '@housing-scout/shared';

export interface RawCandidate {
  externalId: string;
  sourceType: AdapterType;
  url?: string;
  title: string;
  rawText: string;
  address?: string;
  unitNumber?: string;
  municipality?: string;
  state?: string;
  postalCode?: string;
  listedRentHint?: number;
  fetchedAt: string;
  /** Optional originating `inbound_emails.id` for crash-safe acknowledgment. */
  inboundEmailId?: string;
}

export type AdapterCriteria = Omit<StructuredCriteria, 'eligibility'> & {
  eligibility: Omit<StructuredCriteria['eligibility'], 'annualGrossIncomeUsd'>;
};

export interface AdapterLlmUsage {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface AdapterExecutionContext {
  huntId: string;
  sourceId: string;
  criteria: AdapterCriteria;
  config: Record<string, unknown>;
  signal: AbortSignal;
  /** Reports LLM tokens spent inside an adapter (e.g. `inbound_email` splitter). */
  onLlmUsage?: (stage: 'emailSplit', usage: AdapterLlmUsage) => Promise<void> | void;
  /** Returns `false` once the monthly LLM budget is exhausted. */
  hasRemainingBudget?: () => boolean;
}

export interface IngestionAdapter {
  readonly adapterType: AdapterType;
  fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]>;
}

export type AdapterRegistry = ReadonlyMap<AdapterType, IngestionAdapter>;
