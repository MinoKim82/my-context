import { AGENT_SCOPES, type AgentScope } from '@my-context/shared';
import { sha256Hex, timingSafeEqualHex } from '../storage/crypto.js';
import type { DatabaseHandle } from '../storage/db.js';
import type { McpAuthContext, McpAuthenticator } from './types.js';

interface AgentTokenRow {
  id: string;
  agent_id: string;
  token_hash: string;
  scopes_json: string;
}

const VALID_SCOPE_SET = new Set<string>(AGENT_SCOPES);

function parseScopes(scopesJson: string): AgentScope[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(scopesJson);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  const scopes = new Set<AgentScope>();
  for (const item of parsed) {
    if (typeof item !== 'string' || !VALID_SCOPE_SET.has(item)) {
      return null;
    }
    scopes.add(item as AgentScope);
  }
  return [...scopes];
}

export function createDbTokenAuthenticator(db: DatabaseHandle): McpAuthenticator {
  const selectActiveTokenStmt = db.raw.prepare(`
    SELECT id, agent_id, token_hash, scopes_json
    FROM agent_tokens
    WHERE token_hash = ? AND revoked_at IS NULL
  `);

  const updateLastUsedStmt = db.raw.prepare(`
    UPDATE agent_tokens
    SET last_used_at = ?
    WHERE id = ?
  `);

  return (bearerToken: string): McpAuthContext | null => {
    if (bearerToken.length === 0) {
      return null;
    }

    const tokenHash = sha256Hex(bearerToken);
    const row = selectActiveTokenStmt.get(tokenHash) as AgentTokenRow | undefined;
    if (!row) {
      return null;
    }

    if (!timingSafeEqualHex(row.token_hash, tokenHash)) {
      return null;
    }

    const scopes = parseScopes(row.scopes_json);
    if (scopes === null) {
      return null;
    }

    updateLastUsedStmt.run(new Date().toISOString(), row.id);

    return {
      tokenId: row.id,
      agentId: row.agent_id,
      scopes,
    };
  };
}
