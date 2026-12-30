import type { Context } from '@opentelemetry/api';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';

// `@fastify/otel` records the full request URL (query included) as `url.path`.
const REDACTED_URL_ATTRIBUTES = [
  'url.full',
  'url.path',
  'url.query',
  'http.target',
  'http.url',
] as const;

/**
 * Redacts `?token=` query parameter values from URLs or query strings so vote,
 * unsubscribe, or other sensitive tokens never leak into logs, OTel spans, or Sentry.
 */
export function redactTokenFromUrl(rawUrl: string): string {
  if (!rawUrl.includes('token=')) {
    return rawUrl;
  }
  return rawUrl.replace(/((?:^|[?&])token=)[^&#\s]*/gi, '$1[REDACTED]');
}

/**
 * Wraps an inner OTel SpanProcessor and scrubs `?token=` values from HTTP/URL
 * span attributes before export.
 */
export class TokenScrubbingSpanProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}

  onStart(span: Span, parentContext: Context): void {
    this.inner.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    const attrs = span.attributes as Record<string, unknown>;
    for (const key of REDACTED_URL_ATTRIBUTES) {
      const value = attrs[key];
      if (typeof value === 'string') {
        attrs[key] = redactTokenFromUrl(value);
      }
    }
    this.inner.onEnd(span);
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
}
