import {
  and,
  type Database,
  eq,
  houseHuntMembers,
  houseHunts,
  listingFeedback,
  listings,
} from '@housing-scout/db';
import {
  resolveEmailActionSecret,
  verifyEmailUnsubscribeToken,
  verifyEmailVoteToken,
} from '@housing-scout/pipeline';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  renderExpiredTokenPage,
  renderInvalidTokenPage,
  renderNotFoundPage,
  renderPermissionDeniedPage,
  renderUnsubscribeConfirmPage,
  renderUnsubscribeReceiptPage,
  renderVoteConfirmPage,
  renderVoteReceiptPage,
} from './email-action-pages.js';
import { resolveNextStatusFromFeedback } from './listing-status.js';

export interface RegisterEmailActionRoutesOptions {
  db: Database;
  emailActionSecret?: string;
  appBaseUrl?: string;
  now?: () => Date;
}

function normalizeBaseUrl(raw: string | undefined): string {
  return (
    raw ??
    process.env.WEB_APP_URL ??
    process.env.BETTER_AUTH_URL ??
    'http://localhost:3000'
  ).replace(/\/+$/, '');
}

function extractStringField(source: unknown, key: string): string | undefined {
  if (!source || typeof source !== 'object') return undefined;
  const value = (source as Record<string, unknown>)[key];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function sendHtml(reply: FastifyReply, statusCode: number, html: string) {
  return reply
    .code(statusCode)
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-robots-tag', 'noindex, nofollow')
    .send(html);
}

function parseFormBody(rawBody: string): Record<string, string> {
  const params = new URLSearchParams(rawBody);
  const parsed: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (!(key in parsed)) {
      parsed[key] = value;
    }
  }
  return parsed;
}

/**
 * Registers zero-login, scanner-safe 7-day HMAC email action routes:
 * - `GET /api/email-actions/vote` (strictly read-only, zero DB writes)
 * - `POST /api/email-actions/vote` (verifies signature, exp & active owner/editor role)
 * - `GET /api/email-actions/unsubscribe` (strictly read-only, zero DB writes)
 * - `POST /api/email-actions/unsubscribe` (form POST or RFC 8058 List-Unsubscribe-Post)
 */
