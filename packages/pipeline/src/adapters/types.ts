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
}

export type AdapterCriteria = Omit<StructuredCriteria, 'eligibility'> & {
  eligibility: Omit<StructuredCriteria['eligibility'], 'annualGrossIncomeUsd'>;
};

export interface AdapterExecutionContext {
  huntId: string;
  sourceId: string;
  criteria: AdapterCriteria;
  config: Record<string, unknown>;
  signal: AbortSignal;
}

export interface IngestionAdapter {
  readonly adapterType: AdapterType;
  fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]>;
}

export type AdapterRegistry = ReadonlyMap<AdapterType, IngestionAdapter>;
