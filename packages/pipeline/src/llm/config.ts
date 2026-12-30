export const DEFAULT_LLM_MODEL_FAST = 'gemini-3.5-flash-lite';
export const DEFAULT_LLM_MODEL_REASONING = 'gemini-helium';

export function getLlmModelFast(): string {
  return process.env.LLM_MODEL_FAST?.trim() || DEFAULT_LLM_MODEL_FAST;
}

export function getLlmModelReasoning(): string {
  return process.env.LLM_MODEL_REASONING?.trim() || DEFAULT_LLM_MODEL_REASONING;
}

/**
 * Controls whether LLM inputs/outputs are recorded in OpenTelemetry spans.
 * Defaults to `false` so renter preferences and listing payloads never leak
 * to external telemetry sinks unless explicitly opted in for debugging.
 */
export function shouldRecordLlmTelemetryIo(): boolean {
  return process.env.OTEL_RECORD_LLM_IO === 'true';
}
