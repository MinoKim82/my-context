import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { type AppConfig, loadConfig } from '../src/config.js';
import { DriveSyncScheduler } from '../src/jobs/drive-sync-scheduler.js';
import {
  type GoogleOAuthClient,
  type GoogleTokenResponse,
  type GoogleUserInfo,
  OAuthTokenStore,
  SESSION_COOKIE_NAME,
  createAuthorizationUrl,
} from '../src/modules/auth/index.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';
import { createFakeDriveGateway, createVaultService } from '../src/modules/vault/index.js';
import { parseBackupCliArgs, runBackup } from '../src/scripts/backup.js';

const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PUBLIC_BASE_URL = 'http://localhost:3000';
const ALLOWED_EMAIL = 'owner@example.com';

interface MockGoogleOAuthOptions {
  email?: string;
  accessToken?: string;
  refreshToken?: string;
}

function createMockGoogleOAuthClient(options: MockGoogleOAuthOptions = {}): GoogleOAuthClient {
  const email = options.email ?? ALLOWED_EMAIL;
  const accessToken = options.accessToken ?? 'google-access-token-1';
  const refreshToken = options.refreshToken ?? 'google-refresh-token-1';

  return {
    createAuthorizationUrl,
    async exchangeCodeForTokens(): Promise<GoogleTokenResponse> {
      return {
        accessToken,
        refreshToken,
        expiresInSec: 3600,
        expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
        scope: 'openid email https://www.googleapis.com/auth/drive',
        tokenType: 'Bearer',
      };
    },
    async refreshAccessToken(): Promise<GoogleTokenResponse> {
      return {
        accessToken: `${accessToken}-refreshed`,
        expiresInSec: 3600,
        expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
        scope: 'openid email https://www.googleapis.com/auth/drive',
        tokenType: 'Bearer',
      };
    },
    async fetchUserInfo(): Promise<GoogleUserInfo> {
      return {
        email,
        emailVerified: true,
        sub: 'google-sub-123',
        name: 'Owner User',
      };
    },
  };
}

function createTestConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    PUBLIC_BASE_URL,
    TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
    ALLOWED_EMAILS: ALLOWED_EMAIL,
    ...overrides,
  });
}

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) {
    throw new Error('Missing Set-Cookie header');
  }
  const pair = raw.split(';')[0]?.trim() ?? '';
  if (!pair.startsWith(`${SESSION_COOKIE_NAME}=`)) {
    throw new Error(`Unexpected session cookie: ${raw}`);
  }
  return pair;
}

async function signInAndGetAuth(
  app: FastifyInstance,
  redirectTo = '/dashboard',
): Promise<{ cookie: string; csrfToken: string; email: string }> {
  const startRes = await app.inject({
    method: 'GET',
    url: `/api/auth/google/start?mode=json&redirectTo=${encodeURIComponent(redirectTo)}`,
  });
  expect(startRes.statusCode).toBe(200);
  const { state } = startRes.json() as { url: string; state: string };

  const callbackRes = await app.inject({
    method: 'GET',
    url: `/api/auth/google/callback?code=auth-code-123&state=${encodeURIComponent(state)}`,
  });
  expect(callbackRes.statusCode).toBe(302);
  expect(callbackRes.headers.location).toBe(redirectTo);

  const cookie = extractSessionCookie(callbackRes.headers['set-cookie']);
  const meRes = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { cookie },
  });
  expect(meRes.statusCode).toBe(200);
  const me = meRes.json() as {
    email: string;
    csrfToken: string;
    oauth: { connected: boolean; email: string | null };
  };
  expect(me.oauth.connected).toBe(true);
  return { cookie, csrfToken: me.csrfToken, email: me.email };
}

