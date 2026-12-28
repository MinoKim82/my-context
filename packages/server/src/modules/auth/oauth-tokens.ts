import { AppError } from '@my-context/shared';
import { parseEncryptionKey } from '../../config.js';
import { decryptSecret, encryptSecret } from '../storage/crypto.js';
import type { DatabaseHandle } from '../storage/db.js';
import type { GoogleOAuthClient } from './google-oauth.js';

const DEFAULT_PROVIDER = 'google';
const DEFAULT_REFRESH_BUFFER_MS = 60 * 1000;

interface OAuthTokenRow {
  provider: string;
  email: string;
  access_token_enc: string;
  refresh_token_enc: string | null;
  scope: string | null;
  expires_at: string | null;
  updated_at: string;
}

interface OAuthTokenStatusRow {
  email: string;
  scope: string | null;
  expires_at: string | null;
  has_refresh_token: number;
  updated_at: string;
}

export interface SaveOAuthTokensInput {
  email: string;
  accessToken: string;
  refreshToken?: string | null;
  scope?: string | null;
  expiresAt?: string | null;
}

export interface DecryptedOAuthTokens {
  provider: string;
  email: string;
  accessToken: string;
  refreshToken: string | null;
  scope: string | null;
  expiresAt: string | null;
  updatedAt: string;
}

export interface OAuthTokenStatus {
  connected: boolean;
  email: string | null;
  scope: string | null;
  expiresAt: string | null;
  isExpired: boolean;
  hasRefreshToken: boolean;
  updatedAt: string | null;
}

export interface GoogleOAuthClientConfig {
  clientId: string;
  clientSecret: string;
}

export interface OAuthTokenStoreOptions {
  provider?: string;
  now?: () => number;
  refreshBufferMs?: number;
}

function resolveKeyBuffer(input: string | Buffer | undefined): Buffer | null {
  if (input === undefined) {
    return null;
  }
  if (Buffer.isBuffer(input)) {
    if (input.length !== 32) {
      throw new AppError('INTERNAL_ERROR', 'TOKEN_ENCRYPTION_KEY must be exactly 32 bytes');
    }
    return input;
  }
  if (input.trim() === '') {
    return null;
  }
  try {
    return parseEncryptionKey(input);
  } catch (err) {
    throw new AppError('INTERNAL_ERROR', 'Invalid TOKEN_ENCRYPTION_KEY format', { cause: err });
  }
}

export class OAuthTokenStore {
  private readonly provider: string;
  private readonly key: Buffer | null;
  private readonly now: () => number;
  private readonly refreshBufferMs: number;
  private refreshInFlight: Promise<string> | null = null;

  private readonly selectRowStmt;
  private readonly selectStatusStmt;
  private readonly upsertPreserveRefreshStmt;
  private readonly upsertReplaceRefreshStmt;
  private readonly deleteStmt;

  constructor(
    db: DatabaseHandle,
    encryptionKey: string | Buffer | undefined,
    options: OAuthTokenStoreOptions = {},
  ) {
    this.provider = options.provider ?? DEFAULT_PROVIDER;
    this.key = resolveKeyBuffer(encryptionKey);
    this.now = options.now ?? (() => Date.now());
    this.refreshBufferMs = options.refreshBufferMs ?? DEFAULT_REFRESH_BUFFER_MS;

    this.selectRowStmt = db.raw.prepare(`
      SELECT
        provider,
        email,
        access_token_enc,
        refresh_token_enc,
        scope,
        expires_at,
        updated_at
      FROM oauth_tokens
      WHERE provider = ?
    `);

    this.selectStatusStmt = db.raw.prepare(`
      SELECT
        email,
        scope,
        expires_at,
        CASE WHEN refresh_token_enc IS NOT NULL AND refresh_token_enc != '' THEN 1 ELSE 0 END AS has_refresh_token,
        updated_at
      FROM oauth_tokens
      WHERE provider = ?
    `);

    this.upsertPreserveRefreshStmt = db.raw.prepare(`
      INSERT INTO oauth_tokens (
        provider,
        email,
        access_token_enc,
        refresh_token_enc,
        scope,
        expires_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        email = excluded.email,
        access_token_enc = excluded.access_token_enc,
        refresh_token_enc = COALESCE(excluded.refresh_token_enc, oauth_tokens.refresh_token_enc),
        scope = excluded.scope,
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
    `);

    this.upsertReplaceRefreshStmt = db.raw.prepare(`
      INSERT INTO oauth_tokens (
        provider,
        email,
        access_token_enc,
        refresh_token_enc,
        scope,
        expires_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET
        email = excluded.email,
        access_token_enc = excluded.access_token_enc,
        refresh_token_enc = excluded.refresh_token_enc,
        scope = excluded.scope,
        expires_at = excluded.expires_at,
        updated_at = excluded.updated_at
    `);

    this.deleteStmt = db.raw.prepare(`
      DELETE FROM oauth_tokens
      WHERE provider = ?
    `);
  }

  private requireKey(): Buffer {
    if (!this.key) {
      throw new AppError(
        'INTERNAL_ERROR',
        'TOKEN_ENCRYPTION_KEY is not configured; cannot encrypt or decrypt OAuth tokens',
      );
    }
    return this.key;
  }

