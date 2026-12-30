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
import type { FeedbackRating } from '@housing-scout/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { resolveNextStatusFromFeedback } from './listing-status.js';

export interface RegisterEmailActionRoutesOptions {
  db: Database;
  emailActionSecret?: string;
  appBaseUrl?: string;
  now?: () => Date;
}

const RATING_META: Record<
  FeedbackRating,
  { label: string; bg: string; border: string; text: string; buttonBg: string }
> = {
  interested: {
    label: 'Interested',
    bg: '#ecfdf5',
    border: '#065f46',
    text: '#064e3b',
    buttonBg: '#065f46',
  },
  maybe: {
    label: 'Maybe',
    bg: '#fffbeb',
    border: '#92400e',
    text: '#78350f',
    buttonBg: '#92400e',
  },
  not_a_fit: {
    label: 'Not a Fit',
    bg: '#f3f4f6',
    border: '#374151',
    text: '#111827',
    buttonBg: '#374151',
  },
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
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

function renderActionPage(params: { title: string; bodyHtml: string }): string {
  const safeTitle = escapeHtml(params.title);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} — Housing Scout</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px;
      background: #f5f5f4;
      color: #111827;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 18px;
      line-height: 1.6;
    }
    main {
      max-width: 640px;
      margin: 0 auto;
      background: #ffffff;
      border: 2px solid #d6d3d1;
      border-radius: 12px;
      padding: 28px 24px;
    }
    .eyebrow {
      margin: 0 0 8px 0;
      font-size: 16px;
      font-weight: 700;
      color: #1e3a8a;
      letter-spacing: 0.02em;
    }
    h1 {
      margin: 0 0 12px 0;
      font-size: 28px;
      line-height: 1.25;
      color: #111827;
    }
    p {
      margin: 0 0 16px 0;
      color: #1f2937;
    }
    .meta {
      margin: 0 0 20px 0;
      padding: 14px 16px;
      background: #f5f5f4;
      border-radius: 8px;
      border: 1px solid #d6d3d1;
    }
    .badge {
      display: inline-block;
      padding: 6px 14px;
      border-radius: 6px;
      font-weight: 700;
      font-size: 18px;
      border: 2px solid transparent;
    }
    label {
      display: block;
      font-weight: 700;
      margin-bottom: 6px;
      color: #111827;
    }
    .hint {
      margin: 0 0 8px 0;
      font-size: 16px;
      color: #374151;
    }
    textarea {
      width: 100%;
      min-height: 120px;
      padding: 12px;
      border: 2px solid #57534e;
      border-radius: 8px;
      font-family: inherit;
      font-size: 18px;
      line-height: 1.5;
      color: #111827;
      background: #ffffff;
      margin-bottom: 20px;
    }
    textarea:focus, button:focus, a:focus {
      outline: 3px solid #1e3a8a;
      outline-offset: 2px;
    }
    .btn {
      display: inline-block;
      width: 100%;
      min-height: 52px;
      padding: 14px 20px;
      border: none;
      border-radius: 8px;
      background: #1e3a8a;
      color: #ffffff;
      font-family: inherit;
      font-size: 18px;
      font-weight: 700;
      text-align: center;
      text-decoration: none;
      cursor: pointer;
    }
    .btn-secondary {
      background: #ffffff;
      color: #1e3a8a;
      border: 2px solid #1e3a8a;
      margin-top: 12px;
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">HOUSING SCOUT</p>
    ${params.bodyHtml}
  </main>
</body>
</html>`;
}

function renderInvalidTokenPage(actionLabel: string, loginUrl: string): string {
  return renderActionPage({
    title: 'Link Not Valid',
    bodyHtml: `
      <h1>We could not verify this link</h1>
      <p>This ${escapeHtml(actionLabel)} link looks incomplete or was changed. Please sign in with Google to continue safely.</p>
      <a class="btn" href="${escapeHtml(loginUrl)}">Sign in with Google</a>
    `,
  });
}

function renderExpiredTokenPage(actionLabel: string, loginUrl: string): string {
  return renderActionPage({
    title: 'Link Expired',
    bodyHtml: `
      <h1>This link has expired</h1>
      <p>Email ${escapeHtml(actionLabel)} links work for 7 days to help keep your search secure. Sign in with Google to view and update your listings.</p>
      <a class="btn" href="${escapeHtml(loginUrl)}">Sign in with Google</a>
    `,
  });
}

function renderPermissionDeniedPage(loginUrl: string): string {
  return renderActionPage({
    title: 'Cannot Save Rating',
    bodyHtml: `
      <h1>You no longer have permission to rate listings</h1>
      <p>Only active Owners and Editors on this housing search can submit ratings. Ask the search owner if you believe this is a mistake.</p>
      <a class="btn" href="${escapeHtml(loginUrl)}">Sign in with Google</a>
    `,
  });
}

function renderNotFoundPage(message: string, loginUrl: string): string {
  return renderActionPage({
    title: 'Not Found',
    bodyHtml: `
      <h1>We could not find that item</h1>
      <p>${escapeHtml(message)}</p>
      <a class="btn" href="${escapeHtml(loginUrl)}">Open Housing Scout</a>
    `,
  });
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

      const ratingMeta = RATING_META[rating];
      const location = [row.municipality, row.state].filter(Boolean).join(', ');

      return sendHtml(
        reply,
        200,
        renderActionPage({
          title: `Confirm Rating: ${ratingMeta.label}`,
          bodyHtml: `
            <h1>Confirm your rating</h1>
            <div class="meta">
              <p style="margin: 0 0 6px 0; font-size: 16px; color: #374151;">${escapeHtml(row.huntName)}</p>
              <p style="margin: 0 0 4px 0; font-size: 20px; font-weight: 800; color: #111827;">${escapeHtml(row.title)}</p>
              ${location ? `<p style="margin: 0 0 12px 0; color: #1f2937;">${escapeHtml(location)}</p>` : ''}
              <span class="badge" style="background:${ratingMeta.bg};border-color:${ratingMeta.border};color:${ratingMeta.text};">
                Your choice: ${escapeHtml(ratingMeta.label)}
              </span>
            </div>
            <p>Nothing has been saved yet. Click <strong>Confirm Rating</strong> below to save your vote.</p>
            <form method="POST" action="/api/email-actions/vote">
              <input type="hidden" name="token" value="${escapeHtml(token)}" />
              <label for="commentText">Optional note (why you picked this)</label>
              <p id="commentHint" class="hint">Tip: On a phone or tablet, tap the microphone icon on your keyboard to dictate.</p>
              <textarea id="commentText" name="commentText" maxlength="2000" aria-describedby="commentHint" placeholder="For example: Good rent and elevator, or too far from family."></textarea>
              <button class="btn" type="submit" style="background:${ratingMeta.buttonBg};">Confirm Rating</button>
            </form>
            <a class="btn btn-secondary" href="${escapeHtml(`${baseUrl}/hunts/${huntId}`)}">Open full listing feed</a>
          `,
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

      const [listingRow] = await db
        .select({
          id: listings.id,
          title: listings.title,
          applicationStatus: listings.applicationStatus,
        })
        .from(listings)
        .where(and(eq(listings.id, listingId), eq(listings.huntId, huntId)))
        .limit(1);

      if (!listingRow) {
        return sendHtml(
          reply,
          404,
          renderNotFoundPage('This listing is no longer available in this search.', loginUrl),
        );
      }

      const nextStatus = resolveNextStatusFromFeedback({
        currentStatus: listingRow.applicationStatus,
        rating,
        reportFlag: null,
      });

      await db.transaction(async (tx) => {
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
      });

      const ratingMeta = RATING_META[rating];
      const feedUrl = `${baseUrl}/hunts/${huntId}`;

      return sendHtml(
        reply,
        200,
        renderActionPage({
          title: 'Rating Saved',
          bodyHtml: `
            <h1>Thank you — your rating is saved</h1>
            <div class="meta">
              <p style="margin: 0 0 10px 0; font-size: 20px; font-weight: 800; color: #111827;">${escapeHtml(listingRow.title)}</p>
              <span class="badge" style="background:${ratingMeta.bg};border-color:${ratingMeta.border};color:${ratingMeta.text};">
                Saved as: ${escapeHtml(ratingMeta.label)}
              </span>
              ${commentText ? `<p style="margin: 12px 0 0 0; color: #1f2937;"><strong>Your note:</strong> ${escapeHtml(commentText)}</p>` : ''}
            </div>
            <p>You can close this tab now, or open Housing Scout to see all your matches.</p>
            <a class="btn" href="${escapeHtml(feedUrl)}">Open Housing Scout</a>
          `,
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

      const feedUrl = `${baseUrl}/hunts/${huntId}`;

      return sendHtml(
        reply,
        200,
        renderActionPage({
          title: 'Pause Daily Emails',
          bodyHtml: `
            <h1>Pause daily emails for ${escapeHtml(row.huntName)}?</h1>
            <p>${row.digestSubscribed ? 'Nothing has been changed yet. Click the button below to stop receiving daily email digests for this housing search. You can still view matches anytime by signing in.' : 'Daily email digests are already paused for this housing search.'}</p>
            <form method="POST" action="/api/email-actions/unsubscribe">
              <input type="hidden" name="token" value="${escapeHtml(token)}" />
              <button class="btn" type="submit">Pause Daily Emails</button>
            </form>
            <a class="btn btn-secondary" href="${escapeHtml(feedUrl)}">Keep emails and open Housing Scout</a>
          `,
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

      const feedUrl = `${baseUrl}/hunts/${huntId}`;

      return sendHtml(
        reply,
        200,
        renderActionPage({
          title: 'Daily Emails Paused',
          bodyHtml: `
            <h1>Daily emails paused</h1>
            <p>Daily email digests are now paused for <strong>${escapeHtml(row.huntName)}</strong>. You can turn them back on anytime inside Housing Scout.</p>
            <a class="btn" href="${escapeHtml(feedUrl)}">Open Housing Scout</a>
          `,
        }),
      );
    });
  });
}
