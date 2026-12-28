import { PROFILE_SECTION_SLUGS } from '@my-context/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { ProfileService } from '../modules/profile/index.js';
import { getRequiredSession, parseWithSchema } from './auth-guard.js';

export interface ProfileRoutesDeps {
  profile: ProfileService;
  sessionGuard: preHandlerHookHandler;
}

const profileQuerySchema = z.object({
  includePinnedContent: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((val) => val === 'true' || val === '1'),
});

const slugParamsSchema = z.object({
  slug: z.enum(PROFILE_SECTION_SLUGS),
});

const upsertSectionBodySchema = z.object({
  title: z.string().optional(),
  contentMd: z.string(),
  expectedUpdatedAt: z.string().nullable().optional(),
});

const pinNoteBodySchema = z.object({
  driveFileId: z.string().trim().min(1),
});

const reorderPinsBodySchema = z.object({
  driveFileIds: z.array(z.string().trim().min(1)),
});

const driveFileIdParamsSchema = z.object({
  driveFileId: z.string().trim().min(1),
});

export function registerProfileRoutes(app: FastifyInstance, deps: ProfileRoutesDeps): void {
  const { profile, sessionGuard } = deps;

  app.get('/api/profile', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(profileQuerySchema, request.query, 'query');
    const bundle = profile.getProfileBundle({
      includePinnedContent: query.includePinnedContent,
    });
    return reply.status(200).send(bundle);
  });

  app.put('/api/profile/:slug', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const params = parseWithSchema(slugParamsSchema, request.params, 'params');
    const body = parseWithSchema(upsertSectionBodySchema, request.body, 'body');

    const updated = profile.upsertSection({
      slug: params.slug,
      title: body.title,
      contentMd: body.contentMd,
      expectedUpdatedAt: body.expectedUpdatedAt,
      actorId: session.email,
    });
    return reply.status(200).send(updated);
  });

  app.post('/api/profile/pins', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const body = parseWithSchema(pinNoteBodySchema, request.body, 'body');

    const pinned = profile.pinNote({
      driveFileId: body.driveFileId,
      actorId: session.email,
    });
    return reply.status(201).send(pinned);
  });

  app.patch('/api/profile/pins/order', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const body = parseWithSchema(reorderPinsBodySchema, request.body, 'body');

    const pinnedNotes = profile.reorderPins({
      driveFileIds: body.driveFileIds,
      actorId: session.email,
    });
    return reply.status(200).send({ pinnedNotes });
  });

  app.delete(
    '/api/profile/pins/:driveFileId',
    { preHandler: sessionGuard },
    async (request, reply) => {
      const session = getRequiredSession(request);
      const params = parseWithSchema(driveFileIdParamsSchema, request.params, 'params');

      profile.unpinNote({
        driveFileId: params.driveFileId,
        actorId: session.email,
      });
      return reply.status(200).send({ ok: true });
    },
  );
}
