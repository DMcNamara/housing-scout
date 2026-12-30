import type { FastifyReply } from 'fastify';

export function sendApiError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  requestId: string,
) {
  return reply.code(statusCode).send({
    error: {
      code,
      message,
      requestId,
    },
  });
}