export function registerEmailActionRoutes(
  app: FastifyInstance,
  options: RegisterEmailActionRoutesOptions,
): void {
  const { db } = options;
  const getSecret = () => resolveEmailActionSecret(options.emailActionSecret);
  const getNow = () => options.now?.() ?? new Date();
  const baseUrl = normalizeBaseUrl(options.appBaseUrl);
  const loginUrl = `${baseUrl}/login`;

  void app.register(async (scope) => {
    scope.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 32_768 },
      (_req, body, done) => {
        done(null, parseFormBody(typeof body === 'string' ? body : body.toString('utf8')));
      },
    );

    scope.addContentTypeParser(
      'text/plain',
      { parseAs: 'string', bodyLimit: 32_768 },
      (_req, body, done) => {
        done(null, parseFormBody(typeof body === 'string' ? body : body.toString('utf8')));
      },
    );

    // RFC 8058 one-click unsubscribe may arrive as multipart/form-data. The signed token is
    // in the URL, so the body is discarded.
    scope.addContentTypeParser(
      'multipart/form-data',
      { parseAs: 'string', bodyLimit: 32_768 },
      (_req, _body, done) => {
        done(null, {});
      },
    );

    // -----------------------------------------------------------------------
    // GET /api/email-actions/vote — STRICTLY ZERO DB WRITES
    // -----------------------------------------------------------------------
    scope.get('/api/email-actions/vote', async (request, reply) => {
      const token = extractStringField(request.query, 'token') ?? '';
      const verified = verifyEmailVoteToken(token, getSecret(), getNow());
      if (!verified.ok) {
        if (verified.reason === 'expired') {
          return sendHtml(reply, 410, renderExpiredTokenPage('rating', loginUrl));
        }
        return sendHtml(reply, 400, renderInvalidTokenPage('rating', loginUrl));
      }

      const { huntId, listingId, userId, rating } = verified.payload;

      const [membership] = await db
        .select({ role: houseHuntMembers.role })
        .from(houseHuntMembers)
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, userId)))
        .limit(1);

      if (!membership || membership.role === 'viewer') {
        return sendHtml(reply, 403, renderPermissionDeniedPage(loginUrl));
      }

      const [row] = await db
        .select({
          huntName: houseHunts.name,
          title: listings.title,
          municipality: listings.municipality,
          state: listings.state,
          applicationStatus: listings.applicationStatus,
        })
        .from(listings)
        .innerJoin(houseHunts, eq(listings.huntId, houseHunts.id))
        .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)))
        .limit(1);

      if (!row) {
        return sendHtml(
          reply,
          404,
          renderNotFoundPage('This listing is no longer available in this search.', loginUrl),
        );
      }

      const location = [row.municipality, row.state].filter(Boolean).join(', ');

      return sendHtml(
        reply,
        200,
        renderVoteConfirmPage({
          token,
          rating,
          huntName: row.huntName,
          listingTitle: row.title,
          location,
          currentStatus: row.applicationStatus,
          feedUrl: `${baseUrl}/hunts/${huntId}`,
        }),
      );
    });

    // -----------------------------------------------------------------------
    // POST /api/email-actions/vote — Re-verifies HMAC, exp, and active role
    // -----------------------------------------------------------------------
    scope.post('/api/email-actions/vote', async (request, reply) => {
      const token =
        extractStringField(request.body, 'token') ??
        extractStringField(request.query, 'token') ??
        '';
      const now = getNow();
      const verified = verifyEmailVoteToken(token, getSecret(), now);
      if (!verified.ok) {
        if (verified.reason === 'expired') {
          return sendHtml(reply, 410, renderExpiredTokenPage('rating', loginUrl));
        }
        return sendHtml(reply, 400, renderInvalidTokenPage('rating', loginUrl));
      }

      // Always take rating strictly from the signed token, never unsigned form input.
      const { huntId, listingId, userId, rating } = verified.payload;
      const rawComment = extractStringField(request.body, 'commentText') ?? '';
      const trimmedComment = rawComment.trim().slice(0, 2000);
      const commentText = trimmedComment.length > 0 ? trimmedComment : null;

      const [membership] = await db
        .select({ role: houseHuntMembers.role })
        .from(houseHuntMembers)
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, userId)))
        .limit(1);

      if (!membership || membership.role === 'viewer') {
        return sendHtml(reply, 403, renderPermissionDeniedPage(loginUrl));
      }

      const listingRow = await db.transaction(async (tx) => {
        // Lock the row so a concurrent status change (e.g. 'applied') is never overwritten.
        const [current] = await tx
          .select({
            title: listings.title,
            applicationStatus: listings.applicationStatus,
          })
          .from(listings)
          .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)))
          .limit(1)
          .for('update');
        if (!current) return null;

        // Email links stay valid for 7 days, so a late vote must not revive a listing that is gone.
        const nextStatus =
          current.applicationStatus === 'unavailable'
            ? current.applicationStatus
            : resolveNextStatusFromFeedback({
                currentStatus: current.applicationStatus,
                rating,
                reportFlag: null,
              });

        await tx.insert(listingFeedback).values({
          huntId,
          listingId,
          userId,
          rating,
          reportFlag: null,
          commentText,
          source: 'email_link',
        });

        await tx
          .update(listings)
          .set({
            applicationStatus: nextStatus,
            updatedAt: now,
          })
          .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)));

        return { title: current.title, isUnavailable: nextStatus === 'unavailable' };
      });

      if (!listingRow) {
        return sendHtml(
          reply,
          404,
          renderNotFoundPage('This listing is no longer available in this search.', loginUrl),
        );
      }

      return sendHtml(
        reply,
        200,
        renderVoteReceiptPage({
          rating,
          listingTitle: listingRow.title,
          isUnavailable: listingRow.isUnavailable,
          commentText,
          feedUrl: `${baseUrl}/hunts/${huntId}`,
        }),
      );
    });

    // -----------------------------------------------------------------------
    // GET /api/email-actions/unsubscribe — STRICTLY ZERO DB WRITES
    // -----------------------------------------------------------------------
    scope.get('/api/email-actions/unsubscribe', async (request, reply) => {
      const token = extractStringField(request.query, 'token') ?? '';
      const verified = verifyEmailUnsubscribeToken(token, getSecret(), getNow());
      if (!verified.ok) {
        if (verified.reason === 'expired') {
          return sendHtml(reply, 410, renderExpiredTokenPage('unsubscribe', loginUrl));
        }
        return sendHtml(reply, 400, renderInvalidTokenPage('unsubscribe', loginUrl));
      }

      const { huntId, userId } = verified.payload;
      const [row] = await db
        .select({
          huntName: houseHunts.name,
          digestSubscribed: houseHuntMembers.digestSubscribed,
        })
        .from(houseHuntMembers)
        .innerJoin(houseHunts, eq(houseHuntMembers.huntId, houseHunts.id))
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, userId)))
        .limit(1);

      if (!row) {
        return sendHtml(
          reply,
          404,
          renderNotFoundPage(
            'We could not find an active membership for this email preference link.',
            loginUrl,
          ),
        );
      }

      return sendHtml(
        reply,
        200,
        renderUnsubscribeConfirmPage({
          token,
          huntName: row.huntName,
          alreadyPaused: !row.digestSubscribed,
          feedUrl: `${baseUrl}/hunts/${huntId}`,
        }),
      );
    });

    // -----------------------------------------------------------------------
    // POST /api/email-actions/unsubscribe — Form POST or RFC 8058 One-Click
    // -----------------------------------------------------------------------
    scope.post('/api/email-actions/unsubscribe', async (request, reply) => {
      const token =
        extractStringField(request.body, 'token') ??
        extractStringField(request.query, 'token') ??
        '';
      const verified = verifyEmailUnsubscribeToken(token, getSecret(), getNow());
      if (!verified.ok) {
        if (verified.reason === 'expired') {
          return sendHtml(reply, 410, renderExpiredTokenPage('unsubscribe', loginUrl));
        }
        return sendHtml(reply, 400, renderInvalidTokenPage('unsubscribe', loginUrl));
      }

      const { huntId, userId } = verified.payload;
      const [row] = await db
        .select({
          memberId: houseHuntMembers.id,
          huntName: houseHunts.name,
        })
        .from(houseHuntMembers)
        .innerJoin(houseHunts, eq(houseHuntMembers.huntId, houseHunts.id))
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, userId)))
        .limit(1);

      if (!row) {
        return sendHtml(
          reply,
          404,
          renderNotFoundPage(
            'We could not find an active membership for this email preference link.',
            loginUrl,
          ),
        );
      }

      await db
        .update(houseHuntMembers)
        .set({ digestSubscribed: false })
        .where(and(eq(houseHuntMembers.huntId, huntId), eq(houseHuntMembers.userId, userId)));

      return sendHtml(
        reply,
        200,
        renderUnsubscribeReceiptPage({
          huntName: row.huntName,
          feedUrl: `${baseUrl}/hunts/${huntId}`,
        }),
      );
    });
  });
}
