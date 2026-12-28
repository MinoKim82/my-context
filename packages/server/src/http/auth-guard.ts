import { timingSafeEqual } from 'node:crypto';
import { AppError } from '@my-context/shared';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { z } from 'zod';
import {
  SESSION_COOKIE_NAME,
  type SessionService,
  type WebSession,
  verifyOriginHeader,
} from '../modules/auth/index.js';

declare module 'fastify' {
  interface FastifyRequest {
    webSession?: WebSession;
    rawSessionToken?: string;
  }
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function parseCookieHeader(
  cookieHeader: string | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (name !== cookieName) {
      continue;
    }
    const value = part.slice(eqIndex + 1).trim();
    return value.length > 0 ? value : null;
  }
  return null;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function extractSessionToken(request: FastifyRequest): string | null {
  const cookieHeader =
    typeof request.headers.cookie === 'string' ? request.headers.cookie : undefined;
  return parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
}

export function requireSession(
  request: FastifyRequest,
  sessions: SessionService,
): { session: WebSession; rawToken: string } {
  const rawToken = extractSessionToken(request);
  if (!rawToken) {
    throw new AppError('UNAUTHORIZED', 'Authentication required');
  }
  const session = sessions.verifySession(rawToken);
  if (!session) {
    throw new AppError('UNAUTHORIZED', 'Invalid or expired session');
  }
  return { session, rawToken };
}

export function verifyMutationSecurity(
  request: FastifyRequest,
  session: WebSession,
  publicBaseUrl: string,
): void {
  const originHeader =
    typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
  if (!verifyOriginHeader(originHeader, publicBaseUrl)) {
    throw new AppError('FORBIDDEN', 'Invalid or missing Origin header');
  }

  const csrfHeader = request.headers['x-csrf-token'];
  if (typeof csrfHeader !== 'string' || !timingSafeEqualString(csrfHeader, session.csrfToken)) {
    throw new AppError('FORBIDDEN', 'Invalid or missing CSRF token');
  }
}

export interface SessionGuardOptions {
  sessions: SessionService;
  publicBaseUrl: string;
}

export function createSessionGuard(options: SessionGuardOptions): preHandlerHookHandler {
  return async (request) => {
    const { session, rawToken } = requireSession(request, options.sessions);
    if (MUTATION_METHODS.has(request.method.toUpperCase())) {
      verifyMutationSecurity(request, session, options.publicBaseUrl);
    }
    request.webSession = session;
    request.rawSessionToken = rawToken;
  };
}

export function getRequiredSession(request: FastifyRequest): WebSession {
  if (!request.webSession) {
    throw new AppError('UNAUTHORIZED', 'Authentication required');
  }
  return request.webSession;
}

export function parseWithSchema<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
  label = 'request payload',
): z.infer<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const message = firstIssue
      ? `Invalid ${label}: ${firstIssue.path.join('.') || 'input'} - ${firstIssue.message}`
      : `Invalid ${label}`;
    throw new AppError('VALIDATION_ERROR', message, {
      details: {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  return parsed.data;
}
