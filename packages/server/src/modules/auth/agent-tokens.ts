import { randomBytes, randomUUID } from 'node:crypto';
import { AGENT_SCOPES, type AgentScope, AppError } from '@my-context/shared';
import { sha256Hex } from '../storage/crypto.js';
import type { DatabaseHandle } from '../storage/db.js';

const TOKEN_PREFIX = 'mc_';
const VALID_SCOPE_SET = new Set<string>(AGENT_SCOPES);

interface AgentTokenMetaRow {
  id: string;
  agent_id: string;
  name: string;
  scopes_json: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface IssueAgentTokenInput {
  agentId: string;
  name: string;
  scopes: readonly string[];
}

export interface AgentTokenMeta {
  id: string;
  agentId: string;
  name: string;
  scopes: AgentScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface IssuedAgentToken extends AgentTokenMeta {
  plainTextToken: string;
}

export interface AgentTokenServiceOptions {
  now?: () => number;
}

function validateAndDedupeScopes(scopes: readonly string[]): AgentScope[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'At least one agent scope is required');
  }

  const deduped: AgentScope[] = [];
  const seen = new Set<string>();
  for (const scope of scopes) {
    if (typeof scope !== 'string' || !VALID_SCOPE_SET.has(scope)) {
      throw new AppError('VALIDATION_ERROR', `Invalid agent scope: ${String(scope)}`);
    }
    if (!seen.has(scope)) {
      seen.add(scope);
      deduped.push(scope as AgentScope);
    }
  }
  return deduped;
}

function parseStoredScopes(scopesJson: string): AgentScope[] {
  try {
    const parsed: unknown = JSON.parse(scopesJson);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (item): item is AgentScope => typeof item === 'string' && VALID_SCOPE_SET.has(item),
    );
  } catch {
    return [];
  }
}

function toMeta(row: AgentTokenMetaRow): AgentTokenMeta {
  return {
    id: row.id,
    agentId: row.agent_id,
    name: row.name,
    scopes: parseStoredScopes(row.scopes_json),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export class AgentTokenService {
  private readonly now: () => number;

  private readonly insertStmt;
  private readonly selectAllStmt;
  private readonly selectByIdStmt;
  private readonly revokeStmt;

  constructor(db: DatabaseHandle, options: AgentTokenServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now());

    this.insertStmt = db.raw.prepare(`
      INSERT INTO agent_tokens (
        id,
        agent_id,
        name,
        token_hash,
        scopes_json,
        created_at,
        last_used_at,
        revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
    `);

    this.selectAllStmt = db.raw.prepare(`
      SELECT
        id,
        agent_id,
        name,
        scopes_json,
        created_at,
        last_used_at,
        revoked_at
      FROM agent_tokens
      ORDER BY created_at DESC, id ASC
    `);

    this.selectByIdStmt = db.raw.prepare(`
      SELECT
        id,
        agent_id,
        name,
        scopes_json,
        created_at,
        last_used_at,
        revoked_at
      FROM agent_tokens
      WHERE id = ?
    `);

    this.revokeStmt = db.raw.prepare(`
      UPDATE agent_tokens
      SET revoked_at = COALESCE(revoked_at, ?)
      WHERE id = ?
    `);
  }

  issueToken(input: IssueAgentTokenInput): IssuedAgentToken {
    const agentId = input.agentId.trim();
    const name = input.name.trim();
    if (!agentId) {
      throw new AppError('VALIDATION_ERROR', 'agentId must not be empty');
    }
    if (!name) {
      throw new AppError('VALIDATION_ERROR', 'Token name must not be empty');
    }

    const scopes = validateAndDedupeScopes(input.scopes);
    const id = randomUUID();
    const plainTextToken = `${TOKEN_PREFIX}${randomBytes(32).toString('hex')}`;
    const tokenHash = sha256Hex(plainTextToken);
    const createdAt = new Date(this.now()).toISOString();

    this.insertStmt.run(id, agentId, name, tokenHash, JSON.stringify(scopes), createdAt);

    return {
      id,
      agentId,
      name,
      scopes,
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
      plainTextToken,
    };
  }

  listTokens(): AgentTokenMeta[] {
    const rows = this.selectAllStmt.all() as AgentTokenMetaRow[];
    return rows.map(toMeta);
  }

  revokeToken(id: string): AgentTokenMeta {
    const existing = this.selectByIdStmt.get(id) as AgentTokenMetaRow | undefined;
    if (!existing) {
      throw new AppError('NOT_FOUND', `Agent token not found: ${id}`);
    }

    const revokedAt = new Date(this.now()).toISOString();
    this.revokeStmt.run(revokedAt, id);

    const updated = this.selectByIdStmt.get(id) as AgentTokenMetaRow;
    return toMeta(updated);
  }
}
