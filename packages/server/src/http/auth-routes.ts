import { AppError } from '@my-context/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import {
  type GoogleOAuthClient,
  type OAuthStateStore,
  type OAuthTokenStore,
  type SessionService,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  isAllowedEmail,
} from '../modules/auth/index.js';
import {
  extractSessionToken,
  parseWithSchema,
  requireSession,
  verifyMutationSecurity,
} from './auth-guard.js';

export interface AuthRoutesDeps {
  config: AppConfig;
  oauthClient: GoogleOAuthClient;
  oauthStateStore: OAuthStateStore;
  oauthTokenStore: OAuthTokenStore;
  sessions: SessionService;
}

const startQuerySchema = z.object({
  mode: z.enum(['redirect', 'json']).optional(),
  redirectTo: z.string().min(1).optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

function isSecureCookie(publicBaseUrl: string): boolean {
  try {
    return new URL(publicBaseUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function buildCallbackUri(publicBaseUrl: string): string {
  return `${publicBaseUrl}/api/auth/google/callback`;
}

function prefersJsonOnly(acceptHeader: string | undefined): boolean {
  if (!acceptHeader) {
    return false;
  }
  const lower = acceptHeader.toLowerCase();
  return lower.includes('application/json') && !lower.includes('text/html');
}

function requireGoogleCredentials(config: AppConfig): { clientId: string; clientSecret: string } {
  if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
    throw new AppError('VALIDATION_ERROR', 'Google OAuth client credentials are not configured');
  }
  return {
    clientId: config.GOOGLE_CLIENT_ID,
    clientSecret: config.GOOGLE_CLIENT_SECRET,
  };
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRoutesDeps): void {
  const { config, oauthClient, oauthStateStore, oauthTokenStore, sessions } = deps;
  const secureCookie = isSecureCookie(config.PUBLIC_BASE_URL);
  const redirectUri = buildCallbackUri(config.PUBLIC_BASE_URL);

  app.get('/api/auth/google/start', async (request, reply) => {
    const { clientId } = requireGoogleCredentials(config);
    const query = parseWithSchema(startQuerySchema, request.query, 'query');
    const stateEntry = oauthStateStore.issue({ redirectTo: query.redirectTo });
    const authorizationUrl = oauthClient.createAuthorizationUrl({
      clientId,
      redirectUri,
      state: stateEntry.state,
      codeChallenge: stateEntry.codeChallenge,
    });

    if (query.mode === 'json') {
      return reply.status(200).send({
        url: authorizationUrl,
        state: stateEntry.state,
      });
    }

    return reply.redirect(authorizationUrl);
  });

  app.get('/api/auth/google/callback', async (request, reply) => {
    const jsonOnly = prefersJsonOnly(
      typeof request.headers.accept === 'string' ? request.headers.accept : undefined,
    );
    const query = parseWithSchema(callbackQuerySchema, request.query, 'query');

    if (query.error) {
      if (query.state) {
        oauthStateStore.consume(query.state);
      }
      if (!jsonOnly) {
        return reply.redirect('/login?error=oauth_failed');
      }
      throw new AppError('UNAUTHORIZED', `Google OAuth authorization failed: ${query.error}`);
    }

    if (!query.code || !query.state) {
      if (!jsonOnly) {
        return reply.redirect('/login?error=invalid_state');
      }
      throw new AppError('VALIDATION_ERROR', 'Missing OAuth code or state parameter');
    }

    const stateEntry = oauthStateStore.consume(query.state);
    if (!stateEntry) {
      if (!jsonOnly) {
        return reply.redirect('/login?error=invalid_state');
      }
      throw new AppError('UNAUTHORIZED', 'Invalid or expired OAuth state');
    }

    const { clientId, clientSecret } = requireGoogleCredentials(config);
    let tokenResponse: Awaited<ReturnType<GoogleOAuthClient['exchangeCodeForTokens']>>;
    let userInfo: Awaited<ReturnType<GoogleOAuthClient['fetchUserInfo']>>;
    try {
      tokenResponse = await oauthClient.exchangeCodeForTokens({
        clientId,
        clientSecret,
        redirectUri,
        code: query.code,
        codeVerifier: stateEntry.codeVerifier,
      });
      userInfo = await oauthClient.fetchUserInfo(tokenResponse.accessToken);
    } catch (err) {
      if (!jsonOnly) {
        return reply.redirect('/login?error=oauth_failed');
      }
      throw err;
    }

    if (!isAllowedEmail(userInfo.email, config.ALLOWED_EMAILS)) {
      if (!jsonOnly) {
        return reply.redirect('/login?error=forbidden');
      }
      throw new AppError('FORBIDDEN', 'Google account is not in the allowed email list');
    }

    oauthTokenStore.saveTokens({
      email: userInfo.email,
      accessToken: tokenResponse.accessToken,
      refreshToken: tokenResponse.refreshToken,
      scope: tokenResponse.scope,
      expiresAt: tokenResponse.expiresAt,
    });

    const created = sessions.createSession(userInfo.email);
    const expiresAtMs = Date.parse(created.session.expiresAt);
    const maxAgeSec = Number.isFinite(expiresAtMs)
      ? Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000))
      : 0;

    reply.header(
      'Set-Cookie',
      buildSessionCookieHeader(created.rawToken, {
        secure: secureCookie,
        maxAgeSec,
      }),
    );

    const target = stateEntry.redirectTo ?? '/';
    return reply.redirect(target);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const rawToken = extractSessionToken(request);
    if (rawToken) {
      const session = sessions.verifySession(rawToken);
      if (session) {
        verifyMutationSecurity(request, session, config.PUBLIC_BASE_URL);
        sessions.revokeSession(rawToken);
      }
    }

    reply.header('Set-Cookie', buildClearSessionCookieHeader({ secure: secureCookie }));
    return reply.status(200).send({ ok: true });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const { session } = requireSession(request, sessions);
    return reply.status(200).send({
      email: session.email,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
      oauth: oauthTokenStore.getStatus(),
    });
  });
}
