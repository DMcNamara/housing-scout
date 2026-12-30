import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import { HealthResponseSchema } from '@housing-scout/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

export interface BuildAppOptions {
  checkHealth: () => Promise<boolean>;
  staticDistDir?: string;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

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
