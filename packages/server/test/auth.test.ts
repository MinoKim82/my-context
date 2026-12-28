import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@my-context/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentTokenService,
  type GoogleOAuthClient,
  OAuthStateStore,
  OAuthTokenStore,
  SESSION_COOKIE_NAME,
  SessionService,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  createAuthorizationUrl,
  createGoogleOAuthClient,
  generatePkcePair,
  isAllowedEmail,
  verifyOriginHeader,
} from '../src/modules/auth/index.js';
import { createDbTokenAuthenticator } from '../src/modules/mcp/authenticator.js';
import { sha256Hex } from '../src/modules/storage/crypto.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';

describe('auth module', () => {
  let db: DatabaseHandle;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  describe('Google OAuth URL, PKCE, client, and OAuthStateStore', () => {
    it('builds authorization URL with offline access, consent prompt, and PKCE S256', () => {
      const pkce = generatePkcePair();
      const expectedChallenge = createHash('sha256').update(pkce.codeVerifier).digest('base64url');
      expect(pkce.codeChallenge).toBe(expectedChallenge);

      const urlStr = createAuthorizationUrl({
        clientId: 'client-123',
        redirectUri: 'https://context.example.com/api/auth/google/callback',
        state: 'state-xyz',
        codeChallenge: pkce.codeChallenge,
        scopes: ['openid', 'email', 'https://www.googleapis.com/auth/drive'],
      });

      const url = new URL(urlStr);
      expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('client_id')).toBe('client-123');
      expect(url.searchParams.get('redirect_uri')).toBe(
        'https://context.example.com/api/auth/google/callback',
      );
      expect(url.searchParams.get('scope')).toBe(
        'openid email https://www.googleapis.com/auth/drive',
      );
      expect(url.searchParams.get('state')).toBe('state-xyz');
      expect(url.searchParams.get('access_type')).toBe('offline');
      expect(url.searchParams.get('prompt')).toBe('consent');
      expect(url.searchParams.get('include_granted_scopes')).toBe('true');
      expect(url.searchParams.get('code_challenge')).toBe(pkce.codeChallenge);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    });

    it('exchanges code, refreshes token, and validates userinfo email_verified via fetch seam', async () => {
      const nowMs = Date.parse('2026-12-28T12:00:00.000Z');
      const fetchMock = vi.fn<typeof fetch>();

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            expires_in: 3600,
            scope: 'openid email https://www.googleapis.com/auth/drive',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

      const client = createGoogleOAuthClient({
        fetchImpl: fetchMock,
        now: () => nowMs,
      });

      const exchanged = await client.exchangeCodeForTokens({
        clientId: 'cid',
        clientSecret: 'csecret',
        redirectUri: 'https://context.example.com/callback',
        code: 'auth-code',
        codeVerifier: 'pkce-verifier',
      });

      expect(exchanged.accessToken).toBe('access-1');
      expect(exchanged.refreshToken).toBe('refresh-1');
      expect(exchanged.expiresAt).toBe('2026-12-28T13:00:00.000Z');
      const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(firstUrl).toBe('https://oauth2.googleapis.com/token');
      const sentBody = new URLSearchParams(String(firstInit.body));
      expect(sentBody.get('grant_type')).toBe('authorization_code');
      expect(sentBody.get('code_verifier')).toBe('pkce-verifier');

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: 'owner@example.com',
            email_verified: true,
            sub: 'sub-1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
      const userInfo = await client.fetchUserInfo('access-1');
      expect(userInfo.email).toBe('owner@example.com');
      expect(userInfo.emailVerified).toBe(true);

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            email: 'unverified@example.com',
            email_verified: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
      await expect(client.fetchUserInfo('access-1')).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });

      fetchMock.mockResolvedValueOnce(new Response('invalid_grant', { status: 400 }));
      await expect(
        client.refreshAccessToken({
          clientId: 'cid',
          clientSecret: 'csecret',
          refreshToken: 'bad-refresh',
        }),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    });

    it('enforces single-use consumption, 10-minute TTL, and maxEntries bound in OAuthStateStore', () => {
      let currentMs = Date.parse('2026-12-28T12:00:00.000Z');
      const store = new OAuthStateStore({
        ttlMs: 10 * 60 * 1000,
        maxEntries: 2,
        now: () => currentMs,
      });

      const first = store.issue({ redirectTo: '/notes' });
      expect(store.size).toBe(1);

      const consumed = store.consume(first.state);
      expect(consumed?.codeVerifier).toBe(first.codeVerifier);
      expect(consumed?.redirectTo).toBe('/notes');
      expect(store.consume(first.state)).toBeNull();

      const second = store.issue();
      const third = store.issue();
      const fourth = store.issue();
      expect(store.size).toBe(2);
      expect(store.consume(second.state)).toBeNull();
      expect(store.consume(third.state)?.state).toBe(third.state);

      currentMs += 10 * 60 * 1000;
      expect(store.consume(fourth.state)).toBeNull();
      expect(store.size).toBe(0);

      // Rejects open-redirect targets in redirectTo.
      expect(() => store.issue({ redirectTo: 'https://evil.example.com' })).toThrow(AppError);
      expect(() => store.issue({ redirectTo: '//evil.example.com/path' })).toThrow(AppError);
      expect(() => store.issue({ redirectTo: '\\evil.example.com' })).toThrow(AppError);
      expect(() => store.issue({ redirectTo: '/\\evil.example.com' })).toThrow(AppError);
    });
  });

  describe('OAuthTokenStore', () => {
    const encryptionKeyHex = randomBytes(32).toString('hex');

    it('encrypts tokens in SQLite, decrypts them, and never exposes secrets in getStatus', () => {
      let currentMs = Date.parse('2026-12-28T12:00:00.000Z');
      const store = new OAuthTokenStore(db, encryptionKeyHex, {
        now: () => currentMs,
      });

      expect(store.getStatus()).toEqual({
        connected: false,
        email: null,
        scope: null,
        expiresAt: null,
        isExpired: false,
        hasRefreshToken: false,
        updatedAt: null,
      });

      const expiresAt = new Date(currentMs + 3600 * 1000).toISOString();
      const status = store.saveTokens({
        email: ' Owner@Example.com ',
        accessToken: 'plain-access-secret',
        refreshToken: 'plain-refresh-secret',
        scope: 'openid email drive',
        expiresAt,
      });

      expect(status).toEqual({
        connected: true,
        email: 'owner@example.com',
        scope: 'openid email drive',
        expiresAt,
        isExpired: false,
        hasRefreshToken: true,
        updatedAt: '2026-12-28T12:00:00.000Z',
      });
      expect(JSON.stringify(status)).not.toContain('plain-access-secret');
      expect(JSON.stringify(status)).not.toContain('plain-refresh-secret');

      const rawRow = db.raw
        .prepare('SELECT access_token_enc, refresh_token_enc FROM oauth_tokens WHERE provider = ?')
        .get('google') as { access_token_enc: string; refresh_token_enc: string };
      expect(rawRow.access_token_enc).not.toContain('plain-access-secret');
      expect(rawRow.refresh_token_enc).not.toContain('plain-refresh-secret');

      const decrypted = store.getDecryptedTokens();
      expect(decrypted?.accessToken).toBe('plain-access-secret');
      expect(decrypted?.refreshToken).toBe('plain-refresh-secret');

      // Updating without refreshToken preserves existing refresh token.
      currentMs += 60 * 1000;
      store.saveTokens({
        email: 'owner@example.com',
        accessToken: 'rotated-access-secret',
        scope: 'openid email drive',
        expiresAt,
      });
      const afterUpdate = store.getDecryptedTokens();
      expect(afterUpdate?.accessToken).toBe('rotated-access-secret');
      expect(afterUpdate?.refreshToken).toBe('plain-refresh-secret');

      // Explicit refreshToken: null removes stored refresh token.
      store.saveTokens({
        email: 'owner@example.com',
        accessToken: 'no-refresh-access',
        refreshToken: null,
        scope: 'openid email drive',
        expiresAt,
      });
      expect(store.getDecryptedTokens()?.refreshToken).toBeNull();
      expect(store.getStatus().hasRefreshToken).toBe(false);

      expect(store.deleteTokens()).toBe(true);
      expect(store.getStatus().connected).toBe(false);
    });

    it('auto-refreshes access token within 60 seconds of expiry and handles refresh failure', async () => {
      let currentMs = Date.parse('2026-12-28T12:00:00.000Z');
      const store = new OAuthTokenStore(db, encryptionKeyHex, {
        now: () => currentMs,
      });

      const refreshAccessToken = vi.fn<GoogleOAuthClient['refreshAccessToken']>();
      const fakeClient: GoogleOAuthClient = {
        createAuthorizationUrl,
        exchangeCodeForTokens: vi.fn(),
        refreshAccessToken,
        fetchUserInfo: vi.fn(),
      };
      const clientConfig = { clientId: 'cid', clientSecret: 'csecret' };

      store.saveTokens({
        email: 'owner@example.com',
        accessToken: 'initial-access',
        refreshToken: 'initial-refresh',
        scope: 'openid email',
        expiresAt: new Date(currentMs + 120 * 1000).toISOString(),
      });

      // 120s left -> no refresh
      const valid1 = await store.getValidAccessToken(fakeClient, clientConfig);
      expect(valid1).toBe('initial-access');
      expect(refreshAccessToken).not.toHaveBeenCalled();

      // Advance 65s -> 55s left (within 60s buffer) -> triggers refresh
      currentMs += 65 * 1000;
      refreshAccessToken.mockResolvedValueOnce({
        accessToken: 'refreshed-access',
        expiresInSec: 3600,
      });

      const valid2 = await store.getValidAccessToken(fakeClient, clientConfig);
      expect(valid2).toBe('refreshed-access');
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(store.getDecryptedTokens()?.accessToken).toBe('refreshed-access');
      expect(store.getDecryptedTokens()?.refreshToken).toBe('initial-refresh');

      // Advance past new expiry and simulate refresh failure -> AppError('UNAUTHORIZED')
      currentMs += 3600 * 1000;
      refreshAccessToken.mockRejectedValueOnce(new Error('invalid_grant'));

      let caughtError: unknown;
      try {
        await store.getValidAccessToken(fakeClient, clientConfig);
      } catch (err) {
        caughtError = err;
      }
      expect(caughtError).toBeInstanceOf(AppError);
      expect((caughtError as AppError).code).toBe('UNAUTHORIZED');
    });

    it('deduplicates concurrent refreshes via single-flight and fails when disconnected or missing refresh token', async () => {
      const currentMs = Date.parse('2026-12-28T12:00:00.000Z');
      const store = new OAuthTokenStore(db, encryptionKeyHex, {
        now: () => currentMs,
      });

      const refreshAccessToken = vi.fn<GoogleOAuthClient['refreshAccessToken']>();
      const fakeClient: GoogleOAuthClient = {
        createAuthorizationUrl,
        exchangeCodeForTokens: vi.fn(),
        refreshAccessToken,
        fetchUserInfo: vi.fn(),
      };
      const clientConfig = { clientId: 'cid', clientSecret: 'csecret' };

      // Not connected -> UNAUTHORIZED
      await expect(store.getValidAccessToken(fakeClient, clientConfig)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });

      // Expired without refresh token -> UNAUTHORIZED
      store.saveTokens({
        email: 'owner@example.com',
        accessToken: 'expired-no-refresh',
        refreshToken: null,
        expiresAt: new Date(currentMs - 1000).toISOString(),
      });
      await expect(store.getValidAccessToken(fakeClient, clientConfig)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });

      // Concurrent calls when expiring soon -> only one refreshAccessToken invocation
      store.saveTokens({
        email: 'owner@example.com',
        accessToken: 'soon-expiring',
        refreshToken: 'shared-refresh',
        expiresAt: new Date(currentMs + 10 * 1000).toISOString(),
      });

      let resolveRefresh!: (value: { accessToken: string; expiresInSec: number }) => void;
      refreshAccessToken.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve;
          }),
      );

      const p1 = store.getValidAccessToken(fakeClient, clientConfig);
      const p2 = store.getValidAccessToken(fakeClient, clientConfig);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);

      resolveRefresh({ accessToken: 'single-flight-access', expiresInSec: 3600 });
      const [token1, token2] = await Promise.all([p1, p2]);
      expect(token1).toBe('single-flight-access');
      expect(token2).toBe('single-flight-access');
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    });

    it('fails explicitly when TOKEN_ENCRYPTION_KEY is missing', () => {
      const storeWithoutKey = new OAuthTokenStore(db, undefined);

      expect(storeWithoutKey.getStatus().connected).toBe(false);
      expect(() =>
        storeWithoutKey.saveTokens({
          email: 'owner@example.com',
          accessToken: 'secret',
        }),
      ).toThrow(/TOKEN_ENCRYPTION_KEY/);
      expect(() => storeWithoutKey.getDecryptedTokens()).toThrow(/TOKEN_ENCRYPTION_KEY/);
    });
  });

  describe('SessionService, ALLOWED_EMAILS, cookies, and Origin validation', () => {
    it('normalizes and strictly matches ALLOWED_EMAILS', () => {
      const allowed = ['Owner@Example.com', '  second@example.com '];
      expect(isAllowedEmail('owner@example.com', allowed)).toBe(true);
      expect(isAllowedEmail('  SECOND@EXAMPLE.COM ', allowed)).toBe(true);
      expect(isAllowedEmail('other@example.com', allowed)).toBe(false);
      expect(isAllowedEmail('owner@example.com.evil.com', allowed)).toBe(false);
      expect(isAllowedEmail('', allowed)).toBe(false);
      expect(isAllowedEmail('owner@example.com', [])).toBe(false);
    });

    it('creates hashed sessions, verifies, auto-deletes expired sessions, revokes, and prunes', () => {
      let currentMs = Date.parse('2026-12-28T12:00:00.000Z');
      const service = new SessionService(db, {
        defaultTtlMs: 60 * 1000,
        now: () => currentMs,
      });

      const created = service.createSession(' Owner@Example.com ');
      expect(created.rawToken.length).toBeGreaterThanOrEqual(40);
      expect(created.session.email).toBe('owner@example.com');
      expect(created.session.id).toBe(sha256Hex(created.rawToken));
      expect(created.session.csrfToken.length).toBeGreaterThanOrEqual(40);

      // Raw token is never stored in DB.
      const dbRow = db.raw
        .prepare('SELECT id FROM web_sessions WHERE id = ?')
        .get(created.rawToken);
      expect(dbRow).toBeUndefined();

      const verified = service.verifySession(created.rawToken);
      expect(verified?.email).toBe('owner@example.com');
      expect(verified?.csrfToken).toBe(created.session.csrfToken);

      // Revocation works.
      expect(service.revokeSession(created.rawToken)).toBe(true);
      expect(service.verifySession(created.rawToken)).toBeNull();

      // Expiration auto-deletes on verify.
      const expiring = service.createSession('owner@example.com', 5000);
      const stale = service.createSession('owner@example.com', 5000);
      const longLived = service.createSession('owner@example.com', 60_000);

      currentMs += 5000;
      expect(service.verifySession(expiring.rawToken)).toBeNull();
      const deletedRow = db.raw
        .prepare('SELECT id FROM web_sessions WHERE id = ?')
        .get(expiring.session.id);
      expect(deletedRow).toBeUndefined();

      // Prune removes remaining expired sessions only.
      expect(service.pruneExpiredSessions()).toBe(1);
      expect(service.verifySession(stale.rawToken)).toBeNull();
      expect(service.verifySession(longLived.rawToken)?.id).toBe(longLived.session.id);
    });

    it('builds session cookie headers and validates Origin header against publicBaseUrl', () => {
      const secureCookie = buildSessionCookieHeader('tok123', {
        secure: true,
        maxAgeSec: 3600,
      });
      expect(secureCookie).toBe(
        `${SESSION_COOKIE_NAME}=tok123; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600; Secure`,
      );

      const devCookie = buildSessionCookieHeader('tok123', {
        secure: false,
        maxAgeSec: 600,
      });
      expect(devCookie).toBe(
        `${SESSION_COOKIE_NAME}=tok123; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`,
      );

      expect(buildClearSessionCookieHeader({ secure: true })).toBe(
        `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure`,
      );
      expect(buildClearSessionCookieHeader({ secure: false })).toBe(
        `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
      );

      expect(
        verifyOriginHeader('https://context.example.com', 'https://context.example.com/app'),
      ).toBe(true);
      expect(verifyOriginHeader('http://localhost:3000', 'http://localhost:3000')).toBe(true);
      expect(verifyOriginHeader('http://context.example.com', 'https://context.example.com')).toBe(
        false,
      );
      expect(verifyOriginHeader('https://evil.example.com', 'https://context.example.com')).toBe(
        false,
      );
      expect(verifyOriginHeader(undefined, 'https://context.example.com')).toBe(false);
      expect(verifyOriginHeader('null', 'https://context.example.com')).toBe(false);
      // Non-standard Origin headers containing path, query, trailing slash, or credentials.
      expect(
        verifyOriginHeader('https://context.example.com/path', 'https://context.example.com'),
      ).toBe(false);
      expect(
        verifyOriginHeader('https://context.example.com/', 'https://context.example.com'),
      ).toBe(false);
      expect(
        verifyOriginHeader('https://context.example.com?x=1', 'https://context.example.com'),
      ).toBe(false);
      expect(
        verifyOriginHeader('https://user:pass@context.example.com', 'https://context.example.com'),
      ).toBe(false);

      // Invalid cookie token or non-finite maxAgeSec / TTL rejected.
      expect(() =>
        buildSessionCookieHeader('bad;\r\ntoken', { secure: true, maxAgeSec: 60 }),
      ).toThrow(AppError);
      expect(() =>
        buildSessionCookieHeader('tok123', { secure: true, maxAgeSec: Number.POSITIVE_INFINITY }),
      ).toThrow(AppError);
      expect(() => new SessionService(db, { defaultTtlMs: Number.NaN })).toThrow(AppError);
      const validSvc = new SessionService(db);
      expect(() => validSvc.createSession('owner@example.com', Number.POSITIVE_INFINITY)).toThrow(
        AppError,
      );
    });
  });

  describe('AgentTokenService and createDbTokenAuthenticator integration', () => {
    it('issues mc_ tokens, deduplicates scopes, lists without hash, revokes, and integrates with MCP authenticator', () => {
      let currentMs = Date.parse('2026-12-28T12:00:00.000Z');
      const tokenService = new AgentTokenService(db, { now: () => currentMs });
      const authenticate = createDbTokenAuthenticator(db);

      const issued = tokenService.issueToken({
        agentId: 'claude-code',
        name: 'Claude Primary',
        scopes: ['context:read', 'collab:write', 'context:read'],
      });

      expect(issued.plainTextToken).toMatch(/^mc_[0-9a-f]{64}$/);
      expect(issued.scopes).toEqual(['context:read', 'collab:write']);
      expect(issued.revokedAt).toBeNull();

      // List does not expose token_hash or plainTextToken.
      const listed = tokenService.listTokens();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.id).toBe(issued.id);
      expect('token_hash' in (listed[0] as object)).toBe(false);
      expect('plainTextToken' in (listed[0] as object)).toBe(false);

      // Invalid scopes and missing ID fail cleanly.
      expect(() =>
        tokenService.issueToken({
          agentId: 'claude-code',
          name: 'Bad Scope',
          scopes: ['admin:all'],
        }),
      ).toThrow(AppError);
      expect(() =>
        tokenService.issueToken({
          agentId: 'claude-code',
          name: 'Empty Scope',
          scopes: [],
        }),
      ).toThrow(AppError);
      expect(() => tokenService.revokeToken('non-existent-id')).toThrow(AppError);
      try {
        tokenService.revokeToken('non-existent-id');
      } catch (err) {
        expect((err as AppError).code).toBe('NOT_FOUND');
      }

      // Authentic MCP call succeeds and updates last_used_at.
      const authCtx = authenticate(issued.plainTextToken);
      expect(authCtx).toEqual({
        tokenId: issued.id,
        agentId: 'claude-code',
        scopes: ['context:read', 'collab:write'],
      });
      expect(tokenService.listTokens()[0]?.lastUsedAt).not.toBeNull();

      // Revoking immediately invalidates MCP authentication and is idempotent on repeat calls.
      currentMs += 10_000;
      const revoked = tokenService.revokeToken(issued.id);
      expect(revoked.revokedAt).toBe('2026-12-28T12:00:10.000Z');
      expect(authenticate(issued.plainTextToken)).toBeNull();

      currentMs += 20_000;
      const revokedAgain = tokenService.revokeToken(issued.id);
      expect(revokedAgain.revokedAt).toBe('2026-12-28T12:00:10.000Z');
    });
  });
});
