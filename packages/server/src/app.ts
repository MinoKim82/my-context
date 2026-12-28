import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { AppError, type ErrorCode, type HealthResponse, serializeError } from '@my-context/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';
import { registerRestRoutes } from './http/index.js';
import {
  AgentTokenService,
  type GoogleOAuthClient,
  OAuthStateStore,
  OAuthTokenStore,
  SessionService,
  createGoogleOAuthClient,
} from './modules/auth/index.js';
import { type CollabService, createCollabService } from './modules/collab/index.js';
import {
  type McpAuthenticator,
  createDbTokenAuthenticator,
  registerMcpRoutes,
} from './modules/mcp/index.js';
import { type ProfileService, createProfileService } from './modules/profile/index.js';
import type { DatabaseHandle } from './modules/storage/db.js';
import {
  type DriveGateway,
  type VaultService,
  createHttpDriveGateway,
  createVaultService,
} from './modules/vault/index.js';

export interface BuildAppOptions {
  db: DatabaseHandle;
  config: AppConfig;
  staticDir?: string;
  mcpAuthenticate?: McpAuthenticator;
  driveGateway?: DriveGateway;
  googleOAuthClient?: GoogleOAuthClient;
  cacheDir?: string;
  oauthStateStore?: OAuthStateStore;
  oauthTokenStore?: OAuthTokenStore;
  sessions?: SessionService;
  agentTokens?: AgentTokenService;
  profileService?: ProfileService;
  vaultService?: VaultService;
  collabService?: CollabService;
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const { db, config, staticDir, mcpAuthenticate } = options;

  const app = Fastify({
    trustProxy: '127.0.0.1',
    logger: config.NODE_ENV !== 'test',
  });

  app.setErrorHandler((err, _request, reply) => {
    const statusCode =
      typeof err === 'object' &&
      err !== null &&
      'statusCode' in err &&
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : undefined;
    const errMessage = err instanceof Error && err.message ? err.message : 'Bad Request';

    let normalizedError: unknown = err;
    if (
      !(err instanceof AppError) &&
      statusCode !== undefined &&
      statusCode >= 400 &&
      statusCode < 500
    ) {
      let code: ErrorCode = 'VALIDATION_ERROR';
      if (statusCode === 401) {
        code = 'UNAUTHORIZED';
      } else if (statusCode === 403) {
        code = 'FORBIDDEN';
      } else if (statusCode === 404) {
        code = 'NOT_FOUND';
      } else if (statusCode === 405) {
        code = 'METHOD_NOT_ALLOWED';
      } else if (statusCode === 409) {
        code = 'CONFLICT';
      }
      normalizedError = new AppError(code, errMessage, { statusCode });
    }

    const serialized = serializeError(normalizedError);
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

  const oauthClient = options.googleOAuthClient ?? createGoogleOAuthClient();
  const oauthStateStore = options.oauthStateStore ?? new OAuthStateStore();
  const oauthTokenStore =
    options.oauthTokenStore ?? new OAuthTokenStore(db, config.TOKEN_ENCRYPTION_KEY);
  const sessions = options.sessions ?? new SessionService(db);
  const agentTokens = options.agentTokens ?? new AgentTokenService(db);
  const profileService = options.profileService ?? createProfileService(db);
  const collabService = options.collabService ?? createCollabService(db);

  const driveGateway =
    options.driveGateway ??
    createHttpDriveGateway({
      getAccessToken: async () => {
        if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
          throw new AppError(
            'DRIVE_UNAVAILABLE',
            'Google OAuth client credentials are not configured',
          );
        }
        return oauthTokenStore.getValidAccessToken(oauthClient, {
          clientId: config.GOOGLE_CLIENT_ID,
          clientSecret: config.GOOGLE_CLIENT_SECRET,
        });
      },
    });

  const cacheDir = options.cacheDir ?? join(config.DATA_DIR, 'cache');
  const vaultService =
    options.vaultService ??
    createVaultService({
      db,
      drive: driveGateway,
      cacheDir,
      rootFolderId: config.DRIVE_ROOT_FOLDER_ID,
    });

  registerRestRoutes(app, {
    config,
    oauthClient,
    oauthStateStore,
    oauthTokenStore,
    sessions,
    agentTokens,
    profile: profileService,
    vault: vaultService,
    collab: collabService,
  });

  registerMcpRoutes(app, {
    authenticate: mcpAuthenticate ?? createDbTokenAuthenticator(db),
    services: {
      profile: profileService,
      vault: vaultService,
      collab: collabService,
    },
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
