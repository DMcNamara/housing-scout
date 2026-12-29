# ADR-0010: OpenTelemetry-First Distributed Tracing Routed to Sentry v11

- **Status:** Accepted
- **Related Specs:** [`specs/08-observability-security-and-ops.md`](../../specs/08-observability-security-and-ops.md)

## Context

We need end-to-end distributed traces spanning the React 19 SPA, Fastify 5 routes, PostgreSQL queries, and multi-stage Vercel AI SDK LLM calls (`apps/api` and `apps/worker`), correlated directly with error stack traces in Sentry—without vendor lock-in or duplicate span ingestion.

## Decision

1. Establish `@opentelemetry/sdk-node` (bootstrapped via `--import ./dist/instrument.js`) as the single authoritative tracing pipeline, exporting via `OTLPTraceExporter` to `Sentry.getOtlpTracesEndpoint(dsn)` (with standard OTLP / console fallbacks).
2. Initialize `@sentry/node` v11 with `enableOpenTelemetrySetup: false` and `Sentry.openTelemetryIntegration()`, leaving Sentry's own `tracesSampleRate` unset so errors bind to active OTel spans without duplicate traces.
3. Instrument Fastify with `@fastify/otel`, capture GenAI spans via `@ai-sdk/otel` (`registerTelemetry(new OpenTelemetry())`) paired with AI SDK v7 `generateText({ instructions, output: Output.object({ schema }), telemetry: { functionId, recordInputs: false, recordOutputs: false } })`, propagate W3C `traceparent` from `@sentry/react`, and flush spans cleanly on `SIGTERM` and worker exit.

## Consequences

- Vendor-neutral OTel instrumentation across HTTP, DB, and LLM stages with zero duplicate Sentry transactions and privacy-safe LLM span metadata.
