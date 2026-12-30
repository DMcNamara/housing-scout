import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { describe, expect, it, vi } from 'vitest';
import { redactTokenFromUrl, TokenScrubbingSpanProcessor } from '../telemetry/scrub.js';

describe('Telemetry token scrubbing', () => {
  it('redacts token query parameter values while preserving path and other params', () => {
    expect(redactTokenFromUrl('/api/email-actions/vote?token=secret123&rating=interested')).toBe(
      '/api/email-actions/vote?token=[REDACTED]&rating=interested',
    );

    expect(
      redactTokenFromUrl(
        'https://housingscout.app/api/email-actions/unsubscribe?foo=1&token=abc-999#top',
      ),
    ).toBe('https://housingscout.app/api/email-actions/unsubscribe?foo=1&token=[REDACTED]#top');

    expect(redactTokenFromUrl('/health')).toBe('/health');
    expect(redactTokenFromUrl('token=secret123&foo=1')).toBe('token=[REDACTED]&foo=1');
  });

  it('scrubs URL attributes inside TokenScrubbingSpanProcessor before exporting', () => {
    const inner: SpanProcessor = {
      onStart: vi.fn(),
      onEnd: vi.fn(),
      forceFlush: vi.fn(async () => {}),
      shutdown: vi.fn(async () => {}),
    };

    const processor = new TokenScrubbingSpanProcessor(inner);
    const fakeSpan = {
      attributes: {
        'url.full': 'https://housingscout.app/api/email-actions/vote?token=topsecret',
        'url.path': '/api/email-actions/vote?token=topsecret',
        'url.query': 'token=topsecret&source=email',
        'http.target': '/api/email-actions/vote?token=topsecret',
        'http.url': 'https://housingscout.app/api/email-actions/vote?token=topsecret',
        'http.method': 'GET',
      },
    } as unknown as ReadableSpan;

    processor.onEnd(fakeSpan);

    expect(inner.onEnd).toHaveBeenCalledTimes(1);
    expect(fakeSpan.attributes['url.full']).toBe(
      'https://housingscout.app/api/email-actions/vote?token=[REDACTED]',
    );
    expect(fakeSpan.attributes['url.path']).toBe('/api/email-actions/vote?token=[REDACTED]');
    expect(fakeSpan.attributes['url.query']).toBe('token=[REDACTED]&source=email');
    expect(fakeSpan.attributes['http.target']).toBe('/api/email-actions/vote?token=[REDACTED]');
    expect(fakeSpan.attributes['http.url']).toBe(
      'https://housingscout.app/api/email-actions/vote?token=[REDACTED]',
    );
    expect(fakeSpan.attributes['http.method']).toBe('GET');
  });
});
