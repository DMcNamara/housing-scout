import * as cheerio from 'cheerio';
import { truncateUtf8Bytes } from '../text/html-to-text.js';

const MAX_EMAIL_BODY_BYTES = 32 * 1024;
const ALLOWED_GMAIL_CONFIRM_HOSTS = new Set(['mail-settings.google.com', 'mail.google.com']);

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isSafeHttpsUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Converts an email's HTML or plain-text body into compact text while preserving
 * `https://` listing links as `[label](https://...)` for the LLM email splitter.
 */
export function extractEmailListingText(input: {
  textBody?: string | null;
  htmlBody?: string | null;
}): string {
  const html = input.htmlBody?.trim();
  if (html) {
    const $ = cheerio.load(html);
    $('script, style, noscript, svg, iframe, head, object, embed').remove();

    $('a[href]').each((_idx, el) => {
      const anchor = $(el);
      const href = anchor.attr('href')?.trim() ?? '';
      const safeHref = isSafeHttpsUrl(href);
      const label = anchor.text().replace(/\s+/g, ' ').trim();
      if (!safeHref) {
        return;
      }
      if (!label) {
        anchor.replaceWith(` ${safeHref} `);
      } else if (label === safeHref) {
        anchor.replaceWith(` ${safeHref} `);
      } else {
        anchor.replaceWith(` ${label} (${safeHref}) `);
      }
    });

    $('br').replaceWith('\n');
    $('p, div, li, tr, h1, h2, h3, h4, h5, h6, section, article, table').each((_idx, el) => {
      $(el).append('\n');
    });

    const converted = normalizeWhitespace($.text());
    if (converted.length > 0) {
      return truncateUtf8Bytes(converted, MAX_EMAIL_BODY_BYTES);
    }
  }

  return truncateUtf8Bytes(normalizeWhitespace(input.textBody ?? ''), MAX_EMAIL_BODY_BYTES);
}

export interface ForwardingConfirmationDetection {
  isConfirmation: boolean;
  confirmationCode: string | null;
  confirmationUrl: string | null;
}

function extractAllowedGmailConfirmUrl(text: string): string | null {
  const matches = text.match(/https:\/\/[^\s<>)"'\]]+/gi) ?? [];
  for (const candidate of matches) {
    const cleaned = candidate.replace(/[.,;!?]+$/, '');
    try {
      const url = new URL(cleaned);
      if (
        url.protocol === 'https:' &&
        ALLOWED_GMAIL_CONFIRM_HOSTS.has(url.hostname.toLowerCase())
      ) {
        return url.toString();
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  return null;
}

/**
 * Deterministically detects Gmail automatic-forwarding confirmation emails
 * outside the LLM splitter and only extracts confirmation links hosted on
 * `mail-settings.google.com` or `mail.google.com` (never arbitrary phishing URLs).
 */
export function detectForwardingConfirmation(input: {
  from: string;
  subject: string;
  textBody?: string | null;
  htmlBody?: string | null;
}): ForwardingConfirmationDetection {
  const fromLower = input.from.toLowerCase();
  const subjectLower = input.subject.toLowerCase();
  const isFromGoogleForwarding = fromLower.includes('forwarding-noreply@google.com');
  const isConfirmSubject =
    subjectLower.includes('gmail forwarding confirmation') ||
    (subjectLower.includes('forwarding confirmation') && fromLower.includes('google.com'));

  if (!isFromGoogleForwarding && !isConfirmSubject) {
    return {
      isConfirmation: false,
      confirmationCode: null,
      confirmationUrl: null,
    };
  }

  const combined = `${input.textBody ?? ''}\n${input.htmlBody ?? ''}`;
  const codeMatch =
    /confirmation\s+code\s*:?\s*([0-9]{6,12})/i.exec(combined) ??
    /\bcode\s+is\s+([0-9]{6,12})\b/i.exec(combined);
  const confirmationCode = codeMatch?.[1] ?? null;
  const confirmationUrl = extractAllowedGmailConfirmUrl(combined);

  return {
    isConfirmation: true,
    confirmationCode,
    confirmationUrl,
  };
}
