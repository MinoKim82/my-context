import { AGENT_SCOPES } from '@my-context/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { AgentTokenService } from '../modules/auth/index.js';
import { parseWithSchema } from './auth-guard.js';

export interface TokenRoutesDeps {
  agentTokens: AgentTokenService;
  sessionGuard: preHandlerHookHandler;
}

const issueTokenBodySchema = z.object({
  agentId: z.string().trim().min(1),
  name: z.string().trim().min(1),
  scopes: z.array(z.enum(AGENT_SCOPES)).min(1),
});

const tokenIdParamsSchema = z.object({
  id: z.string().trim().min(1),
});

export function registerTokenRoutes(app: FastifyInstance, deps: TokenRoutesDeps): void {
  const { agentTokens, sessionGuard } = deps;

  app.get('/api/tokens', { preHandler: sessionGuard }, async (_request, reply) => {
    const tokens = agentTokens.listTokens();
    return reply.status(200).send({ tokens });
  });

  app.post('/api/tokens', { preHandler: sessionGuard }, async (request, reply) => {
    const body = parseWithSchema(issueTokenBodySchema, request.body, 'body');
    const issued = agentTokens.issueToken(body);
    return reply.status(201).send(issued);
  });

  app.delete('/api/tokens/:id', { preHandler: sessionGuard }, async (request, reply) => {
    const params = parseWithSchema(tokenIdParamsSchema, request.params, 'params');
    const revoked = agentTokens.revokeToken(params.id);
    return reply.status(200).send(revoked);
  });
}
