import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { AppError, type HealthResponse, serializeError } from '@my-context/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import {
  type McpAuthenticator,
  createDbTokenAuthenticator,
  registerMcpRoutes,
} from './modules/mcp/index.js';
import type { DatabaseHandle } from './modules/storage/db.js';

export interface BuildAppOptions {
  db: DatabaseHandle;
  config: AppConfig;
  staticDir?: string;
  mcpAuthenticate?: McpAuthenticator;
}

export function buildApp({
  db,
  config,
  staticDir,
  mcpAuthenticate,
}: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    trustProxy: '127.0.0.1',
    logger: config.NODE_ENV !== 'test',
  });

  app.setErrorHandler((err, _request, reply) => {
    const serialized = serializeError(err);
    if (serialized.statusCode >= 500) {
      app.log.error(err);
    }
    return reply.status(serialized.statusCode).send(serialized.body);
  });

  app.get('/healthz', async (_request, reply) => {
    const uptimeSec = Math.floor(process.uptime());
    try {
      const ok = db.ping();
      const body: HealthResponse = {
        status: ok ? 'ok' : 'error',
        db: ok ? 'ok' : 'error',
        uptimeSec,
      };
      return reply.status(ok ? 200 : 503).send(body);
    } catch {
      const body: HealthResponse = {
        status: 'error',
        db: 'error',
        uptimeSec,
      };
      return reply.status(503).send(body);
    }
  });

  registerMcpRoutes(app, {
    authenticate: mcpAuthenticate ?? createDbTokenAuthenticator(db),
  });

  const resolvedStaticDir = staticDir ? resolve(staticDir) : undefined;
  const hasStaticIndex =
    resolvedStaticDir !== undefined && existsSync(join(resolvedStaticDir, 'index.html'));

  if (hasStaticIndex && resolvedStaticDir) {
    app.register(fastifyStatic, {
      root: resolvedStaticDir,
      prefix: '/',
      wildcard: false,
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0] ?? request.url;
    const isApiOrMcp =
      pathname === '/mcp' ||
      pathname.startsWith('/mcp/') ||
      pathname === '/api' ||
      pathname.startsWith('/api/') ||
      pathname === '/healthz';
    const isAssetPath = pathname === '/assets' || pathname.startsWith('/assets/');
    const hasFileExtension = extname(pathname) !== '';
    const acceptHeader = request.headers.accept;
    const acceptsHtml =
      !acceptHeader || acceptHeader.includes('text/html') || acceptHeader.includes('*/*');

    if (
      hasStaticIndex &&
      request.method === 'GET' &&
      !isApiOrMcp &&
      !isAssetPath &&
      !hasFileExtension &&
      acceptsHtml
    ) {
      return reply.sendFile('index.html');
    }

    const serialized = serializeError(
      new AppError('NOT_FOUND', `Route ${request.method} ${pathname} not found`),
    );
    return reply.status(serialized.statusCode).send(serialized.body);
  });

  return app;
}
