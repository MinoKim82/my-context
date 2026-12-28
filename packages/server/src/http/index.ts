import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type {
  AgentTokenService,
  GoogleOAuthClient,
  OAuthStateStore,
  OAuthTokenStore,
  SessionService,
} from '../modules/auth/index.js';
import type { CollabService } from '../modules/collab/index.js';
import type { ProfileService } from '../modules/profile/index.js';
import type { VaultService } from '../modules/vault/index.js';
import { createSessionGuard } from './auth-guard.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerCollabRoutes } from './collab-routes.js';
import { registerProfileRoutes } from './profile-routes.js';
import { registerTokenRoutes } from './token-routes.js';
import { registerVaultRoutes } from './vault-routes.js';

export interface RestRoutesDeps {
  config: AppConfig;
  oauthClient: GoogleOAuthClient;
  oauthStateStore: OAuthStateStore;
  oauthTokenStore: OAuthTokenStore;
  sessions: SessionService;
  agentTokens: AgentTokenService;
  profile: ProfileService;
  vault: VaultService;
  collab: CollabService;
}

export function registerRestRoutes(app: FastifyInstance, deps: RestRoutesDeps): void {
  const sessionGuard = createSessionGuard({
    sessions: deps.sessions,
    publicBaseUrl: deps.config.PUBLIC_BASE_URL,
  });

  registerAuthRoutes(app, {
    config: deps.config,
    oauthClient: deps.oauthClient,
    oauthStateStore: deps.oauthStateStore,
    oauthTokenStore: deps.oauthTokenStore,
    sessions: deps.sessions,
  });

  registerProfileRoutes(app, {
    profile: deps.profile,
    sessionGuard,
  });

  registerVaultRoutes(app, {
    vault: deps.vault,
    sessionGuard,
  });

  registerCollabRoutes(app, {
    collab: deps.collab,
    sessionGuard,
  });

  registerTokenRoutes(app, {
    agentTokens: deps.agentTokens,
    sessionGuard,
  });
}

export * from './auth-guard.js';
export * from './auth-routes.js';
export * from './collab-routes.js';
export * from './profile-routes.js';
export * from './token-routes.js';
export * from './vault-routes.js';
