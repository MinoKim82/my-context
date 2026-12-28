import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AppError, serializeError } from '@my-context/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createMcpServer } from './server.js';
import type { McpAuthenticator, McpServices } from './types.js';

export interface RegisterMcpRoutesOptions {
  authenticate: McpAuthenticator;
  services?: McpServices;
}

const BEARER_HEADER_REGEX = /^Bearer +(\S+)$/i;

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = BEARER_HEADER_REGEX.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

function sendMethodNotAllowed(_request: FastifyRequest, reply: FastifyReply) {
  const serialized = serializeError(
    new AppError('METHOD_NOT_ALLOWED', 'Method Not Allowed. Use POST /mcp.'),
  );
  return reply.header('Allow', 'POST').status(serialized.statusCode).send(serialized.body);
}

export function registerMcpRoutes(app: FastifyInstance, options: RegisterMcpRoutesOptions): void {
  const { authenticate, services } = options;

  app.post('/mcp', async (request, reply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      const serialized = serializeError(
        new AppError('UNAUTHORIZED', 'Missing or invalid Authorization header'),
      );
      return reply
        .header('WWW-Authenticate', 'Bearer')
        .status(serialized.statusCode)
        .send(serialized.body);
    }

    const authContext = await authenticate(token);
    if (!authContext) {
      const serialized = serializeError(
        new AppError('UNAUTHORIZED', 'Invalid or revoked Bearer token'),
      );
      return reply
        .header('WWW-Authenticate', 'Bearer')
        .status(serialized.statusCode)
        .send(serialized.body);
    }

    const server = createMcpServer(authContext, services);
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

    let hijacked = false;
    try {
      await server.connect(transport);
      reply.hijack();
      hijacked = true;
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
      const serialized = serializeError(err);
      if (!hijacked) {
        return reply.status(serialized.statusCode).send(serialized.body);
      }
      if (!reply.raw.headersSent) {
        reply.raw.statusCode = serialized.statusCode;
        reply.raw.setHeader('content-type', 'application/json; charset=utf-8');
        reply.raw.end(JSON.stringify(serialized.body));
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  app.get('/mcp', sendMethodNotAllowed);
  app.delete('/mcp', sendMethodNotAllowed);
}
