import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  and,
  count,
  type Database,
  eq,
  houseHunts,
  inboundEmails,
  ne,
  users,
} from '@housing-scout/db';
import {
  detectForwardingConfirmation,
  type EmailSender,
  renderForwardingConfirmationEmail,
} from '@housing-scout/pipeline';
import {
  DEFAULT_INBOUND_EMAIL_DAILY_LIMIT,
  extractInboundAliasFromRecipients,
  getLocalDateString,
  type InboundEmailProvider,
  MAX_INBOUND_EMAIL_BODY_BYTES,
} from '@housing-scout/shared';
import * as Sentry from '@sentry/node';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sendApiError } from '../http/errors.js';

const MAX_SIGNATURE_SKEW_SECONDS = 300;

const CloudflarePayloadSchema = z.object({
  providerMessageId: z.string().trim().min(1).max(500),
  from: z.string().trim().min(1).max(500),
  to: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1)]),
  subject: z.string().max(1000).default(''),
  textBody: z.string().nullable().optional(),
  htmlBody: z.string().nullable().optional(),
});

const ResendWebhookSchema = z.object({
  type: z.literal('email.received'),
  data: z.object({
    email_id: z.string().trim().min(1).max(500),
    from: z.string().trim().min(1).max(500),
    to: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1)]),
    subject: z.string().max(1000).default(''),
    text: z.string().nullable().optional(),
    html: z.string().nullable().optional(),
  }),
});

interface NormalizedInboundEmail {
  provider: InboundEmailProvider;
  providerMessageId: string;
  from: string;
  to: string[];
  subject: string;
  textBody: string | null;
  htmlBody: string | null;
}

export interface RegisterWebhookRoutesOptions {
  db: Database;
  emailSender?: EmailSender;
  appBaseUrl?: string;
  inboundEmailWebhookSecret?: string;
  resendWebhookSecret?: string;
  inboundEmailDailyLimit?: number;
  onInboundEmailStored?: (event: { huntId: string; emailId: string }) => Promise<void> | void;
  now?: () => Date;
}

function getHeaderString(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
  return undefined;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isTimestampFresh(rawTimestamp: string, nowMs: number): boolean {
  if (!/^\d+$/.test(rawTimestamp)) return false;
  const tsSeconds = Number(rawTimestamp);
  if (!Number.isFinite(tsSeconds)) return false;
  const nowSeconds = Math.floor(nowMs / 1000);
  return Math.abs(nowSeconds - tsSeconds) <= MAX_SIGNATURE_SKEW_SECONDS;
}

function verifyCloudflareAuth(
  request: FastifyRequest,
  rawBody: Buffer,
  secret: string,
  nowMs: number,
): boolean {
  const sigHeader = getHeaderString(request, 'x-webhook-signature');
  const tsHeader = getHeaderString(request, 'x-webhook-timestamp');

  if (sigHeader) {
    if (!tsHeader || !isTimestampFresh(tsHeader, nowMs)) {
      return false;
    }
    const match = /^v1=([0-9a-f]{64})$/i.exec(sigHeader);
    if (!match?.[1]) {
      return false;
    }
    const payload = Buffer.concat([Buffer.from(`${tsHeader}.`, 'utf8'), rawBody]);
    const expected = createHmac('sha256', secret).update(payload).digest('hex');
    return constantTimeEquals(match[1].toLowerCase(), expected);
  }

  const secretHeader = getHeaderString(request, 'x-webhook-secret');
  if (!secretHeader) return false;
  return constantTimeEquals(secretHeader, secret);
}

function verifyResendSvixAuth(
  request: FastifyRequest,
  rawBody: Buffer,
  secret: string,
  nowMs: number,
): boolean {
  const svixId = getHeaderString(request, 'svix-id');
  const svixTimestamp = getHeaderString(request, 'svix-timestamp');
  const svixSignature = getHeaderString(request, 'svix-signature');
  if (!svixId || !svixTimestamp || !svixSignature) {
    return false;
  }
  if (!isTimestampFresh(svixTimestamp, nowMs)) {
    return false;
  }

  const keyRaw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const keyBytes = Buffer.from(keyRaw, 'base64');
  const signedPayload = Buffer.concat([
    Buffer.from(`${svixId}.${svixTimestamp}.`, 'utf8'),
    rawBody,
  ]);
  const expectedBase64 = createHmac('sha256', keyBytes).update(signedPayload).digest('base64');

  const candidates = svixSignature
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const part of candidates) {
    const [version, sig] = part.split(',');
    if (version === 'v1' && sig && constantTimeEquals(sig, expectedBase64)) {
      return true;
    }
  }
  return false;
}

function normalizeToArray(to: string | string[]): string[] {
  return typeof to === 'string' ? [to] : to;
}

