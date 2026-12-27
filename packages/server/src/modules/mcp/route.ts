import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AppError, serializeError } from '@my-context/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createMcpServer } from './server.js';
import type { McpAuthenticator } from './types.js';

export interface RegisterMcpRoutesOptions {
  authenticate: McpAuthenticator;
}

const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = BEARER_HEADER_REGEX.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

function sendMethodNotAllowed(_request: FastifyRequest, reply: FastifyReply) {
  return reply
    .header('Allow', 'POST')
    .status(405)
    .send({
      error: {
        code: 'METHOD_NOT_ALLOWED',
        message: 'Method Not Allowed. Use POST /mcp.',
      },
    });
}

export function registerMcpRoutes(app: FastifyInstance, options: RegisterMcpRoutesOptions): void {
  const { authenticate } = options;

  app.post('/mcp', async (request, reply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      const serialized = serializeError(
        new AppError('UNAUTHORIZED', 'Missing or invalid Authorization header'),
      );
      return reply.status(serialized.statusCode).send(serialized.body);
    }

    const authContext = await authenticate(token);
    if (!authContext) {
      const serialized = serializeError(
        new AppError('UNAUTHORIZED', 'Invalid or revoked Bearer token'),
      );
      return reply.status(serialized.statusCode).send(serialized.body);
    }

    const server = createMcpServer(authContext);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    let closed = false;
    const closeResources = async (): Promise<void> => {
      if (closed) {
        return;
      }
      closed = true;
      await Promise.allSettled([transport.close(), server.close()]);
    };

    try {
      await server.connect(transport);
      reply.hijack();
      reply.raw.once('close', () => {
        void closeResources();
      });

      await transport.handleRequest(request.raw, reply.raw, request.body);

      if (reply.raw.writableEnded) {
        await closeResources();
      }
    } catch (err) {
      request.log.error(err);
      await closeResources();
      if (!reply.raw.headersSent) {
        const serialized = serializeError(err);
        reply.raw.statusCode = serialized.statusCode;
        reply.raw.setHeader('content-type', 'application/json; charset=utf-8');
        reply.raw.end(JSON.stringify(serialized.body));
      }
    }
  });

  app.get('/mcp', sendMethodNotAllowed);
  app.delete('/mcp', sendMethodNotAllowed);
}
