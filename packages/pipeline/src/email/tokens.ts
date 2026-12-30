import { createHmac, timingSafeEqual } from 'node:crypto';
import { FEEDBACK_RATINGS, type FeedbackRating } from '@housing-scout/shared';
import { z } from 'zod';

/** Unified 7-day TTL for email vote and unsubscribe HMAC tokens (ADR-0004). */
export const EMAIL_ACTION_TOKEN_TTL_SECONDS = 604_800;

const DEV_ONLY_SECRET = 'dev-only-change-me-32-bytes-minimum';
const KEY_DERIVATION_LABEL = 'housing-scout:email-action-token:v1';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export const EmailVoteTokenPayloadSchema = z.object({
  v: z.literal(1),
  action: z.literal('vote'),
  huntId: z.string().uuid(),
  listingId: z.string().uuid(),
  userId: z.string().min(1),
  rating: z.enum(FEEDBACK_RATINGS),
  exp: z.number().int().positive(),
});
export type EmailVoteTokenPayload = z.infer<typeof EmailVoteTokenPayloadSchema>;

export const EmailUnsubscribeTokenPayloadSchema = z.object({
  v: z.literal(1),
  action: z.literal('unsubscribe'),
  huntId: z.string().uuid(),
  userId: z.string().min(1),
  exp: z.number().int().positive(),
});
export type EmailUnsubscribeTokenPayload = z.infer<typeof EmailUnsubscribeTokenPayloadSchema>;

export type EmailActionTokenVerifyResult<T> =
  { ok: true; payload: T } | { ok: false; reason: 'invalid' | 'expired' };

/**
 * Resolves the HMAC secret used for 7-day email action tokens:
 * `override` -> `EMAIL_ACTION_SECRET` -> `BETTER_AUTH_SECRET` -> dev-only fallback.
 * In production, throws if missing or shorter than 32 characters.
 */
export function resolveEmailActionSecret(override?: string): string {
  // `||` (not `??`) so a blank `EMAIL_ACTION_SECRET=` line still falls through.
  const candidate =
    override?.trim() ||
    process.env.EMAIL_ACTION_SECRET?.trim() ||
    process.env.BETTER_AUTH_SECRET?.trim() ||
    '';

  if (candidate.length > 0) {
    if (process.env.NODE_ENV === 'production' && candidate.length < 32) {
      throw new Error(
        'EMAIL_ACTION_SECRET (or BETTER_AUTH_SECRET) must be at least 32 characters in production.',
      );
    }
    return candidate;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('EMAIL_ACTION_SECRET or BETTER_AUTH_SECRET must be configured in production.');
  }

  return DEV_ONLY_SECRET;
}

function deriveSigningKey(baseSecret: string): Buffer {
  if (!baseSecret || baseSecret.length === 0) {
    throw new Error('Email action token secret must not be empty.');
  }
  return createHmac('sha256', baseSecret).update(KEY_DERIVATION_LABEL).digest();
}

function computeSignature(encodedPayload: string, baseSecret: string): Buffer {
  const key = deriveSigningKey(baseSecret);
  return createHmac('sha256', key).update(encodedPayload).digest();
}

function signPayload(payload: object, baseSecret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = computeSignature(encodedPayload, baseSecret).toString('base64url');
  return `${encodedPayload}.${signature}`;
}

function verifyToken<T extends { exp: number }>(
  token: string,
  baseSecret: string,
  schema: z.ZodType<T>,
  now: Date = new Date(),
): EmailActionTokenVerifyResult<T> {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) {
    return { ok: false, reason: 'invalid' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, reason: 'invalid' };
  }
  const [encodedPayload, encodedSignature] = parts;
  if (
    !encodedPayload ||
    !encodedSignature ||
    !BASE64URL_RE.test(encodedPayload) ||
    !BASE64URL_RE.test(encodedSignature)
  ) {
    return { ok: false, reason: 'invalid' };
  }

  let providedSig: Buffer;
  let expectedSig: Buffer;
  try {
    providedSig = Buffer.from(encodedSignature, 'base64url');
    expectedSig = computeSignature(encodedPayload, baseSecret);
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return { ok: false, reason: 'invalid' };
  }

  let decodedJson: unknown;
  try {
    decodedJson = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid' };
  }

  const parsed = schema.safeParse(decodedJson);
  if (!parsed.success) {
    return { ok: false, reason: 'invalid' };
  }

  const nowEpochSeconds = Math.floor(now.getTime() / 1000);
  if (nowEpochSeconds > parsed.data.exp) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, payload: parsed.data };
}

export interface SignEmailVoteTokenInput {
  huntId: string;
  listingId: string;
  userId: string;
  rating: FeedbackRating;
}

export function signEmailVoteToken(
  input: SignEmailVoteTokenInput,
  secret: string,
  now: Date = new Date(),
): string {
  const payload = EmailVoteTokenPayloadSchema.parse({
    v: 1,
    action: 'vote',
    huntId: input.huntId,
    listingId: input.listingId,
    userId: input.userId,
    rating: input.rating,
    exp: Math.floor(now.getTime() / 1000) + EMAIL_ACTION_TOKEN_TTL_SECONDS,
  });
  return signPayload(payload, secret);
}

export function verifyEmailVoteToken(
  token: string,
  secret: string,
  now: Date = new Date(),
): EmailActionTokenVerifyResult<EmailVoteTokenPayload> {
  return verifyToken(token, secret, EmailVoteTokenPayloadSchema, now);
}

export interface SignEmailUnsubscribeTokenInput {
  huntId: string;
  userId: string;
}

export function signEmailUnsubscribeToken(
  input: SignEmailUnsubscribeTokenInput,
  secret: string,
  now: Date = new Date(),
): string {
  const payload = EmailUnsubscribeTokenPayloadSchema.parse({
    v: 1,
    action: 'unsubscribe',
    huntId: input.huntId,
    userId: input.userId,
    exp: Math.floor(now.getTime() / 1000) + EMAIL_ACTION_TOKEN_TTL_SECONDS,
  });
  return signPayload(payload, secret);
}

export function verifyEmailUnsubscribeToken(
  token: string,
  secret: string,
  now: Date = new Date(),
): EmailActionTokenVerifyResult<EmailUnsubscribeTokenPayload> {
  return verifyToken(token, secret, EmailUnsubscribeTokenPayloadSchema, now);
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

export function buildEmailVoteUrl(baseUrl: string, token: string): string {
  const url = new URL('/api/email-actions/vote', `${normalizeBaseUrl(baseUrl)}/`);
  url.searchParams.set('token', token);
  return url.toString();
}

export function buildEmailUnsubscribeUrl(baseUrl: string, token: string): string {
  const url = new URL('/api/email-actions/unsubscribe', `${normalizeBaseUrl(baseUrl)}/`);
  url.searchParams.set('token', token);
  return url.toString();
}
