import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import type { Database } from '@housing-scout/db';
import type {
  AdapterRegistry,
  evaluateCandidate as defaultEvaluateCandidate,
  fetchSafeListingUrl as defaultFetchSafeListingUrl,
  SynthesizePreferencesFn,
} from '@housing-scout/pipeline';
import { HealthResponseSchema } from '@housing-scout/shared';
import * as Sentry from '@sentry/node';
import { fromNodeHeaders } from 'better-auth/node';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { AuthInstance } from './auth.js';
import type { EmailSender } from './email/sender.js';
import { sendApiError } from './http/errors.js';
import { createRequireAuth } from './middleware/auth.js';
import { registerEmailActionRoutes } from './routes/email-actions.js';
import { registerHuntRoutes } from './routes/hunts.js';
import { registerListingRoutes } from './routes/listings.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerOpsMonitoringRoutes } from './routes/ops-monitoring.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { redactTokenFromUrl } from './telemetry/scrub.js';

export interface BuildAppOptions {
  checkHealth: () => Promise<boolean>;
  auth?: AuthInstance;
  db?: Database;
  emailSender?: EmailSender;
  synthesizePreferences?: SynthesizePreferencesFn;
  evaluateCandidate?: typeof defaultEvaluateCandidate;
  fetchListingUrl?: typeof defaultFetchSafeListingUrl;
  adapters?: AdapterRegistry;
  appBaseUrl?: string;
  emailActionSecret?: string;
  inboundEmailWebhookSecret?: string;
  resendWebhookSecret?: string;
  inboundEmailDomain?: string;
  inboundEmailDailyLimit?: number;
  onInboundEmailStored?: (event: { huntId: string; emailId: string }) => Promise<void> | void;
  now?: () => Date;
  staticDistDir?: string;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    // Trust only the immediate peer (Cloud Run's front end), so `request.ip` is the address it
    // appended rather than a client-supplied one. Fastify ignores numeric hop counts.
    trustProxy: (_address, hop) => hop === 0,
    logger: options.logger
      ? {
          serializers: {
            req(req) {
              return {
                method: req.method,
                url: redactTokenFromUrl(req.url),
                hostname: req.hostname,
                remoteAddress: req.ip,
              };
            },
          },
        }
      : false,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, {
    origin: true,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'traceparent', 'sentry-trace', 'baggage'],
  });

  app.setErrorHandler((error, request, reply) => {
    const errWithCode = error as { code?: string; statusCode?: number; message?: string };
    if (hasZodFastifySchemaValidationErrors(error) || errWithCode.code === 'FST_ERR_VALIDATION') {
      return sendApiError(
        reply,
        400,
        'VALIDATION_ERROR',
        errWithCode.message || 'Invalid request input.',
        request.id,
      );
    }

    const statusCode =
      typeof errWithCode.statusCode === 'number' &&
      errWithCode.statusCode >= 400 &&
      errWithCode.statusCode < 600
        ? errWithCode.statusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error }, 'Unhandled API error');
      Sentry.captureException(error);
      return sendApiError(
        reply,
        statusCode,
        'INTERNAL_ERROR',
        'Something went wrong on our server. Please try again.',
        request.id,
      );
    }

    return sendApiError(
      reply,
      statusCode,
      errWithCode.code ?? 'REQUEST_ERROR',
      errWithCode.message || 'Request failed.',
      request.id,
    );
  });

  app.route({
    method: 'GET',
    url: '/health',
    schema: {
      response: {
        200: HealthResponseSchema,
        503: HealthResponseSchema,
      },
    },
    handler: async (_req, reply) => {
      const ok = await options.checkHealth();
      if (!ok) {
        return reply.code(503).send({ status: 'error', database: 'down' });
      }
      return reply.code(200).send({ status: 'ok', database: 'up' });
    },
  });

  if (options.db) {
    registerEmailActionRoutes(app, {
      db: options.db,
      emailActionSecret: options.emailActionSecret,
      appBaseUrl: options.appBaseUrl,
      now: options.now,
    });
    registerWebhookRoutes(app, {
      db: options.db,
      emailSender: options.emailSender,
      appBaseUrl: options.appBaseUrl,
      inboundEmailWebhookSecret: options.inboundEmailWebhookSecret,
      resendWebhookSecret: options.resendWebhookSecret,
      inboundEmailDailyLimit: options.inboundEmailDailyLimit,
      onInboundEmailStored: options.onInboundEmailStored,
      now: options.now,
    });
  }

  if (options.auth) {
    const auth = options.auth;
    const requireAuth = createRequireAuth(auth);

    app.route({
      method: ['GET', 'POST'],
      url: '/api/auth/*',
      async handler(request, reply) {
        const protocol = request.protocol || 'http';
        const host = request.headers.host || 'localhost:3000';
        const url = new URL(request.url, `${protocol}://${host}`);
        const headers = fromNodeHeaders(request.headers);

        const webReq = new Request(url.toString(), {
          method: request.method,
          headers,
          ...(request.method !== 'GET' && request.method !== 'HEAD' && request.body !== undefined
            ? { body: JSON.stringify(request.body) }
            : {}),
        });

        const response = await auth.handler(webReq);

        reply.status(response.status);
        const setCookies = response.headers.getSetCookie();
        if (setCookies.length > 0) {
          reply.header('set-cookie', setCookies);
        }
        response.headers.forEach((value, key) => {
          if (key.toLowerCase() !== 'set-cookie') {
            reply.header(key, value);
          }
        });

        const body = response.body ? await response.text() : null;
        return reply.send(body);
      },
    });

    app.route({
      method: 'GET',
      url: '/api/me',
      preValidation: [requireAuth],
      async handler(request, reply) {
        return reply.code(200).send({ user: request.authUser });
      },
    });

    if (options.db) {
      registerHuntRoutes(app, {
        db: options.db,
        requireAuth,
        synthesizePreferences: options.synthesizePreferences,
      });
      registerListingRoutes(app, {
        db: options.db,
        requireAuth,
        evaluateCandidate: options.evaluateCandidate,
        fetchListingUrl: options.fetchListingUrl,
      });
      registerMemberRoutes(app, {
        db: options.db,
        requireAuth,
        emailSender: options.emailSender,
        appBaseUrl: options.appBaseUrl,
      });
      registerOpsMonitoringRoutes(app, { db: options.db, requireAuth });
      registerOpsRoutes(app, {
        db: options.db,
        requireAuth,
        adapters: options.adapters,
        evaluateCandidate: options.evaluateCandidate,
        inboundEmailDomain: options.inboundEmailDomain,
        inboundEmailDailyLimit: options.inboundEmailDailyLimit,
        now: options.now,
      });
    }
  }

  if (options.staticDistDir && fs.existsSync(options.staticDistDir)) {
    const resolvedRoot = path.resolve(options.staticDistDir);
    await app.register(fastifyStatic, {
      root: resolvedRoot,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      const url = req.url;
      if (
        url === '/api' ||
        url.startsWith('/api/') ||
        url.startsWith('/api?') ||
        url === '/health' ||
        url.startsWith('/health?')
      ) {
        return sendApiError(reply, 404, 'NOT_FOUND', 'Route not found.', req.id);
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
