import { and, type Database, inboundEmails, isNotNull, isNull, lt, sql } from '@housing-scout/db';

export const DEFAULT_INBOUND_EMAIL_BODY_RETENTION_DAYS = 30;

export interface PruneInboundEmailsOptions {
  now?: Date;
  retentionDays?: number;
}

/**
 * Clears `text_body` and `html_body` on processed/terminal `inbound_emails` older than
 * `retentionDays` (default 30) to keep storage well under Neon's 500 MB free tier.
 * Marks `'processed'` rows as `'pruned'` while preserving `'failed'` and
 * `'forwarding_confirmation'` terminal statuses.
 */
export async function pruneOldInboundEmailBodies(
  db: Database,
  options: PruneInboundEmailsOptions = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const retentionDays = options.retentionDays ?? DEFAULT_INBOUND_EMAIL_BODY_RETENTION_DAYS;
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);

  const prunedRows = await db
    .update(inboundEmails)
    .set({
      textBody: null,
      htmlBody: null,
      status: sql`CASE WHEN ${inboundEmails.status} = 'processed' THEN 'pruned' ELSE ${inboundEmails.status} END`,
      prunedAt: now,
    })
    .where(
      and(
        isNotNull(inboundEmails.processedAt),
        isNull(inboundEmails.prunedAt),
        lt(inboundEmails.processedAt, cutoff),
      ),
    )
    .returning({ id: inboundEmails.id });

  return prunedRows.length;
}