function parseInboundPayload(
  provider: InboundEmailProvider,
  parsedJson: unknown,
): NormalizedInboundEmail | null {
  if (provider === 'cloudflare') {
    const res = CloudflarePayloadSchema.safeParse(parsedJson);
    if (!res.success) return null;
    return {
      provider: 'cloudflare',
      providerMessageId: res.data.providerMessageId,
      from: res.data.from,
      to: normalizeToArray(res.data.to),
      subject: res.data.subject,
      textBody: res.data.textBody ?? null,
      htmlBody: res.data.htmlBody ?? null,
    };
  }

  const res = ResendWebhookSchema.safeParse(parsedJson);
  if (!res.success) return null;
  return {
    provider: 'resend',
    providerMessageId: res.data.data.email_id,
    from: res.data.data.from,
    to: normalizeToArray(res.data.data.to),
    subject: res.data.data.subject,
    textBody: res.data.data.text ?? null,
    htmlBody: res.data.data.html ?? null,
  };
}

export function resolveInboundEmailDailyLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.INBOUND_EMAIL_DAILY_LIMIT?.trim();
  if (!raw) return DEFAULT_INBOUND_EMAIL_DAILY_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
    return DEFAULT_INBOUND_EMAIL_DAILY_LIMIT;
  }
  return parsed;
}

/**
 * Registers `POST /api/webhooks/inbound-email` inside an encapsulated Fastify scope
 * so its raw-body JSON parser (used for exact HMAC verification) and 2 MB body ceiling
 * never affect other API routes.
 */
