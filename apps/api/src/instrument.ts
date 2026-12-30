import { OpenTelemetry } from '@ai-sdk/otel';
import { FastifyOtelInstrumentation } from '@fastify/otel';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  type SpanExporter,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import * as Sentry from '@sentry/node';
import { registerTelemetry } from 'ai';
import { redactTokenFromUrl, TokenScrubbingSpanProcessor } from './telemetry/scrub.js';

function isHealthCheckUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url === '/health' || url.startsWith('/health?');
}

function resolveSpanExporter(): SpanExporter | null {
  const sentryDsn = process.env.SENTRY_DSN?.trim();
  if (sentryDsn) {
    const endpoint = Sentry.getOtlpTracesEndpoint(sentryDsn);
    if (endpoint) {
      return new OTLPTraceExporter({
        url: endpoint.url,
        headers: endpoint.headers,
      });
    }
  }

  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  if (otlpEndpoint) {
    return new OTLPTraceExporter({ url: otlpEndpoint });
  }

  if (process.env.OTEL_LOG_CONSOLE === 'true') {
    return new ConsoleSpanExporter();
  }

  return null;
}

const exporter = resolveSpanExporter();
const spanProcessors: SpanProcessor[] = exporter
  ? [new TokenScrubbingSpanProcessor(new BatchSpanProcessor(exporter))]
  : [];

const sdk = new NodeSDK({
  serviceName: 'housing-scout-api',
  spanProcessors,
  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (req) => isHealthCheckUrl(req.url),
      },
    }),
    new FastifyOtelInstrumentation({
      registerOnInitialization: true,
      recordExceptions: false,
      ignorePaths: (routeOpts) => isHealthCheckUrl(routeOpts.url),
    }),
  ],
});

sdk.start();
registerTelemetry(new OpenTelemetry());

const sentryDsn = process.env.SENTRY_DSN?.trim();
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    // Keep OpenTelemetry as the sole tracing pipeline (no duplicate Sentry transactions).
    enableOpenTelemetrySetup: false,
    integrations: [Sentry.openTelemetryIntegration()],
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

let shutdownPromise: Promise<void> | null = null;

export function shutdownTelemetry(): Promise<void> {
  if (!shutdownPromise) {
    shutdownPromise = (async () => {
      await sdk.shutdown();
      await Sentry.flush(2000);
    })();
  }
  return shutdownPromise;
}
