import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { HealthResponseSchema } from '@housing-scout/shared';
import * as Sentry from '@sentry/node';
import { fromNodeHeaders } from 'better-auth/node';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { AuthInstance } from './auth.js';
import { redactTokenFromUrl } from './telemetry/scrub.js';

export interface BuildAppOptions {
  checkHealth: () => Promise<boolean>;
  auth?: AuthInstance;
  staticDistDir?: string;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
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

  Sentry.setupFastifyErrorHandler(app);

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

  if (options.auth) {
    const auth = options.auth;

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
      async handler(request, reply) {
        const session = await auth.api.getSession({
          headers: fromNodeHeaders(request.headers),
        });
        if (!session) {
          return reply.code(401).send({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Sign in required.',
              requestId: request.id,
            },
          });
        }
        return reply.code(200).send({ user: session.user });
      },
    });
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
        return reply.code(404).send({
          error: {
            code: 'NOT_FOUND',
            message: 'Route not found.',
            requestId: req.id,
          },
        });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
