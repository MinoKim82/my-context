import {
  ACTIVITY_ENTITY_TYPES,
  type ActivityEntityType,
  TASK_STATUSES,
  THREAD_STATUSES,
} from '@my-context/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { CollabService } from '../modules/collab/index.js';
import { getRequiredSession, parseWithSchema } from './auth-guard.js';

export interface CollabRoutesDeps {
  collab: CollabService;
  sessionGuard: preHandlerHookHandler;
}

const optionalPositiveInt = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  z.coerce.number().int().min(1).max(200).optional(),
);

const optionalNonNegativeInt = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  z.coerce.number().int().min(0).optional(),
);

const entityTypeSchema = z.enum(ACTIVITY_ENTITY_TYPES);

const summaryQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  limit: optionalPositiveInt,
});

const listTasksQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  assigneeAgentId: z.string().trim().min(1).optional(),
  limit: optionalPositiveInt,
});

const createTaskBodySchema = z.object({
  project: z.string().trim().min(1),
  title: z.string().trim().min(1),
  descriptionMd: z.string().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  assigneeAgentId: z.string().trim().min(1).nullable().optional(),
  progressPct: z.number().int().min(0).max(100).optional(),
});

const updateTaskBodySchema = z.object({
  expectedRevision: z.number().int().min(1),
  title: z.string().trim().min(1).optional(),
  descriptionMd: z.string().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  assigneeAgentId: z.string().trim().min(1).nullable().optional(),
  progressPct: z.number().int().min(0).max(100).optional(),
});

const idParamsSchema = z.object({
  id: z.string().trim().min(1),
});

const listProgressQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  taskId: z.string().trim().min(1).optional(),
  limit: optionalPositiveInt,
});

const appendProgressBodySchema = z.object({
  project: z.string().trim().min(1),
  taskId: z.string().trim().min(1).nullable().optional(),
  summary: z.string().trim().min(1),
  detailsMd: z.string().optional(),
});

const listThreadsQuerySchema = z.object({
  project: z.string().trim().min(1).optional(),
  taskId: z.string().trim().min(1).optional(),
  status: z.enum(THREAD_STATUSES).optional(),
  limit: optionalPositiveInt,
});

const createThreadBodySchema = z.object({
  project: z.string().trim().min(1),
  taskId: z.string().trim().min(1).nullable().optional(),
  title: z.string().trim().min(1),
  bodyMd: z.string().min(1),
});

const addCommentBodySchema = z.object({
  bodyMd: z.string().min(1),
});

const resolveThreadBodySchema = z.object({
  expectedRevision: z.number().int().min(1),
  decisionSummary: z.string().trim().min(1),
  status: z.enum(['resolved', 'archived']).optional(),
});

const listUpdatesQuerySchema = z.object({
  sinceSeq: optionalNonNegativeInt,
  sinceIso: z.string().trim().min(1).optional(),
  project: z.string().trim().min(1).optional(),
  entityTypes: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((raw): string[] | undefined => {
      if (raw === undefined) {
        return undefined;
      }
      const list = Array.isArray(raw) ? raw : raw.split(',');
      const cleaned = list.map((item) => item.trim()).filter((item) => item.length > 0);
      return cleaned.length > 0 ? cleaned : undefined;
    })
    .pipe(z.array(entityTypeSchema).optional()),
  limit: optionalPositiveInt,
});

export function registerCollabRoutes(app: FastifyInstance, deps: CollabRoutesDeps): void {
  const { collab, sessionGuard } = deps;

  app.get('/api/collab/summary', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(summaryQuerySchema, request.query, 'query');
    const summary = collab.getCollabSummary(query);
    return reply.status(200).send(summary);
  });

  app.get('/api/collab/tasks', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(listTasksQuerySchema, request.query, 'query');
    const tasks = collab.listTasks(query);
    return reply.status(200).send({ tasks });
  });

  app.post('/api/collab/tasks', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const body = parseWithSchema(createTaskBodySchema, request.body, 'body');
    const created = collab.createTask({
      ...body,
      actorId: session.email,
    });
    return reply.status(201).send(created);
  });

  app.patch('/api/collab/tasks/:id', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const params = parseWithSchema(idParamsSchema, request.params, 'params');
    const body = parseWithSchema(updateTaskBodySchema, request.body, 'body');
    const updated = collab.updateTask({
      taskId: params.id,
      ...body,
      actorId: session.email,
    });
    return reply.status(200).send(updated);
  });

  app.get('/api/collab/progress', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(listProgressQuerySchema, request.query, 'query');
    const progress = collab.listProgress(query);
    return reply.status(200).send({ progress });
  });

  app.post('/api/collab/progress', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const body = parseWithSchema(appendProgressBodySchema, request.body, 'body');
    const created = collab.appendProgress({
      ...body,
      actorId: session.email,
    });
    return reply.status(201).send(created);
  });

  app.get('/api/collab/threads', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(listThreadsQuerySchema, request.query, 'query');
    const threads = collab.listThreads(query);
    return reply.status(200).send({ threads });
  });

  app.get('/api/collab/threads/:id', { preHandler: sessionGuard }, async (request, reply) => {
    const params = parseWithSchema(idParamsSchema, request.params, 'params');
    const detail = collab.getThreadWithComments(params.id);
    return reply.status(200).send(detail);
  });

  app.post('/api/collab/threads', { preHandler: sessionGuard }, async (request, reply) => {
    const session = getRequiredSession(request);
    const body = parseWithSchema(createThreadBodySchema, request.body, 'body');
    const created = collab.createThread({
      ...body,
      actorId: session.email,
    });
    return reply.status(201).send(created);
  });

  app.post(
    '/api/collab/threads/:id/comments',
    { preHandler: sessionGuard },
    async (request, reply) => {
      const session = getRequiredSession(request);
      const params = parseWithSchema(idParamsSchema, request.params, 'params');
      const body = parseWithSchema(addCommentBodySchema, request.body, 'body');
      const comment = collab.addComment({
        threadId: params.id,
        bodyMd: body.bodyMd,
        actorId: session.email,
      });
      return reply.status(201).send(comment);
    },
  );

  app.patch(
    '/api/collab/threads/:id/resolve',
    { preHandler: sessionGuard },
    async (request, reply) => {
      const session = getRequiredSession(request);
      const params = parseWithSchema(idParamsSchema, request.params, 'params');
      const body = parseWithSchema(resolveThreadBodySchema, request.body, 'body');
      const resolved = collab.resolveThread({
        threadId: params.id,
        ...body,
        actorId: session.email,
      });
      return reply.status(200).send(resolved);
    },
  );

  app.get('/api/collab/updates', { preHandler: sessionGuard }, async (request, reply) => {
    const query = parseWithSchema(listUpdatesQuerySchema, request.query, 'query');
    const updates = collab.listUpdates({
      sinceSeq: query.sinceSeq,
      sinceIso: query.sinceIso,
      project: query.project,
      entityTypes: query.entityTypes as ActivityEntityType[] | undefined,
      limit: query.limit,
    });
    return reply.status(200).send(updates);
  });
}