describe('REST API integration', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  function setupTestApp(options?: {
    oauthClient?: GoogleOAuthClient;
    configOverrides?: Record<string, string | undefined>;
  }) {
    const tempDir = mkdtempSync(join(tmpdir(), 'my-context-rest-'));
    const db = openDatabase(':memory:');
    const drive = createFakeDriveGateway();
    const config = createTestConfig(options?.configOverrides);
    const oauthClient = options?.oauthClient ?? createMockGoogleOAuthClient();
    const app = buildApp({
      db,
      config,
      driveGateway: drive,
      googleOAuthClient: oauthClient,
      cacheDir: join(tempDir, 'cache'),
    });

    cleanups.push(async () => {
      await app.close();
      db.close();
      rmSync(tempDir, { recursive: true, force: true });
    });

    return { app, db, drive, config, tempDir };
  }

  it('rejects unauthenticated requests with 401 UNAUTHORIZED', async () => {
    const { app } = setupTestApp();

    const routes = [
      { method: 'GET' as const, url: '/api/auth/me' },
      { method: 'GET' as const, url: '/api/profile' },
      { method: 'GET' as const, url: '/api/vault/tree' },
      { method: 'GET' as const, url: '/api/collab/summary' },
      { method: 'GET' as const, url: '/api/tokens' },
    ];

    for (const route of routes) {
      const res = await app.inject(route);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({
        error: { code: 'UNAUTHORIZED' },
      });
    }
  });

  it('handles Google OAuth start, callback, allowed/disallowed accounts, and logout', async () => {
    const { app } = setupTestApp();

    // Redirect mode on start
    const redirectStart = await app.inject({
      method: 'GET',
      url: '/api/auth/google/start',
    });
    expect(redirectStart.statusCode).toBe(302);
    expect(redirectStart.headers.location).toContain('accounts.google.com/o/oauth2/v2/auth');

    // Invalid redirectTo rejected
    const badRedirect = await app.inject({
      method: 'GET',
      url: '/api/auth/google/start?redirectTo=https://evil.example/steal',
    });
    expect(badRedirect.statusCode).toBe(400);

    // Allowed account signs in
    const auth = await signInAndGetAuth(app, '/notes');
    expect(auth.email).toBe(ALLOWED_EMAIL);

    // Logout requires valid Origin and CSRF when session is active
    const badLogout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: auth.cookie },
    });
    expect(badLogout.statusCode).toBe(403);

    const okLogout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: {
        cookie: auth.cookie,
        origin: PUBLIC_BASE_URL,
        'x-csrf-token': auth.csrfToken,
      },
    });
    expect(okLogout.statusCode).toBe(200);
    expect(String(okLogout.headers['set-cookie'])).toContain('Max-Age=0');

    // Revoked session is now 401
    const afterLogoutMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { cookie: auth.cookie },
    });
    expect(afterLogoutMe.statusCode).toBe(401);
  });

  it('rejects disallowed Google accounts on OAuth callback without issuing session or saving tokens', async () => {
    const { app, db } = setupTestApp({
      oauthClient: createMockGoogleOAuthClient({ email: 'intruder@example.com' }),
    });

    const startRes = await app.inject({
      method: 'GET',
      url: '/api/auth/google/start?mode=json',
    });
    const { state } = startRes.json() as { state: string };

    const callbackRes = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=code-1&state=${encodeURIComponent(state)}`,
      headers: { accept: 'application/json' },
    });
    expect(callbackRes.statusCode).toBe(403);
    expect(callbackRes.headers['set-cookie']).toBeUndefined();
    expect(callbackRes.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });

    const tokenStore = new OAuthTokenStore(db, TEST_ENCRYPTION_KEY);
    expect(tokenStore.getStatus().connected).toBe(false);

    // Reusing consumed state fails with 401 for JSON clients
    const replayRes = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=code-1&state=${encodeURIComponent(state)}`,
      headers: { accept: 'application/json' },
    });
    expect(replayRes.statusCode).toBe(401);
  });

  it('redirects browser OAuth callback failures to /login?error=... and consumes state on error', async () => {
    const { app } = setupTestApp({
      oauthClient: createMockGoogleOAuthClient({ email: 'intruder@example.com' }),
    });

    // Browser disallowed email -> /login?error=forbidden
    const start1 = await app.inject({
      method: 'GET',
      url: '/api/auth/google/start?mode=json',
    });
    const { state: state1 } = start1.json() as { state: string };

    const forbiddenRedirect = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=code-1&state=${encodeURIComponent(state1)}`,
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    expect(forbiddenRedirect.statusCode).toBe(302);
    expect(forbiddenRedirect.headers.location).toBe('/login?error=forbidden');

    // Browser OAuth cancel/error -> /login?error=oauth_failed and consumes one-time state
    const start2 = await app.inject({
      method: 'GET',
      url: '/api/auth/google/start?mode=json',
    });
    const { state: state2 } = start2.json() as { state: string };

    const cancelRedirect = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?error=access_denied&state=${encodeURIComponent(state2)}`,
      headers: { accept: 'text/html' },
    });
    expect(cancelRedirect.statusCode).toBe(302);
    expect(cancelRedirect.headers.location).toBe('/login?error=oauth_failed');

    // Replaying state2 after error must fail with invalid_state
    const replayAfterError = await app.inject({
      method: 'GET',
      url: `/api/auth/google/callback?code=code-2&state=${encodeURIComponent(state2)}`,
      headers: { accept: 'text/html' },
    });
    expect(replayAfterError.statusCode).toBe(302);
    expect(replayAfterError.headers.location).toBe('/login?error=invalid_state');

    // Missing params for browser -> /login?error=invalid_state
    const missingRedirect = await app.inject({
      method: 'GET',
      url: '/api/auth/google/callback',
      headers: { accept: 'text/html' },
    });
    expect(missingRedirect.statusCode).toBe(302);
    expect(missingRedirect.headers.location).toBe('/login?error=invalid_state');
  });

  it('enforces Origin and CSRF checks on state-changing routes', async () => {
    const { app } = setupTestApp();
    const auth = await signInAndGetAuth(app);

    const payload = { contentMd: 'Updated identity' };

    // Missing Origin
    const noOrigin = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrfToken },
      payload,
    });
    expect(noOrigin.statusCode).toBe(403);

    // Wrong Origin
    const badOrigin = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: {
        cookie: auth.cookie,
        origin: 'https://evil.example',
        'x-csrf-token': auth.csrfToken,
      },
      payload,
    });
    expect(badOrigin.statusCode).toBe(403);

    // Missing CSRF token
    const noCsrf = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: { cookie: auth.cookie, origin: PUBLIC_BASE_URL },
      payload,
    });
    expect(noCsrf.statusCode).toBe(403);

    // Wrong CSRF token
    const badCsrf = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: {
        cookie: auth.cookie,
        origin: PUBLIC_BASE_URL,
        'x-csrf-token': 'wrong-token',
      },
      payload,
    });
    expect(badCsrf.statusCode).toBe(403);

    // Valid Origin + CSRF succeeds
    const valid = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: {
        cookie: auth.cookie,
        origin: PUBLIC_BASE_URL,
        'x-csrf-token': auth.csrfToken,
      },
      payload,
    });
    expect(valid.statusCode).toBe(200);
  });

  it('supports profile CRUD, optimistic locking, and pinned notes ordering', async () => {
    const { app, drive } = setupTestApp();
    const auth = await signInAndGetAuth(app);
    const mutationHeaders = {
      cookie: auth.cookie,
      origin: PUBLIC_BASE_URL,
      'x-csrf-token': auth.csrfToken,
    };

    const root = drive.seedFolder({ id: 'vault-root', name: 'Vault' });
    const noteA = drive.seedFile({
      id: 'note-a',
      name: 'Alpha.md',
      parentId: root.id,
      mimeType: 'text/markdown',
      contentMd: '# Alpha\nPinned content A',
    });
    const noteB = drive.seedFile({
      id: 'note-b',
      name: 'Beta.md',
      parentId: root.id,
      mimeType: 'text/markdown',
      contentMd: '# Beta\nPinned content B',
    });

    await app.inject({
      method: 'PUT',
      url: '/api/vault/settings',
      headers: mutationHeaders,
      payload: { rootFolderId: root.id },
    });
    await app.inject({
      method: 'POST',
      url: '/api/vault/sync',
      headers: mutationHeaders,
      payload: { full: true },
    });

    // Update profile section
    const update1 = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: mutationHeaders,
      payload: { title: 'My Identity', contentMd: 'Hello world', expectedUpdatedAt: null },
    });
    expect(update1.statusCode).toBe(200);
    const section1 = update1.json() as { updatedAt: string; title: string; contentMd: string };
    expect(section1.title).toBe('My Identity');

    // Stale expectedUpdatedAt returns 409 CONFLICT
    const conflict = await app.inject({
      method: 'PUT',
      url: '/api/profile/identity',
      headers: mutationHeaders,
      payload: { contentMd: 'Stale write', expectedUpdatedAt: null },
    });
    expect(conflict.statusCode).toBe(409);

    // Pin two notes
    const pinA = await app.inject({
      method: 'POST',
      url: '/api/profile/pins',
      headers: mutationHeaders,
      payload: { driveFileId: noteA.id },
    });
    expect(pinA.statusCode).toBe(201);

    const pinB = await app.inject({
      method: 'POST',
      url: '/api/profile/pins',
      headers: mutationHeaders,
      payload: { driveFileId: noteB.id },
    });
    expect(pinB.statusCode).toBe(201);

    // Reorder pins: B then A
    const reorder = await app.inject({
      method: 'PATCH',
      url: '/api/profile/pins/order',
      headers: mutationHeaders,
      payload: { driveFileIds: [noteB.id, noteA.id] },
    });
    expect(reorder.statusCode).toBe(200);
    const reordered = reorder.json() as { pinnedNotes: Array<{ driveFileId: string }> };
    expect(reordered.pinnedNotes.map((p) => p.driveFileId)).toEqual([noteB.id, noteA.id]);

    // Fetch profile with includePinnedContent=true
    const profileRes = await app.inject({
      method: 'GET',
      url: '/api/profile?includePinnedContent=true',
      headers: { cookie: auth.cookie },
    });
    expect(profileRes.statusCode).toBe(200);
    const bundle = profileRes.json() as {
      sections: Array<{ slug: string; contentMd: string }>;
      pinnedNotes: Array<{ driveFileId: string; contentMd?: string }>;
    };
    expect(bundle.pinnedNotes[0]?.driveFileId).toBe(noteB.id);
    expect(bundle.pinnedNotes[0]?.contentMd).toContain('Pinned content B');

    // Unpin note B
    const unpin = await app.inject({
      method: 'DELETE',
      url: `/api/profile/pins/${noteB.id}`,
      headers: mutationHeaders,
    });
    expect(unpin.statusCode).toBe(200);
  });

  it('supports vault sync, tree, search, note reading, and secure asset streaming', async () => {
    const { app, drive } = setupTestApp();
    const auth = await signInAndGetAuth(app);
    const mutationHeaders = {
      cookie: auth.cookie,
      origin: PUBLIC_BASE_URL,
      'x-csrf-token': auth.csrfToken,
    };

    const root = drive.seedFolder({ id: 'root-folder', name: 'Vault' });
    const subFolder = drive.seedFolder({
      id: 'projects-folder',
      name: 'Projects',
      parentId: root.id,
    });
    const note = drive.seedFile({
      id: 'note-1',
      name: 'Roadmap.md',
      parentId: subFolder.id,
      mimeType: 'text/markdown',
      contentMd: '---\ntags: [planning]\n---\n# Roadmap\nObsidian sync architecture.',
    });

    const pngBytes = Buffer.from('0123456789ABCDEFGHIJ', 'utf8');
    const pngFile = drive.seedFile({
      id: 'img-1',
      name: "diagram's (v1)*final.png",
      parentId: root.id,
      mimeType: 'image/png',
      contentBytes: pngBytes,
    });

    const pdfFile = drive.seedFile({
      id: 'pdf-1',
      name: 'spec.pdf',
      parentId: root.id,
      mimeType: 'application/pdf',
      contentBytes: Buffer.from('%PDF-1.4 test content', 'utf8'),
    });

    const svgFile = drive.seedFile({
      id: 'svg-1',
      name: 'icon.svg',
      parentId: root.id,
      mimeType: 'image/svg+xml',
      contentBytes: Buffer.from('<svg><script>alert(1)</script></svg>', 'utf8'),
    });

    // Unindexed file outside vault root (for IDOR test)
    const outsideFolder = drive.seedFolder({ id: 'outside-folder', name: 'Outside' });
    const outsideFile = drive.seedFile({
      id: 'outside-secret',
      name: 'secret.png',
      parentId: outsideFolder.id,
      mimeType: 'image/png',
      contentBytes: Buffer.from('secret-bytes', 'utf8'),
    });

    // Configure root folder and sync
    const settingsRes = await app.inject({
      method: 'PUT',
      url: '/api/vault/settings',
      headers: mutationHeaders,
      payload: { rootFolderId: root.id },
    });
    expect(settingsRes.statusCode).toBe(200);

    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/vault/sync',
      headers: mutationHeaders,
      payload: { full: true },
    });
    expect(syncRes.statusCode).toBe(200);

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/vault/sync/status',
      headers: { cookie: auth.cookie },
    });
    expect(statusRes.statusCode).toBe(200);
    expect((statusRes.json() as { counts: { notes: number } }).counts.notes).toBe(1);

    // Tree, notes list, search, read note
    const treeRes = await app.inject({
      method: 'GET',
      url: '/api/vault/tree',
      headers: { cookie: auth.cookie },
    });
    expect(treeRes.statusCode).toBe(200);
    expect((treeRes.json() as { tree: unknown[] }).tree.length).toBeGreaterThan(0);

    const notesRes = await app.inject({
      method: 'GET',
      url: '/api/vault/notes?folder=Projects',
      headers: { cookie: auth.cookie },
    });
    expect(notesRes.statusCode).toBe(200);
    expect((notesRes.json() as { notes: Array<{ driveFileId: string }> }).notes).toHaveLength(1);

    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/vault/search?q=architecture&tag=planning',
      headers: { cookie: auth.cookie },
    });
    expect(searchRes.statusCode).toBe(200);
    expect(
      (searchRes.json() as { results: Array<{ driveFileId: string }> }).results[0]?.driveFileId,
    ).toBe(note.id);

    const noteByPathRes = await app.inject({
      method: 'GET',
      url: '/api/vault/note?path=Projects/Roadmap.md',
      headers: { cookie: auth.cookie },
    });
    expect(noteByPathRes.statusCode).toBe(200);
    expect((noteByPathRes.json() as { driveFileId: string }).driveFileId).toBe(note.id);

    const noteByIdRes = await app.inject({
      method: 'GET',
      url: `/api/vault/note?fileId=${note.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(noteByIdRes.statusCode).toBe(200);

    // PNG asset: inline, nosniff, ETag, Accept-Ranges
    const pngRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pngFile.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(pngRes.statusCode).toBe(200);
    expect(pngRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pngRes.headers['accept-ranges']).toBe('bytes');
    expect(String(pngRes.headers['content-disposition'])).toContain('inline');
    expect(String(pngRes.headers['content-disposition'])).toContain(
      "filename*=UTF-8''diagram%27s%20%28v1%29%2Afinal.png",
    );
    expect(pngRes.rawPayload.equals(pngBytes)).toBe(true);
    const etag = String(pngRes.headers.etag);
    expect(etag.length).toBeGreaterThan(0);

    // ETag -> 304 Not Modified
    const notModifiedRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pngFile.id}`,
      headers: { cookie: auth.cookie, 'if-none-match': etag },
    });
    expect(notModifiedRes.statusCode).toBe(304);

    // Range -> 206 Partial Content
    const partialRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pngFile.id}`,
      headers: { cookie: auth.cookie, range: 'bytes=2-5' },
    });
    expect(partialRes.statusCode).toBe(206);
    expect(partialRes.headers['content-range']).toBe(`bytes 2-5/${pngBytes.length}`);
    expect(partialRes.body).toBe('2345');

    // Invalid Range -> 416
    const badRangeRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pngFile.id}`,
      headers: { cookie: auth.cookie, range: 'bytes=500-600' },
    });
    expect(badRangeRes.statusCode).toBe(416);
    expect(badRangeRes.headers['content-range']).toBe(`bytes */${pngBytes.length}`);

    // Multi-range and unsupported unit fall back to 200 OK full body
    const multiRangeRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pngFile.id}`,
      headers: { cookie: auth.cookie, range: 'bytes=0-1, 3-4' },
    });
    expect(multiRangeRes.statusCode).toBe(200);
    expect(multiRangeRes.rawPayload.equals(pngBytes)).toBe(true);

    const unsupportedUnitRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pngFile.id}`,
      headers: { cookie: auth.cookie, range: 'items=0-5' },
    });
    expect(unsupportedUnitRes.statusCode).toBe(200);
    expect(unsupportedUnitRes.rawPayload.equals(pngBytes)).toBe(true);

    // PDF asset -> inline + PDF CSP
    const pdfRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${pdfFile.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(String(pdfRes.headers['content-disposition'])).toContain('inline');
    expect(pdfRes.headers['content-security-policy']).toBe(
      "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
    );

    // SVG asset -> forced attachment + strict CSP
    const svgRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${svgFile.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(svgRes.statusCode).toBe(200);
    expect(String(svgRes.headers['content-disposition'])).toContain('attachment');
    expect(svgRes.headers['content-security-policy']).toBe("default-src 'none'");
    expect(svgRes.headers['x-content-type-options']).toBe('nosniff');

    // IDOR: unindexed file outside root returns 404
    const idorRes = await app.inject({
      method: 'GET',
      url: `/api/vault/assets/${outsideFile.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(idorRes.statusCode).toBe(404);
  });

  it('supports collab tasks, progress, threads, comments, resolve, summary, and updates', async () => {
    const { app } = setupTestApp();
    const auth = await signInAndGetAuth(app);
    const mutationHeaders = {
      cookie: auth.cookie,
      origin: PUBLIC_BASE_URL,
      'x-csrf-token': auth.csrfToken,
    };

    // Create task
    const createTaskRes = await app.inject({
      method: 'POST',
      url: '/api/collab/tasks',
      headers: mutationHeaders,
      payload: {
        project: 'my-context',
        title: 'Implement REST API',
        status: 'in_progress',
        progressPct: 30,
      },
    });
    expect(createTaskRes.statusCode).toBe(201);
    const task = createTaskRes.json() as { id: string; revision: number };

    // Update task
    const updateTaskRes = await app.inject({
      method: 'PATCH',
      url: `/api/collab/tasks/${task.id}`,
      headers: mutationHeaders,
      payload: {
        expectedRevision: task.revision,
        progressPct: 80,
      },
    });
    expect(updateTaskRes.statusCode).toBe(200);
    expect((updateTaskRes.json() as { revision: number }).revision).toBe(2);

    // Stale revision conflict
    const staleTaskRes = await app.inject({
      method: 'PATCH',
      url: `/api/collab/tasks/${task.id}`,
      headers: mutationHeaders,
      payload: {
        expectedRevision: 1,
        progressPct: 90,
      },
    });
    expect(staleTaskRes.statusCode).toBe(409);

    // List tasks
    const listTasksRes = await app.inject({
      method: 'GET',
      url: '/api/collab/tasks?project=my-context',
      headers: { cookie: auth.cookie },
    });
    expect(listTasksRes.statusCode).toBe(200);
    expect((listTasksRes.json() as { tasks: unknown[] }).tasks).toHaveLength(1);

    // Progress log
    const appendProgressRes = await app.inject({
      method: 'POST',
      url: '/api/collab/progress',
      headers: mutationHeaders,
      payload: {
        project: 'my-context',
        taskId: task.id,
        summary: 'Finished auth and vault routes',
      },
    });
    expect(appendProgressRes.statusCode).toBe(201);

    const listProgressRes = await app.inject({
      method: 'GET',
      url: `/api/collab/progress?taskId=${task.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(listProgressRes.statusCode).toBe(200);
    expect((listProgressRes.json() as { progress: unknown[] }).progress).toHaveLength(1);

    // Thread, comment, resolve
    const createThreadRes = await app.inject({
      method: 'POST',
      url: '/api/collab/threads',
      headers: mutationHeaders,
      payload: {
        project: 'my-context',
        taskId: task.id,
        title: 'Range streaming strategy',
        bodyMd: 'Should we support single byte range first?',
      },
    });
    expect(createThreadRes.statusCode).toBe(201);
    const createdThread = createThreadRes.json() as {
      thread: { id: string; revision: number };
      comments: unknown[];
    };
    expect(createdThread.comments).toHaveLength(1);

    const addCommentRes = await app.inject({
      method: 'POST',
      url: `/api/collab/threads/${createdThread.thread.id}/comments`,
      headers: mutationHeaders,
      payload: { bodyMd: 'Yes, single range covers PDF and media players.' },
    });
    expect(addCommentRes.statusCode).toBe(201);

    const getThreadRes = await app.inject({
      method: 'GET',
      url: `/api/collab/threads/${createdThread.thread.id}`,
      headers: { cookie: auth.cookie },
    });
    expect(getThreadRes.statusCode).toBe(200);
    expect((getThreadRes.json() as { comments: unknown[] }).comments).toHaveLength(2);

    const listThreadsRes = await app.inject({
      method: 'GET',
      url: '/api/collab/threads?project=my-context&status=open',
      headers: { cookie: auth.cookie },
    });
    expect(listThreadsRes.statusCode).toBe(200);
    expect((listThreadsRes.json() as { threads: unknown[] }).threads).toHaveLength(1);

    const resolveThreadRes = await app.inject({
      method: 'PATCH',
      url: `/api/collab/threads/${createdThread.thread.id}/resolve`,
      headers: mutationHeaders,
      payload: {
        expectedRevision: createdThread.thread.revision,
        decisionSummary: 'Adopted single byte range with 206/416 responses.',
      },
    });
    expect(resolveThreadRes.statusCode).toBe(200);
    expect((resolveThreadRes.json() as { status: string }).status).toBe('resolved');

    // Summary and updates
    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/collab/summary?project=my-context',
      headers: { cookie: auth.cookie },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect((summaryRes.json() as { activeTasks: unknown[] }).activeTasks).toHaveLength(1);

    const updatesRes = await app.inject({
      method: 'GET',
      url: '/api/collab/updates?sinceSeq=0&project=my-context&entityTypes=task,progress_log',
      headers: { cookie: auth.cookie },
    });
    expect(updatesRes.statusCode).toBe(200);
    const updates = updatesRes.json() as { events: Array<{ entityType: string }>; nextSeq: number };
    expect(updates.events.length).toBeGreaterThanOrEqual(3);
    expect(
      updates.events.every((e) => e.entityType === 'task' || e.entityType === 'progress_log'),
    ).toBe(true);
    expect(updates.nextSeq).toBeGreaterThan(0);
  });

  it('supports agent token issuance, listing without plaintext, and revocation', async () => {
    const { app } = setupTestApp();
    const auth = await signInAndGetAuth(app);
    const mutationHeaders = {
      cookie: auth.cookie,
      origin: PUBLIC_BASE_URL,
      'x-csrf-token': auth.csrfToken,
    };

    const issueRes = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: mutationHeaders,
      payload: {
        agentId: 'claude-desktop',
        name: 'Desktop MCP Token',
        scopes: ['context:read', 'collab:write'],
      },
    });
    expect(issueRes.statusCode).toBe(201);
    const issued = issueRes.json() as {
      id: string;
      plainTextToken: string;
      scopes: string[];
      revokedAt: string | null;
    };
    expect(issued.plainTextToken.startsWith('mc_')).toBe(true);
    expect(issued.revokedAt).toBeNull();

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { cookie: auth.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json() as { tokens: Array<Record<string, unknown>> };
    expect(listed.tokens).toHaveLength(1);
    expect(listed.tokens[0]?.plainTextToken).toBeUndefined();

    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/tokens/${issued.id}`,
      headers: mutationHeaders,
    });
    expect(revokeRes.statusCode).toBe(200);
    expect((revokeRes.json() as { revokedAt: string | null }).revokedAt).not.toBeNull();
  });

  it('runs DriveSyncScheduler safely and creates SQLite backup via backup script', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'my-context-jobs-'));
    const dbPath = join(tempDir, 'source.db');
    const backupPath = join(tempDir, 'backups', 'snapshot.db');
    const db = openDatabase(dbPath);
    cleanups.push(() => {
      db.close();
      rmSync(tempDir, { recursive: true, force: true });
    });

    const drive = createFakeDriveGateway();
    const root = drive.seedFolder({ id: 'sched-root', name: 'Vault' });
    drive.seedFile({
      id: 'sched-note',
      name: 'Daily.md',
      parentId: root.id,
      mimeType: 'text/markdown',
      contentMd: '# Daily note',
    });

    const oauthTokenStore = new OAuthTokenStore(db, TEST_ENCRYPTION_KEY);
    const vault = createVaultService({
      db,
      drive,
      cacheDir: join(tempDir, 'cache'),
    });

    const scheduler = new DriveSyncScheduler({
      vault,
      oauthTokenStore,
      intervalMs: 60_000,
    });

    // Skips quietly when OAuth is not connected
    expect(await scheduler.runOnce()).toBe('skipped');

    oauthTokenStore.saveTokens({
      email: ALLOWED_EMAIL,
      accessToken: 'tok-1',
      refreshToken: 'ref-1',
    });

    // Skips quietly when root folder is not configured
    expect(await scheduler.runOnce()).toBe('skipped');

    vault.setRootFolderId(root.id);
    expect(await scheduler.runOnce()).toBe('synced');
    expect(vault.getSyncStatus().counts.notes).toBe(1);

    scheduler.start();
    expect(scheduler.isRunning).toBe(true);
    await scheduler.stop();
    expect(scheduler.isRunning).toBe(false);

    // Run SQLite backup helper
    const backupResult = await runBackup({ dbPath, destPath: backupPath });
    expect(backupResult.destPath).toBe(backupPath);
    expect(existsSync(backupPath)).toBe(true);

    // Reject missing source DB and self-overwrite
    await expect(
      runBackup({ dbPath: join(tempDir, 'missing.db'), destPath: backupPath }),
    ).rejects.toThrow('Source SQLite database does not exist');
    await expect(runBackup({ dbPath, destPath: dbPath })).rejects.toThrow(
      'Backup destination path must differ',
    );
    expect(() => parseBackupCliArgs(['--db'])).toThrow('Missing value for --db');
    expect(() => parseBackupCliArgs(['--unknown'])).toThrow('Unsupported option');

    // Scheduler busy deduplication and error recovery
    let resolveDelayedSync: (() => void) | undefined;
    let shouldFail = false;
    const controllableVault = {
      ...vault,
      async triggerSync() {
        if (shouldFail) {
          throw new Error('transient drive error');
        }
        await new Promise<void>((resolve) => {
          resolveDelayedSync = resolve;
        });
        return {
          mode: 'incremental' as const,
          syncedCount: 0,
          trashedCount: 0,
          startPageToken: 'tok',
          syncedAt: new Date().toISOString(),
        };
      },
    };
    const busyScheduler = new DriveSyncScheduler({
      vault: controllableVault,
      oauthTokenStore,
      intervalMs: 60_000,
    });

    const firstRun = busyScheduler.runOnce();
    const secondRun = busyScheduler.runOnce();
    expect(await secondRun).toBe('busy');
    resolveDelayedSync?.();
    expect(await firstRun).toBe('synced');

    shouldFail = true;
    expect(await busyScheduler.runOnce()).toBe('error');

    shouldFail = false;
    const recoveryRun = busyScheduler.runOnce();
    resolveDelayedSync?.();
    expect(await recoveryRun).toBe('synced');

    const restoredDb: DatabaseHandle = openDatabase(backupPath);
    try {
      expect(restoredDb.ping()).toBe(true);
      const countRow = restoredDb.raw
        .prepare("SELECT COUNT(*) AS count FROM vault_files WHERE file_kind = 'note'")
        .get() as { count: number };
      expect(countRow.count).toBe(1);
    } finally {
      restoredDb.close();
    }
  });
});
