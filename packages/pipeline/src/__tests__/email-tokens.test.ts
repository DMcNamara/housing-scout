import { afterEach, describe, expect, it } from 'vitest';
import {
  buildEmailUnsubscribeUrl,
  buildEmailVoteUrl,
  EMAIL_ACTION_TOKEN_TTL_SECONDS,
  resolveEmailActionSecret,
  signEmailUnsubscribeToken,
  signEmailVoteToken,
  verifyEmailUnsubscribeToken,
  verifyEmailVoteToken,
} from '../email/tokens.js';

const SECRET = 'unit-test-email-action-secret-32-chars-minimum';
const HUNT_ID = '01950000-0000-7000-8000-000000000001';
const LISTING_ID = '01950000-0000-7000-8000-000000000002';
const USER_ID = 'user-abc-123';

describe('7-day HMAC email action tokens (ADR-0004)', () => {
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_ACTION_SECRET: process.env.EMAIL_ACTION_SECRET,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  };

  afterEach(() => {
    process.env.NODE_ENV = originalEnv.NODE_ENV;
    if (originalEnv.EMAIL_ACTION_SECRET === undefined) {
      delete process.env.EMAIL_ACTION_SECRET;
    } else {
      process.env.EMAIL_ACTION_SECRET = originalEnv.EMAIL_ACTION_SECRET;
    }
    if (originalEnv.BETTER_AUTH_SECRET === undefined) {
      delete process.env.BETTER_AUTH_SECRET;
    } else {
      process.env.BETTER_AUTH_SECRET = originalEnv.BETTER_AUTH_SECRET;
    }
  });

  it('round-trips vote and unsubscribe tokens and builds URLs', () => {
    const now = new Date('2027-01-15T13:00:00.000Z');
    const voteToken = signEmailVoteToken(
      { huntId: HUNT_ID, listingId: LISTING_ID, userId: USER_ID, rating: 'interested' },
      SECRET,
      now,
    );
    const voteResult = verifyEmailVoteToken(voteToken, SECRET, now);
    expect(voteResult).toEqual({
      ok: true,
      payload: {
        v: 1,
        action: 'vote',
        huntId: HUNT_ID,
        listingId: LISTING_ID,
        userId: USER_ID,
        rating: 'interested',
        exp: Math.floor(now.getTime() / 1000) + EMAIL_ACTION_TOKEN_TTL_SECONDS,
      },
    });

    const unsubToken = signEmailUnsubscribeToken({ huntId: HUNT_ID, userId: USER_ID }, SECRET, now);
    const unsubResult = verifyEmailUnsubscribeToken(unsubToken, SECRET, now);
    expect(unsubResult).toEqual({
      ok: true,
      payload: {
        v: 1,
        action: 'unsubscribe',
        huntId: HUNT_ID,
        userId: USER_ID,
        exp: Math.floor(now.getTime() / 1000) + EMAIL_ACTION_TOKEN_TTL_SECONDS,
      },
    });

    expect(buildEmailVoteUrl('https://housingscout.app/', voteToken)).toBe(
      `https://housingscout.app/api/email-actions/vote?token=${encodeURIComponent(voteToken)}`,
    );
    expect(buildEmailUnsubscribeUrl('https://housingscout.app/', unsubToken)).toBe(
      `https://housingscout.app/api/email-actions/unsubscribe?token=${encodeURIComponent(unsubToken)}`,
    );
  });

  it('enforces exact 7-day TTL (604,800s valid, 604,801s expired)', () => {
    const issuedAt = new Date('2027-01-15T13:00:00.000Z');
    const token = signEmailVoteToken(
      { huntId: HUNT_ID, listingId: LISTING_ID, userId: USER_ID, rating: 'maybe' },
      SECRET,
      issuedAt,
    );

    const exactBoundary = new Date(issuedAt.getTime() + EMAIL_ACTION_TOKEN_TTL_SECONDS * 1000);
    expect(verifyEmailVoteToken(token, SECRET, exactBoundary).ok).toBe(true);

    const oneSecondPast = new Date(
      issuedAt.getTime() + (EMAIL_ACTION_TOKEN_TTL_SECONDS + 1) * 1000,
    );
    expect(verifyEmailVoteToken(token, SECRET, oneSecondPast)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('rejects tampered payloads, tampered signatures, wrong secrets, malformed tokens, and cross-action replay', () => {
    const now = new Date('2027-01-15T13:00:00.000Z');
    const voteToken = signEmailVoteToken(
      { huntId: HUNT_ID, listingId: LISTING_ID, userId: USER_ID, rating: 'not_a_fit' },
      SECRET,
      now,
    );
    const unsubToken = signEmailUnsubscribeToken({ huntId: HUNT_ID, userId: USER_ID }, SECRET, now);

    const [encodedPayload, encodedSig] = voteToken.split('.') as [string, string];
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        action: 'vote',
        huntId: HUNT_ID,
        listingId: LISTING_ID,
        userId: USER_ID,
        rating: 'interested',
        exp: Math.floor(now.getTime() / 1000) + EMAIL_ACTION_TOKEN_TTL_SECONDS,
      }),
      'utf8',
    ).toString('base64url');
    expect(verifyEmailVoteToken(`${tamperedPayload}.${encodedSig}`, SECRET, now)).toEqual({
      ok: false,
      reason: 'invalid',
    });

    const flippedChar = encodedSig.endsWith('A') ? 'B' : 'A';
    expect(
      verifyEmailVoteToken(
        `${encodedPayload}.${encodedSig.slice(0, -1)}${flippedChar}`,
        SECRET,
        now,
      ),
    ).toEqual({
      ok: false,
      reason: 'invalid',
    });

    expect(verifyEmailVoteToken(voteToken, `${SECRET}-other`, now)).toEqual({
      ok: false,
      reason: 'invalid',
    });

    for (const bad of ['', 'abc', 'a.b.c', 'not*base64.sig', '.sig', 'payload.']) {
      expect(verifyEmailVoteToken(bad, SECRET, now)).toEqual({ ok: false, reason: 'invalid' });
    }

    // Cross-action replay must fail
    expect(verifyEmailUnsubscribeToken(voteToken, SECRET, now)).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(verifyEmailVoteToken(unsubToken, SECRET, now)).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('enforces secret presence and minimum length in production', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.EMAIL_ACTION_SECRET;
    delete process.env.BETTER_AUTH_SECRET;
    expect(resolveEmailActionSecret().length).toBeGreaterThanOrEqual(32);

    process.env.NODE_ENV = 'production';
    expect(() => resolveEmailActionSecret()).toThrow(/must be configured in production/);

    process.env.EMAIL_ACTION_SECRET = 'too-short';
    expect(() => resolveEmailActionSecret()).toThrow(/at least 32 characters/);

    process.env.BETTER_AUTH_SECRET = 'better-auth-secret-32-bytes-minimum-value';
    delete process.env.EMAIL_ACTION_SECRET;
    expect(resolveEmailActionSecret()).toBe('better-auth-secret-32-bytes-minimum-value');

    // A blank `EMAIL_ACTION_SECRET=` line (as in .env.example) must not disable the fallback.
    process.env.EMAIL_ACTION_SECRET = '';
    expect(resolveEmailActionSecret()).toBe('better-auth-secret-32-bytes-minimum-value');
    process.env.NODE_ENV = 'development';
    expect(resolveEmailActionSecret()).toBe('better-auth-secret-32-bytes-minimum-value');
  });
});
