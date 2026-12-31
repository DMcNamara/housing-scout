export const INBOUND_ALIAS_PREFIX = 'hunt-';
export const INBOUND_ALIAS_RANDOM_LENGTH = 10;
export const INBOUND_ALIAS_RE = /^hunt-[a-z0-9]{10}$/;
export const DEFAULT_INBOUND_EMAIL_DAILY_LIMIT = 50;
export const MAX_INBOUND_EMAIL_BODY_BYTES = 2 * 1024 * 1024;

const ALPHANUMERIC_LOWER = 'abcdefghijklmnopqrstuvwxyz0123456789';

const webCrypto = (globalThis as { crypto?: { getRandomValues(array: Uint8Array): Uint8Array } })
  .crypto;

/**
 * Generates a random per-hunt forwarding alias matching `^hunt-[a-z0-9]{10}$`.
 */
export function generateInboundAlias(): string {
  if (!webCrypto) {
    throw new Error('Secure Web Crypto getRandomValues is unavailable in this runtime.');
  }
  const bytes = new Uint8Array(INBOUND_ALIAS_RANDOM_LENGTH * 2);
  let suffix = '';
  while (suffix.length < INBOUND_ALIAS_RANDOM_LENGTH) {
    webCrypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && suffix.length < INBOUND_ALIAS_RANDOM_LENGTH; i += 1) {
      const byte = bytes[i];
      if (byte === undefined || byte >= 252) continue;
      // Rejection sampling avoids modulo bias across the 36-char alphabet (252 = 7 * 36).
      suffix += ALPHANUMERIC_LOWER[byte % ALPHANUMERIC_LOWER.length];
    }
  }
  return `${INBOUND_ALIAS_PREFIX}${suffix}`;
}

/**
 * Extracts a `hunt-<10 alphanumeric>` alias from a recipient header or address list.
 * Supports `"Display Name <hunt-abc1234567+tag@inbound.example.com>"`.
 */
export function extractInboundAliasFromRecipients(
  recipients: string | readonly string[],
): string | null {
  const list = typeof recipients === 'string' ? [recipients] : recipients;
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const match = /\b(hunt-[a-z0-9]{10})(?:\+[^@\s>]*)?@/i.exec(raw);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

export function buildInboundForwardingAddress(
  alias: string,
  domain: string | undefined,
): string | null {
  const cleanDomain = domain?.trim().toLowerCase().replace(/^@+/, '');
  if (!cleanDomain) return null;
  return `${alias}@${cleanDomain}`;
}
