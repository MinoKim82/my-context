import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@my-context/shared';
import { z } from 'zod';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';

const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_STATE_ENTRIES = 1000;

export const DEFAULT_GOOGLE_OAUTH_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/drive',
] as const;

export interface GoogleAuthorizationUrlParams {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes?: readonly string[];
}

export interface GoogleTokenExchangeParams {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
}

export interface GoogleTokenRefreshParams {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface GoogleTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresInSec?: number;
  expiresAt?: string;
  scope?: string;
  tokenType?: string;
}

export interface GoogleUserInfo {
  email: string;
  emailVerified: boolean;
  sub?: string;
  name?: string;
  picture?: string;
}

export interface GoogleOAuthClient {
  createAuthorizationUrl(params: GoogleAuthorizationUrlParams): string;
  exchangeCodeForTokens(params: GoogleTokenExchangeParams): Promise<GoogleTokenResponse>;
  refreshAccessToken(params: GoogleTokenRefreshParams): Promise<GoogleTokenResponse>;
  fetchUserInfo(accessToken: string): Promise<GoogleUserInfo>;
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export interface OAuthStateEntry {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
  createdAtMs: number;
  expiresAtMs: number;
  redirectTo?: string;
}

export interface OAuthStateStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

const googleTokenPayloadSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
});

const googleUserInfoPayloadSchema = z.object({
  email: z.string().trim().min(1),
  email_verified: z.boolean(),
  sub: z.string().min(1).optional(),
  name: z.string().optional(),
  picture: z.string().optional(),
});

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function createAuthorizationUrl(params: GoogleAuthorizationUrlParams): string {
  const scopes =
    params.scopes && params.scopes.length > 0 ? params.scopes : DEFAULT_GOOGLE_OAUTH_SCOPES;
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', params.state);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export interface GoogleOAuthClientOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  tokenEndpoint?: string;
  userInfoEndpoint?: string;
}

async function parseJsonResponse(response: Response, context: string): Promise<unknown> {
  if (!response.ok) {
    throw new AppError(
      'UNAUTHORIZED',
      `Google OAuth ${context} failed with HTTP ${response.status}`,
    );
  }
  try {
    return await response.json();
  } catch (err) {
    throw new AppError('UNAUTHORIZED', `Google OAuth ${context} returned invalid JSON`, {
      cause: err,
    });
  }
}

export function createGoogleOAuthClient(options: GoogleOAuthClientOptions = {}): GoogleOAuthClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const tokenEndpoint = options.tokenEndpoint ?? GOOGLE_TOKEN_ENDPOINT;
  const userInfoEndpoint = options.userInfoEndpoint ?? GOOGLE_USERINFO_ENDPOINT;

  async function requestTokens(
    body: URLSearchParams,
    context: string,
  ): Promise<GoogleTokenResponse> {
    let response: Response;
    try {
      response = await fetchImpl(tokenEndpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: body.toString(),
      });
    } catch (err) {
      throw new AppError('UNAUTHORIZED', `Google OAuth ${context} request failed`, {
        cause: err,
      });
    }

    const raw = await parseJsonResponse(response, context);
    const parsed = googleTokenPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError('UNAUTHORIZED', `Google OAuth ${context} returned invalid token payload`);
    }

    const data = parsed.data;
    const expiresAt =
      data.expires_in !== undefined
        ? new Date(now() + data.expires_in * 1000).toISOString()
        : undefined;

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresInSec: data.expires_in,
      expiresAt,
      scope: data.scope,
      tokenType: data.token_type,
    };
  }

  return {
    createAuthorizationUrl,

    async exchangeCodeForTokens(params: GoogleTokenExchangeParams): Promise<GoogleTokenResponse> {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: params.clientId,
        client_secret: params.clientSecret,
        redirect_uri: params.redirectUri,
        code: params.code,
        code_verifier: params.codeVerifier,
      });
      return requestTokens(body, 'token exchange');
    },

    async refreshAccessToken(params: GoogleTokenRefreshParams): Promise<GoogleTokenResponse> {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: params.clientId,
        client_secret: params.clientSecret,
        refresh_token: params.refreshToken,
      });
      return requestTokens(body, 'token refresh');
    },

    async fetchUserInfo(accessToken: string): Promise<GoogleUserInfo> {
      let response: Response;
      try {
        response = await fetchImpl(userInfoEndpoint, {
          method: 'GET',
          headers: {
            authorization: `Bearer ${accessToken}`,
            accept: 'application/json',
          },
        });
      } catch (err) {
        throw new AppError('UNAUTHORIZED', 'Google OAuth userinfo request failed', {
          cause: err,
        });
      }

      const raw = await parseJsonResponse(response, 'userinfo');
      const parsed = googleUserInfoPayloadSchema.safeParse(raw);
      if (!parsed.success) {
        throw new AppError('UNAUTHORIZED', 'Google OAuth userinfo returned invalid payload');
      }

      if (!parsed.data.email_verified) {
        throw new AppError('UNAUTHORIZED', 'Google account email is not verified');
      }

      return {
        email: parsed.data.email.trim(),
        emailVerified: parsed.data.email_verified,
        sub: parsed.data.sub,
        name: parsed.data.name,
        picture: parsed.data.picture,
      };
    },
  };
}

export class OAuthStateStore {
  private readonly entries = new Map<string, OAuthStateEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: OAuthStateStoreOptions = {}) {
    const ttlMs = options.ttlMs ?? DEFAULT_STATE_TTL_MS;
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_STATE_ENTRIES;
    if (ttlMs <= 0) {
      throw new AppError('VALIDATION_ERROR', 'OAuth state TTL must be positive');
    }
    if (maxEntries <= 0) {
      throw new AppError('VALIDATION_ERROR', 'OAuth state maxEntries must be positive');
    }
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  issue(options: { redirectTo?: string } = {}): OAuthStateEntry {
    if (options.redirectTo !== undefined) {
      const target = options.redirectTo;
      if (
        !target.startsWith('/') ||
        target.startsWith('//') ||
        target.startsWith('\\') ||
        target.startsWith('/\\')
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'OAuth redirectTo must be a relative path starting with /',
        );
      }
    }

    this.prune();

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }

    const state = randomBytes(32).toString('base64url');
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const createdAtMs = this.now();
    const entry: OAuthStateEntry = {
      state,
      codeVerifier,
      codeChallenge,
      createdAtMs,
      expiresAtMs: createdAtMs + this.ttlMs,
      redirectTo: options.redirectTo,
    };
    this.entries.set(state, entry);
    return entry;
  }

  consume(state: string): OAuthStateEntry | null {
    if (!state) {
      return null;
    }
    const entry = this.entries.get(state);
    if (!entry) {
      return null;
    }
    this.entries.delete(state);
    if (entry.expiresAtMs <= this.now()) {
      return null;
    }
    return entry;
  }

  prune(): number {
    const current = this.now();
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAtMs <= current) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
