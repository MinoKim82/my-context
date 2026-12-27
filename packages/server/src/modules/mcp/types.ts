import type { AgentScope } from '@my-context/shared';

export interface McpAuthContext {
  tokenId: string;
  agentId: string;
  scopes: AgentScope[];
}

export type McpAuthenticator = (
  bearerToken: string,
) => McpAuthContext | null | Promise<McpAuthContext | null>;
