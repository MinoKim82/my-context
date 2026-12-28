import type { AgentScope } from '@my-context/shared';
import type { CollabService } from '../collab/index.js';
import type { ProfileService } from '../profile/index.js';
import type { VaultService } from '../vault/index.js';

export interface McpAuthContext {
  tokenId: string;
  agentId: string;
  scopes: AgentScope[];
}

export type McpAuthenticator = (
  bearerToken: string,
) => McpAuthContext | null | Promise<McpAuthContext | null>;

export interface McpServices {
  profile: ProfileService;
  vault: VaultService;
  collab: CollabService;
}
