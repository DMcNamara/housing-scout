import { OpenTelemetry } from '@ai-sdk/otel';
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
const spanProcessors: SpanProcessor[] = exporter ? [new BatchSpanProcessor(exporter)] : [];

const sdk = new NodeSDK({
  serviceName: 'housing-scout-worker',
  spanProcessors,
  instrumentations: [getNodeAutoInstrumentations()],
});

sdk.start();
registerTelemetry(new OpenTelemetry());

const sentryDsn = process.env.SENTRY_DSN?.trim();
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    enableOpenTelemetrySetup: false,
    integrations: [Sentry.openTelemetryIntegration()],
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
