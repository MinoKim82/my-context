import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { AppError } from '@my-context/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { VaultService } from '../modules/vault/index.js';
import { parseWithSchema } from './auth-guard.js';

export interface VaultRoutesDeps {
  vault: VaultService;
  sessionGuard: preHandlerHookHandler;
}

const optionalPositiveInt = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  z.coerce.number().int().min(1).max(200).optional(),
);

const searchQuerySchema = z.object({
  q: z.string().trim().min(1),
  folder: z.string().optional(),
  tag: z.string().optional(),
  limit: optionalPositiveInt,
});

const listNotesQuerySchema = z.object({
  folder: z.string().optional(),
  updatedSince: z.string().optional(),
  limit: optionalPositiveInt,
});

const readNoteQuerySchema = z.object({
  path: z.string().optional(),
  fileId: z.string().optional(),
});

const assetParamsSchema = z.object({
  fileId: z.string().trim().min(1),
});

const triggerSyncBodySchema = z
  .object({
    full: z.boolean().optional(),
    rootFolderId: z.string().trim().min(1).optional(),
  })
  .optional();

const updateSettingsBodySchema = z.object({
  rootFolderId: z.string().trim().min(1),
});

function sanitizeAsciiFilename(name: string): string {
  const cleaned = name
    .replace(/[\r\n\0]/g, '')
    .replace(/["\\]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_')
    .trim();
  return cleaned.length > 0 ? cleaned : 'download';
}

function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const asciiFallback = sanitizeAsciiFilename(filename);
  const utf8Encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

function matchesIfNoneMatch(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) {
    return false;
  }
  const normalizedTarget = etag.replace(/^W\//, '').trim();
  const candidates = headerValue.split(',').map((item) => item.trim());
  for (const candidate of candidates) {
    if (candidate === '*') {
      return true;
    }
    if (candidate.replace(/^W\//, '').trim() === normalizedTarget) {
      return true;
    }
  }
  return false;
}

interface ByteRange {
  start: number;
  end: number;
}

function parseSingleByteRange(rangeHeader: string, fileSize: number): ByteRange | null {
  const trimmed = rangeHeader.trim();
  if (!trimmed.startsWith('bytes=')) {
    return null;
  }
  const spec = trimmed.slice('bytes='.length).trim();
  if (spec === '' || spec.includes(',')) {
    return null;
  }
  const dashIndex = spec.indexOf('-');
  if (dashIndex === -1) {
    return null;
  }
  if (fileSize <= 0) {
    return null;
  }

  const startPart = spec.slice(0, dashIndex).trim();
  const endPart = spec.slice(dashIndex + 1).trim();

  if (startPart === '' && endPart === '') {
    return null;
  }

  if (startPart === '') {
    if (!/^\d+$/.test(endPart)) {
      return null;
    }
    const suffixLength = Number.parseInt(endPart, 10);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return null;
    }
    const start = Math.max(0, fileSize - suffixLength);
    return { start, end: fileSize - 1 };
  }

  if (!/^\d+$/.test(startPart)) {
    return null;
  }
  const start = Number.parseInt(startPart, 10);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) {
    return null;
  }

  if (endPart === '') {
    return { start, end: fileSize - 1 };
  }

  if (!/^\d+$/.test(endPart)) {
    return null;
  }
  const parsedEnd = Number.parseInt(endPart, 10);
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) {
    return null;
  }
  const end = Math.min(parsedEnd, fileSize - 1);
  return { start, end };
}

export function registerVaultRoutes(app: FastifyInstance, deps: VaultRoutesDeps): void {
  const { vault, sessionGuard } = deps;

  app.get('/api/vault/tree', { preHandler: sessionGuard }, async (_request, reply) => {
    const tree = vault.getTree();
    return reply.status(200).send({ tree });
  });

  app.get('/api/vault/search', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(searchQuerySchema, request.query, 'query');
    const results = vault.searchNotes({
      query: query.q,
      folder: query.folder,
      tag: query.tag,
      limit: query.limit,
    });
    return reply.status(200).send({ results });
  });

  app.get('/api/vault/notes', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(listNotesQuerySchema, request.query, 'query');
    const notes = vault.listNotes({
      folder: query.folder,
      updatedSince: query.updatedSince,
      limit: query.limit,
    });
    return reply.status(200).send({ notes });
  });

  app.get('/api/vault/note', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(readNoteQuerySchema, request.query, 'query');
    if (!query.path && !query.fileId) {
      throw new AppError('VALIDATION_ERROR', 'Either path or fileId query parameter is required');
    }
    const note = vault.readNote({
      path: query.path,
      driveFileId: query.fileId,
    });
    return reply.status(200).send(note);
  });

  app.get('/api/vault/assets/:fileId', { preHandler: sessionGuard }, async (request, reply) => {
    const params = parseWithSchema(assetParamsSchema, request.params, 'params');
    const asset = await vault.getAsset({ driveFileId: params.fileId });

    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('ETag', asset.etag);
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Cache-Control', 'private, max-age=0, must-revalidate');

    if (asset.inlineAllowed) {
      reply.header('Content-Disposition', buildContentDisposition('inline', asset.name));
      if (asset.mimeType === 'application/pdf') {
        reply.header(
          'Content-Security-Policy',
          "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
        );
      } else {
        reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
      }
    } else {
      reply.header('Content-Disposition', buildContentDisposition('attachment', asset.name));
      reply.header('Content-Security-Policy', "default-src 'none'");
    }

    const ifNoneMatch =
      typeof request.headers['if-none-match'] === 'string'
        ? request.headers['if-none-match']
        : undefined;
    if (matchesIfNoneMatch(ifNoneMatch, asset.etag)) {
      return reply.status(304).send();
    }

    const fileStat = await stat(asset.cachePath);
    const fileSize = fileStat.size;
    const rangeHeader =
      typeof request.headers.range === 'string' ? request.headers.range : undefined;

    if (rangeHeader) {
      const byteRange = parseSingleByteRange(rangeHeader, fileSize);
      if (!byteRange) {
        reply.header('Content-Range', `bytes */${fileSize}`);
        return reply.status(416).send();
      }

      const chunkSize = byteRange.end - byteRange.start + 1;
      reply.header('Content-Range', `bytes ${byteRange.start}-${byteRange.end}/${fileSize}`);
      reply.header('Content-Length', String(chunkSize));
      reply.type(asset.mimeType);
      return reply
        .status(206)
        .send(createReadStream(asset.cachePath, { start: byteRange.start, end: byteRange.end }));
    }

    reply.header('Content-Length', String(fileSize));
    reply.type(asset.mimeType);
    return reply.status(200).send(createReadStream(asset.cachePath));
  });

  app.get('/api/vault/sync/status', { preHandler: sessionGuard }, async (_request, reply) => {
    const status = vault.getSyncStatus();
    return reply.status(200).send(status);
  });

  app.post('/api/vault/sync', { preHandler: sessionGuard }, async (request, reply) => {
    const body = parseWithSchema(triggerSyncBodySchema, request.body, 'body');
    const result = await vault.triggerSync(body ?? {});
    return reply.status(200).send(result);
  });

  app.put('/api/vault/settings', { preHandler: sessionGuard }, async (request, reply) => {
    const body = parseWithSchema(updateSettingsBodySchema, request.body, 'body');
    vault.setRootFolderId(body.rootFolderId);
    const status = vault.getSyncStatus();
    return reply.status(200).send(status);
  });
}