export function registerWebhookRoutes(
  app: FastifyInstance,
  options: RegisterWebhookRoutesOptions,
): void {
  const { db, emailSender, onInboundEmailStored } = options;
  const nowFn = options.now ?? (() => new Date());
  const appBaseUrl = (options.appBaseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
  const dailyLimit = options.inboundEmailDailyLimit ?? resolveInboundEmailDailyLimit();

  app.register(async (scope) => {
    const rawBodies = new WeakMap<FastifyRequest, Buffer>();

    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: MAX_INBOUND_EMAIL_BODY_BYTES },
      (req, body, done) => {
        const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
        rawBodies.set(req, buffer);
        try {
          const parsed =
            buffer.length === 0 ? {} : (JSON.parse(buffer.toString('utf8')) as unknown);
          done(null, parsed);
        } catch (err) {
          const parseErr = err as { statusCode?: number; code?: string };
          parseErr.statusCode = 400;
          parseErr.code = 'INVALID_JSON';
          done(err as Error, undefined);
        }
      },
    );

    scope.setErrorHandler((error, request, reply) => {
      const errWithCode = error as { code?: string; statusCode?: number; message?: string };
      if (errWithCode.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || errWithCode.statusCode === 413) {
        return sendApiError(
          reply,
          413,
          'PAYLOAD_TOO_LARGE',
          'Inbound email payload exceeds the 2 MB limit.',
          request.id,
        );
      }
      if (errWithCode.code === 'INVALID_JSON') {
        return sendApiError(reply, 400, 'INVALID_JSON', 'Invalid JSON body.', request.id);
      }
      request.log.error({ err: error }, 'Unhandled webhook error');
      Sentry.captureException(error);
      return sendApiError(
        reply,
        500,
        'INTERNAL_ERROR',
        'Something went wrong processing the inbound email.',
        request.id,
      );
    });

    scope.route({
      method: 'POST',
      url: '/api/webhooks/inbound-email',
      bodyLimit: MAX_INBOUND_EMAIL_BODY_BYTES,
      handler: async (request, reply) => {
        const cloudflareSecret =
          options.inboundEmailWebhookSecret ?? process.env.INBOUND_EMAIL_WEBHOOK_SECRET?.trim();
        const resendSecret =
          options.resendWebhookSecret ?? process.env.RESEND_WEBHOOK_SECRET?.trim();

        if (!cloudflareSecret && !resendSecret) {
          return sendApiError(
            reply,
            503,
            'WEBHOOK_NOT_CONFIGURED',
            'Inbound email webhook authentication is not configured.',
            request.id,
          );
        }

        const rawBody = rawBodies.get(request);
        if (!rawBody) {
          return sendApiError(
            reply,
            400,
            'INVALID_CONTENT_TYPE',
            'Expected application/json payload.',
            request.id,
          );
        }

        const now = nowFn();
        const nowMs = now.getTime();
        let authenticatedProvider: InboundEmailProvider | null = null;

        if (cloudflareSecret && verifyCloudflareAuth(request, rawBody, cloudflareSecret, nowMs)) {
          authenticatedProvider = 'cloudflare';
        } else if (resendSecret && verifyResendSvixAuth(request, rawBody, resendSecret, nowMs)) {
          authenticatedProvider = 'resend';
        }

        if (!authenticatedProvider) {
          return sendApiError(
            reply,
            401,
            'INVALID_WEBHOOK_SIGNATURE',
            'Webhook signature verification failed.',
            request.id,
          );
        }

        const email = parseInboundPayload(authenticatedProvider, request.body);
        if (!email) {
          return sendApiError(
            reply,
            400,
            'INVALID_PAYLOAD',
            'Inbound email payload did not match the expected schema.',
            request.id,
          );
        }

        const alias = extractInboundAliasFromRecipients(email.to);
        if (!alias) {
          return sendApiError(
            reply,
            404,
            'HUNT_NOT_FOUND',
            'No matching housing search alias found in recipient address.',
            request.id,
          );
        }

        const [hunt] = await db
          .select({
            id: houseHunts.id,
            name: houseHunts.name,
            ownerId: houseHunts.ownerId,
            timezone: houseHunts.timezone,
            isActive: houseHunts.isActive,
          })
          .from(houseHunts)
          .where(eq(houseHunts.inboundAlias, alias))
          .limit(1);

        if (!hunt?.isActive) {
          return sendApiError(
            reply,
            404,
            'HUNT_NOT_FOUND',
            'Active housing search not found for that forwarding alias.',
            request.id,
          );
        }

        const [existing] = await db
          .select({ id: inboundEmails.id })
          .from(inboundEmails)
          .where(
            and(
              eq(inboundEmails.huntId, hunt.id),
              eq(inboundEmails.providerMessageId, email.providerMessageId),
            ),
          )
          .limit(1);

        if (existing) {
          return reply.code(202).send({ status: 'duplicate', emailId: existing.id });
        }

        const receivedLocalDate = getLocalDateString(now, hunt.timezone);
        const primaryTo = email.to[0] ?? '';

        const confirmation = detectForwardingConfirmation({
          from: email.from,
          subject: email.subject,
          textBody: email.textBody,
          htmlBody: email.htmlBody,
        });

        if (confirmation.isConfirmation) {
          const [stored] = await db
            .insert(inboundEmails)
            .values({
              huntId: hunt.id,
              provider: email.provider,
              providerMessageId: email.providerMessageId,
              fromAddress: email.from,
              toAddress: primaryTo,
              subject: email.subject,
              textBody: email.textBody,
              htmlBody: email.htmlBody,
              status: 'forwarding_confirmation',
              confirmationUrl: confirmation.confirmationUrl,
              confirmationCode: confirmation.confirmationCode,
              receivedLocalDate,
              receivedAt: now,
              processedAt: now,
            })
            .onConflictDoNothing({
              target: [inboundEmails.huntId, inboundEmails.providerMessageId],
            })
            .returning({ id: inboundEmails.id });

          if (!stored) {
            return reply.code(202).send({ status: 'duplicate' });
          }

          if (emailSender) {
            try {
              const [owner] = await db
                .select({ email: users.email })
                .from(users)
                .where(eq(users.id, hunt.ownerId))
                .limit(1);
              if (owner?.email) {
                const rendered = await renderForwardingConfirmationEmail({
                  huntName: hunt.name,
                  forwardingAddress: primaryTo,
                  confirmationCode: confirmation.confirmationCode,
                  confirmationUrl: confirmation.confirmationUrl,
                  appUrl: `${appBaseUrl}/hunts/${hunt.id}/ops`,
                });
                await emailSender.send({
                  to: owner.email,
                  subject: rendered.subject,
                  html: rendered.html,
                  text: rendered.text,
                });
              }
            } catch (err) {
              request.log.error({ err }, 'Failed to relay Gmail forwarding confirmation email');
              Sentry.captureException(err);
            }
          }

          return reply.code(202).send({
            status: 'forwarding_confirmation_relayed',
            emailId: stored.id,
          });
        }

        // Enforce per-hunt daily cap in hunt's IANA timezone (excluding forwarding confirmations).
        const [countRow] = await db
          .select({ total: count() })
          .from(inboundEmails)
          .where(
            and(
              eq(inboundEmails.huntId, hunt.id),
              eq(inboundEmails.receivedLocalDate, receivedLocalDate),
              ne(inboundEmails.status, 'forwarding_confirmation'),
            ),
          );
        const receivedToday = Number(countRow?.total ?? 0);
        if (receivedToday >= dailyLimit) {
          return sendApiError(
            reply,
            429,
            'DAILY_CAP_EXCEEDED',
            `Daily inbound email limit (${dailyLimit}) reached for this search.`,
            request.id,
          );
        }

        const [stored] = await db
          .insert(inboundEmails)
          .values({
            huntId: hunt.id,
            provider: email.provider,
            providerMessageId: email.providerMessageId,
            fromAddress: email.from,
            toAddress: primaryTo,
            subject: email.subject,
            textBody: email.textBody,
            htmlBody: email.htmlBody,
            status: 'pending',
            receivedLocalDate,
            receivedAt: now,
          })
          .onConflictDoNothing({
            target: [inboundEmails.huntId, inboundEmails.providerMessageId],
          })
          .returning({ id: inboundEmails.id });

        if (!stored) {
          return reply.code(202).send({ status: 'duplicate' });
        }

        if (onInboundEmailStored) {
          try {
            await onInboundEmailStored({ huntId: hunt.id, emailId: stored.id });
          } catch (err) {
            request.log.error({ err }, 'onInboundEmailStored hook failed');
            Sentry.captureException(err);
          }
        }

        return reply.code(202).send({ status: 'accepted', emailId: stored.id });
      },
    });
  });
}
