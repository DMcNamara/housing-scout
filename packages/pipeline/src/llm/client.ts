import { google } from '@ai-sdk/google';
import { generateText, type LanguageModelUsage, Output } from 'ai';
import type { z } from 'zod';
import { shouldRecordLlmTelemetryIo } from './config.js';

export type LlmReasoningEffort = 'low' | 'medium' | 'high';

export interface GenerateStructuredObjectOptions<TSchema extends z.ZodType> {
  modelId: string;
  functionId: string;
  instructions: string;
  prompt: string;
  schema: TSchema;
  reasoning?: LlmReasoningEffort;
  recordInputs?: boolean;
  recordOutputs?: boolean;
  abortSignal?: AbortSignal;
}

export interface GenerateStructuredObjectResult<T> {
  object: T;
  usage: LanguageModelUsage;
}

export type StructuredObjectRunner = <TSchema extends z.ZodType>(
  options: GenerateStructuredObjectOptions<TSchema>,
) => Promise<GenerateStructuredObjectResult<z.output<TSchema>>>;

/**
 * Shared Vercel AI SDK v7 structured generation wrapper using `@ai-sdk/google`
 * and OpenTelemetry (`@ai-sdk/otel`) with privacy-safe telemetry defaults.
 */
export async function generateStructuredObject<TSchema extends z.ZodType>(
  options: GenerateStructuredObjectOptions<TSchema>,
): Promise<GenerateStructuredObjectResult<z.output<TSchema>>> {
  const defaultRecordIo = shouldRecordLlmTelemetryIo();
  const result = await generateText({
    model: google(options.modelId),
    instructions: options.instructions,
    prompt: options.prompt,
    output: Output.object({ schema: options.schema }),
    ...(options.reasoning ? { reasoning: options.reasoning } : {}),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    telemetry: {
      functionId: options.functionId,
      recordInputs: options.recordInputs ?? defaultRecordIo,
      recordOutputs: options.recordOutputs ?? defaultRecordIo,
    },
  });

  return {
    object: options.schema.parse(result.output),
    usage: result.usage,
  };
}
