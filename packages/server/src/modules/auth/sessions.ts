import { randomBytes } from 'node:crypto';
import { AppError } from '@my-context/shared';
import { sha256Hex, timingSafeEqualHex } from '../storage/crypto.js';
import type { DatabaseHandle } from '../storage/db.js';

export const SESSION_COOKIE_NAME = 'mc_session';
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface WebSessionRow {
  id: string;
  email: string;
  csrf_token: string;
  created_at: string;
  expires_at: string;
}

export interface WebSession {
  id: string;
  email: string;
  csrfToken: string;
  createdAt: string;
  expiresAt: string;
}

export interface CreatedWebSession {
  rawToken: string;
  session: WebSession;
}

export interface SessionServiceOptions {
  defaultTtlMs?: number;
  now?: () => number;
}

export interface SessionCookieOptions {
  secure: boolean;
  maxAgeSec: number;
  cookieName?: string;
}

export interface ClearSessionCookieOptions {
  secure: boolean;
  cookieName?: string;
}

export function isAllowedEmail(email: string, allowedEmails: readonly string[]): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized || allowedEmails.length === 0) {
    return false;
  }
  for (const allowed of allowedEmails) {
    if (allowed.trim().toLowerCase() === normalized) {
      return true;
    }
  }
  return false;
}

export function buildSessionCookieHeader(rawToken: string, options: SessionCookieOptions): string {
  const name = options.cookieName ?? SESSION_COOKIE_NAME;
  const maxAge = Math.max(0, Math.floor(options.maxAgeSec));
  const parts = [`${name}=${rawToken}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAge}`];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(options: ClearSessionCookieOptions): string {
  const name = options.cookieName ?? SESSION_COOKIE_NAME;
  const parts = [`${name}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function verifyOriginHeader(
  originHeader: string | undefined,
  publicBaseUrl: string,
): boolean {
  if (!originHeader || originHeader.trim() === '') {
    return false;
  }
  let requestOrigin: URL;
  let expectedOrigin: URL;
  try {
    requestOrigin = new URL(originHeader.trim());
    expectedOrigin = new URL(publicBaseUrl.trim());
  } catch {
    return false;
  }

  if (requestOrigin.origin === 'null' || expectedOrigin.origin === 'null') {
    return false;
  }
  if (requestOrigin.protocol !== 'http:' && requestOrigin.protocol !== 'https:') {
    return false;
  }

  return requestOrigin.origin === expectedOrigin.origin;
}

export class SessionService {
  private readonly defaultTtlMs: number;
  private readonly now: () => number;

  private readonly insertStmt;
  private readonly selectByIdStmt;
  private readonly deleteByIdStmt;
  private readonly deleteExpiredStmt;

  constructor(db: DatabaseHandle, options: SessionServiceOptions = {}) {
    const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_SESSION_TTL_MS;
    if (defaultTtlMs <= 0) {
      throw new AppError('VALIDATION_ERROR', 'Session default TTL must be positive');
    }
    this.defaultTtlMs = defaultTtlMs;
    this.now = options.now ?? (() => Date.now());

    this.insertStmt = db.raw.prepare(`
      INSERT INTO web_sessions (id, email, csrf_token, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    this.selectByIdStmt = db.raw.prepare(`
      SELECT id, email, csrf_token, created_at, expires_at
      FROM web_sessions
      WHERE id = ?
    `);

    this.deleteByIdStmt = db.raw.prepare(`
      DELETE FROM web_sessions
      WHERE id = ?
    `);

    this.deleteExpiredStmt = db.raw.prepare(`
      DELETE FROM web_sessions
      WHERE expires_at <= ?
    `);
  }

  createSession(email: string, ttlMs?: number): CreatedWebSession {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      throw new AppError('VALIDATION_ERROR', 'Session email must not be empty');
    }
    const effectiveTtlMs = ttlMs ?? this.defaultTtlMs;
    if (effectiveTtlMs <= 0) {
      throw new AppError('VALIDATION_ERROR', 'Session TTL must be positive');
    }

    const rawToken = randomBytes(32).toString('base64url');
    const sessionId = sha256Hex(rawToken);
    const csrfToken = randomBytes(32).toString('base64url');
    const nowMs = this.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + effectiveTtlMs).toISOString();

    this.insertStmt.run(sessionId, normalizedEmail, csrfToken, createdAt, expiresAt);

    return {
      rawToken,
      session: {
        id: sessionId,
        email: normalizedEmail,
        csrfToken,
        createdAt,
        expiresAt,
      },
    };
  }

  verifySession(rawToken: string): WebSession | null {
    if (!rawToken) {
      return null;
    }

    const sessionId = sha256Hex(rawToken);
    const row = this.selectByIdStmt.get(sessionId) as WebSessionRow | undefined;
    if (!row) {
      return null;
    }

    if (!timingSafeEqualHex(row.id, sessionId)) {
      return null;
    }

    const expiresAtMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= this.now()) {
      this.deleteByIdStmt.run(row.id);
      return null;
    }

    return {
      id: row.id,
      email: row.email,
      csrfToken: row.csrf_token,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  revokeSession(rawToken: string): boolean {
    if (!rawToken) {
      return false;
    }
    const sessionId = sha256Hex(rawToken);
    const result = this.deleteByIdStmt.run(sessionId);
    return result.changes > 0;
  }

  pruneExpiredSessions(): number {
    const nowIso = new Date(this.now()).toISOString();
    const result = this.deleteExpiredStmt.run(nowIso);
    return result.changes;
  }
}
