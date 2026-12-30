import * as Sentry from '@sentry/react';

function redactTokenFromUrl(rawUrl: string): string {
  if (!rawUrl.includes('token=')) {
    return rawUrl;
  }
  return rawUrl.replace(/([?&]token=)[^&#\s]*/gi, '$1[REDACTED]');
}

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return;

  Sentry.init({
    dsn,
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: 0.2,
    tracePropagationTargets: [/^\//, /^https?:\/\/localhost/],
    beforeSend(event) {
      if (event.request?.url) {
        event.request.url = redactTokenFromUrl(event.request.url);
      }
      if (event.breadcrumbs) {
        for (const breadcrumb of event.breadcrumbs) {
          if (typeof breadcrumb.data?.url === 'string') {
            breadcrumb.data.url = redactTokenFromUrl(breadcrumb.data.url);
          }
        }
      }
      return event;
    },
  });
}