  saveTokens(input: SaveOAuthTokensInput): OAuthTokenStatus {
    const key = this.requireKey();
    const email = input.email.trim().toLowerCase();
    if (!email) {
      throw new AppError('VALIDATION_ERROR', 'OAuth email must not be empty');
    }
    if (!input.accessToken) {
      throw new AppError('VALIDATION_ERROR', 'OAuth accessToken must not be empty');
    }

    const accessTokenEnc = encryptSecret(input.accessToken, key);
    const updatedAt = new Date(this.now()).toISOString();
    const scope = input.scope ?? null;
    const expiresAt = input.expiresAt ?? null;

    if (input.refreshToken === undefined) {
      this.upsertPreserveRefreshStmt.run(
        this.provider,
        email,
        accessTokenEnc,
        null,
        scope,
        expiresAt,
        updatedAt,
      );
    } else {
      const refreshTokenEnc =
        input.refreshToken !== null && input.refreshToken.length > 0
          ? encryptSecret(input.refreshToken, key)
          : null;
      this.upsertReplaceRefreshStmt.run(
        this.provider,
        email,
        accessTokenEnc,
        refreshTokenEnc,
        scope,
        expiresAt,
        updatedAt,
      );
    }

    return this.getStatus();
  }

  getDecryptedTokens(): DecryptedOAuthTokens | null {
    const key = this.requireKey();
    const row = this.selectRowStmt.get(this.provider) as OAuthTokenRow | undefined;
    if (!row) {
      return null;
    }

    let accessToken: string;
    let refreshToken: string | null = null;
    try {
      accessToken = decryptSecret(row.access_token_enc, key);
      if (row.refresh_token_enc !== null) {
        refreshToken = decryptSecret(row.refresh_token_enc, key);
      }
    } catch (err) {
      throw new AppError('INTERNAL_ERROR', 'Failed to decrypt stored OAuth tokens', {
        cause: err,
      });
    }

    return {
      provider: row.provider,
      email: row.email,
      accessToken,
      refreshToken,
      scope: row.scope,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
    };
  }

  deleteTokens(): boolean {
    const result = this.deleteStmt.run(this.provider);
    return result.changes > 0;
  }

  getStatus(): OAuthTokenStatus {
    const row = this.selectStatusStmt.get(this.provider) as OAuthTokenStatusRow | undefined;
    if (!row) {
      return {
        connected: false,
        email: null,
        scope: null,
        expiresAt: null,
        isExpired: false,
        hasRefreshToken: false,
        updatedAt: null,
      };
    }

    const expiresAtMs = row.expires_at !== null ? Date.parse(row.expires_at) : Number.NaN;
    const isExpired = Number.isFinite(expiresAtMs) ? expiresAtMs <= this.now() : false;

    return {
      connected: true,
      email: row.email,
      scope: row.scope,
      expiresAt: row.expires_at,
      isExpired,
      hasRefreshToken: row.has_refresh_token === 1,
      updatedAt: row.updated_at,
    };
  }

  async getValidAccessToken(
    oauthClient: GoogleOAuthClient,
    clientConfig: GoogleOAuthClientConfig,
  ): Promise<string> {
    const tokens = this.getDecryptedTokens();
    if (!tokens) {
      throw new AppError('UNAUTHORIZED', 'Google OAuth is not connected');
    }

    const expiresAtMs = tokens.expiresAt !== null ? Date.parse(tokens.expiresAt) : Number.NaN;
    const needsRefresh =
      Number.isFinite(expiresAtMs) && expiresAtMs - this.now() <= this.refreshBufferMs;

    if (!needsRefresh) {
      return tokens.accessToken;
    }

    if (this.refreshInFlight !== null) {
      return this.refreshInFlight;
    }

    if (!tokens.refreshToken) {
      throw new AppError(
        'UNAUTHORIZED',
        'Google OAuth access token expired and no refresh token is available',
      );
    }

    const refreshToken = tokens.refreshToken;
    const refreshPromise = (async (): Promise<string> => {
      let refreshed: Awaited<ReturnType<GoogleOAuthClient['refreshAccessToken']>>;
      try {
        refreshed = await oauthClient.refreshAccessToken({
          clientId: clientConfig.clientId,
          clientSecret: clientConfig.clientSecret,
          refreshToken,
        });
      } catch (err) {
        if (err instanceof AppError && err.code === 'UNAUTHORIZED') {
          throw err;
        }
        throw new AppError('UNAUTHORIZED', 'Failed to refresh Google OAuth access token', {
          cause: err,
        });
      }

      const nextExpiresAt =
        refreshed.expiresAt ??
        (refreshed.expiresInSec !== undefined
          ? new Date(this.now() + refreshed.expiresInSec * 1000).toISOString()
          : null);

      this.saveTokens({
        email: tokens.email,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        scope: refreshed.scope ?? tokens.scope,
        expiresAt: nextExpiresAt,
      });

      return refreshed.accessToken;
    })();

    this.refreshInFlight = refreshPromise;
    try {
      return await refreshPromise;
    } finally {
      this.refreshInFlight = null;
    }
  }
}
