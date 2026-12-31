import { createHash } from 'node:crypto';
import { and, asc, type Database, eq, inboundEmails } from '@housing-scout/db';
import { canonicalizeUrl } from '../ingestion/hashing.js';
import {
  type DecomposedEmailCandidate,
  splitInboundEmail as defaultSplitInboundEmail,
  type SplitInboundEmailInput,
  type SplitInboundEmailResult,
} from '../stages/split-inbound-email.js';
import type { AdapterExecutionContext, IngestionAdapter, RawCandidate } from './types.js';

export const DEFAULT_MAX_INBOUND_EMAILS_PER_RUN = 20;

export interface InboundEmailAdapterOptions {
  db: Database;
  splitEmail?: (input: SplitInboundEmailInput) => Promise<SplitInboundEmailResult>;
  maxEmailsPerRun?: number;
  now?: () => Date;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 24);
}

function sanitizeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/\?token=[^&\s]+/gi, '?token=[REDACTED]').slice(0, 400);
}

function buildExternalId(providerMessageId: string, item: DecomposedEmailCandidate): string {
  if (item.url) {
    try {
      return `email_url:${shortHash(canonicalizeUrl(item.url))}`;
    } catch {
      // Fall through to message-scoped hash.
    }
  }
  const key = [
    providerMessageId,
    item.title.trim().toLowerCase(),
    item.address?.trim().toLowerCase() ?? '',
    item.unitNumber?.trim().toLowerCase() ?? '',
  ].join('|');
  return `email_msg:${shortHash(key)}`;
}

/**
 * Adapter that consumes pending `inbound_emails` rows for a hunt, splits
 * multi-listing digests using `LLM_MODEL_FAST` inside `<listing_payload>`,
 * reports splitter token usage, and tags each emitted `RawCandidate` with its
 * `inboundEmailId` for crash-safe acknowledgment after evaluation.
 */
export class InboundEmailAdapter implements IngestionAdapter {
  readonly adapterType = 'inbound_email' as const;
  private readonly db: Database;
  private readonly splitEmailFn: (
    input: SplitInboundEmailInput,
  ) => Promise<SplitInboundEmailResult>;
  private readonly maxEmailsPerRun: number;
  private readonly nowFn: () => Date;

  constructor(options: InboundEmailAdapterOptions) {
    this.db = options.db;
    this.splitEmailFn = options.splitEmail ?? defaultSplitInboundEmail;
    this.maxEmailsPerRun = options.maxEmailsPerRun ?? DEFAULT_MAX_INBOUND_EMAILS_PER_RUN;
    this.nowFn = options.now ?? (() => new Date());
  }

  async fetchCandidates(ctx: AdapterExecutionContext): Promise<RawCandidate[]> {
    const pendingRows = await this.db
      .select()
      .from(inboundEmails)
      .where(and(eq(inboundEmails.huntId, ctx.huntId), eq(inboundEmails.status, 'pending')))
      .orderBy(asc(inboundEmails.receivedAt), asc(inboundEmails.id))
      .limit(this.maxEmailsPerRun);

    const candidates: RawCandidate[] = [];
    const fetchedAt = this.nowFn().toISOString();

    for (const email of pendingRows) {
      if (ctx.signal.aborted) break;
      if (ctx.hasRemainingBudget && !ctx.hasRemainingBudget()) break;

      let splitResult: SplitInboundEmailResult;
      try {
        splitResult = await this.splitEmailFn({
          from: email.fromAddress,
          subject: email.subject,
          textBody: email.textBody,
          htmlBody: email.htmlBody,
          abortSignal: ctx.signal,
        });
      } catch (err) {
        if (ctx.signal.aborted) {
          break;
        }
        await this.db
          .update(inboundEmails)
          .set({
            status: 'failed',
            errorMessage: sanitizeError(err),
            processedAt: this.nowFn(),
          })
          .where(eq(inboundEmails.id, email.id));
        continue;
      }

      if (ctx.onLlmUsage) {
        await ctx.onLlmUsage('emailSplit', splitResult.tokenUsage);
      }

      if (splitResult.candidates.length === 0) {
        await this.db
          .update(inboundEmails)
          .set({
            status: 'processed',
            candidatesExtracted: 0,
            errorMessage: null,
            processedAt: this.nowFn(),
          })
          .where(eq(inboundEmails.id, email.id));
        continue;
      }

      for (const item of splitResult.candidates) {
        candidates.push({
          externalId: buildExternalId(email.providerMessageId, item),
          sourceType: 'inbound_email',
          title: item.title,
          rawText: item.rawText,
          ...(item.url ? { url: item.url } : {}),
          ...(item.address ? { address: item.address } : {}),
          ...(item.unitNumber ? { unitNumber: item.unitNumber } : {}),
          ...(item.municipality ? { municipality: item.municipality } : {}),
          ...(item.state ? { state: item.state } : {}),
          ...(item.postalCode ? { postalCode: item.postalCode } : {}),
          ...(item.listedRentHint !== undefined ? { listedRentHint: item.listedRentHint } : {}),
          fetchedAt,
          inboundEmailId: email.id,
        });
      }
    }

    return candidates;
  }
}
