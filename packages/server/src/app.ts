import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { AppError, type HealthResponse, serializeError } from '@my-context/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import type { DatabaseHandle } from './modules/storage/db.js';

export interface BuildAppOptions {
  db: DatabaseHandle;
  config: AppConfig;
  staticDir?: string;
}

export function buildApp({ db, config, staticDir }: BuildAppOptions): FastifyInstance {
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

  const resolvedStaticDir = staticDir ? resolve(staticDir) : undefined;
  const hasStaticDir = resolvedStaticDir !== undefined && existsSync(resolvedStaticDir);

  if (hasStaticDir && resolvedStaticDir) {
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

    if (hasStaticDir && request.method === 'GET' && !isApiOrMcp) {
      return reply.sendFile('index.html');
    }

    const serialized = serializeError(
      new AppError('NOT_FOUND', `Route ${request.method} ${pathname} not found`),
    );
    return reply.status(serialized.statusCode).send(serialized.body);
  });

  return app;
}
