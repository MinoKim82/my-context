import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { AgentScope } from '@my-context/shared';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { sha256Hex } from '../src/modules/storage/crypto.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';

const MCP_TEST_URL = new URL('http://127.0.0.1/mcp');

interface InsertTokenInput {
  id: string;
  agentId: string;
  name: string;
  rawToken: string;
  scopes: AgentScope[];
  revokedAt?: string | null;
}

function insertAgentToken(db: DatabaseHandle, input: InsertTokenInput): void {
  db.raw
    .prepare(`
      INSERT INTO agent_tokens (
        id,
        agent_id,
        name,
        token_hash,
        scopes_json,
        created_at,
        last_used_at,
        revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
    `)
    .run(
      input.id,
      input.agentId,
      input.name,
      sha256Hex(input.rawToken),
      JSON.stringify(input.scopes),
      new Date().toISOString(),
      input.revokedAt ?? null,
    );
}

function createInjectFetch(getApp: () => FastifyInstance): FetchLike {
  return async (url, init) => {
    const targetUrl = typeof url === 'string' ? new URL(url) : url;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key] = value;
      });
    }

    let payload: string | Buffer | undefined;
    if (typeof init?.body === 'string') {
      payload = init.body;
    } else if (init?.body instanceof Uint8Array) {
      payload = Buffer.from(init.body);
    } else if (init?.body instanceof ArrayBuffer) {
      payload = Buffer.from(init.body);
    }

    const res = await getApp().inject({
      method: (init?.method ?? 'GET') as InjectOptions['method'],
      url: `${targetUrl.pathname}${targetUrl.search}`,
      headers,
      payload,
    });

    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(res.headers)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          responseHeaders.append(key, item);
        }
      } else if (value !== undefined) {
        responseHeaders.set(key, String(value));
      }
    }

    const body =
      res.statusCode === 204 || res.statusCode === 304 || res.rawPayload.length === 0
        ? null
        : res.rawPayload;

    return new Response(body, {
      status: res.statusCode,
      statusText: res.statusMessage,
      headers: responseHeaders,
    });
  };
}

function createMcpClient(
  name: string,
  bearerToken: string,
  getApp: () => FastifyInstance,
): { client: Client; transport: StreamableHTTPClientTransport } {
  const transport = new StreamableHTTPClientTransport(MCP_TEST_URL, {
    fetch: createInjectFetch(getApp),
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });
  const client = new Client({
    name,
    version: '0.1.0',
  });
  return { client, transport };
}

function parseWhoamiPayload(result: Awaited<ReturnType<Client['callTool']>>): {
  agentId: string;
  scopes: AgentScope[];
  status: string;
} {
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error('Expected non-empty content array from whoami tool');
  }
  const first = content[0] as { type: string; text?: string };
  if (first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('Expected text content from whoami tool');
  }
  return JSON.parse(first.text) as {
    agentId: string;
    scopes: AgentScope[];
    status: string;
  };
}

describe('MCP Streamable HTTP stateless endpoint (/mcp)', () => {
  let db: DatabaseHandle | undefined;
  const appsToClose: FastifyInstance[] = [];
  const clientsToClose: Client[] = [];

  afterEach(async () => {
    while (clientsToClose.length > 0) {
      const client = clientsToClose.pop();
      await client?.close().catch(() => undefined);
    }
    while (appsToClose.length > 0) {
      const app = appsToClose.pop();
      await app?.close().catch(() => undefined);
    }
    db?.close();
    db = undefined;
  });

  it('lists whoami tool, returns server-bound agentId and scopes, and updates last_used_at', async () => {
    db = openDatabase(':memory:');
    insertAgentToken(db, {
      id: 'tok-claude',
      agentId: 'claude-code',
      name: 'Claude Code',
      rawToken: 'secret-token-claude',
      scopes: ['context:read', 'collab:write'],
    });

    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const { client, transport } = createMcpClient('test-claude', 'secret-token-claude', () => app);
    clientsToClose.push(client);
    await client.connect(transport);

    const toolsResult = await client.listTools();
    expect(toolsResult.tools.some((tool) => tool.name === 'whoami')).toBe(true);

    const callResult = await client.callTool({ name: 'whoami', arguments: {} });
    expect(parseWhoamiPayload(callResult)).toEqual({
      agentId: 'claude-code',
      scopes: ['context:read', 'collab:write'],
      status: 'ok',
    });

    const row = db.raw
      .prepare('SELECT last_used_at FROM agent_tokens WHERE id = ?')
      .get('tok-claude') as { last_used_at: string | null };
    expect(row.last_used_at).not.toBeNull();
  });

  it('isolates concurrent whoami calls across different agents without cross-contamination', async () => {
    db = openDatabase(':memory:');
    insertAgentToken(db, {
      id: 'tok-a',
      agentId: 'agent-a',
      name: 'Agent A',
      rawToken: 'token-agent-a',
      scopes: ['context:read'],
    });
    insertAgentToken(db, {
      id: 'tok-b',
      agentId: 'agent-b',
      name: 'Agent B',
      rawToken: 'token-agent-b',
      scopes: ['context:read', 'vault:write', 'collab:write'],
    });

    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const clientA = createMcpClient('client-a', 'token-agent-a', () => app);
    const clientB = createMcpClient('client-b', 'token-agent-b', () => app);
    clientsToClose.push(clientA.client, clientB.client);

    await Promise.all([
      clientA.client.connect(clientA.transport),
      clientB.client.connect(clientB.transport),
    ]);

    const iterations = 10;
    const [resultsA, resultsB] = await Promise.all([
      Promise.all(
        Array.from({ length: iterations }, () =>
          clientA.client.callTool({ name: 'whoami', arguments: {} }),
        ),
      ),
      Promise.all(
        Array.from({ length: iterations }, () =>
          clientB.client.callTool({ name: 'whoami', arguments: {} }),
        ),
      ),
    ]);

    for (const res of resultsA) {
      expect(parseWhoamiPayload(res)).toEqual({
        agentId: 'agent-a',
        scopes: ['context:read'],
        status: 'ok',
      });
    }
    for (const res of resultsB) {
      expect(parseWhoamiPayload(res)).toEqual({
        agentId: 'agent-b',
        scopes: ['context:read', 'vault:write', 'collab:write'],
        status: 'ok',
      });
    }
  });

  it('continues serving requests immediately after server restart without session errors', async () => {
    db = openDatabase(':memory:');
    insertAgentToken(db, {
      id: 'tok-restart',
      agentId: 'codex-agent',
      name: 'Codex',
      rawToken: 'token-restart-test',
      scopes: ['context:read', 'collab:write'],
    });

    const config = loadConfig({ NODE_ENV: 'test' });
    let currentApp = buildApp({ db, config });
    appsToClose.push(currentApp);

    const { client, transport } = createMcpClient(
      'client-restart',
      'token-restart-test',
      () => currentApp,
    );
    clientsToClose.push(client);

    await client.connect(transport);
    const beforeRestart = await client.callTool({ name: 'whoami', arguments: {} });
    expect(parseWhoamiPayload(beforeRestart).agentId).toBe('codex-agent');

    await currentApp.close();
    currentApp = buildApp({ db, config });
    appsToClose.push(currentApp);

    const afterRestart = await client.callTool({ name: 'whoami', arguments: {} });
    expect(parseWhoamiPayload(afterRestart)).toEqual({
      agentId: 'codex-agent',
      scopes: ['context:read', 'collab:write'],
      status: 'ok',
    });
  });

  it('returns 405 Method Not Allowed with Allow: POST for GET and DELETE /mcp', async () => {
    db = openDatabase(':memory:');
    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const getRes = await app.inject({ method: 'GET', url: '/mcp' });
    expect(getRes.statusCode).toBe(405);
    expect(getRes.headers.allow).toBe('POST');

    const deleteRes = await app.inject({ method: 'DELETE', url: '/mcp' });
    expect(deleteRes.statusCode).toBe(405);
    expect(deleteRes.headers.allow).toBe('POST');
  });

  it('returns 401 for missing header, invalid scheme, unknown token, and revoked token', async () => {
    db = openDatabase(':memory:');
    insertAgentToken(db, {
      id: 'tok-revoked',
      agentId: 'revoked-agent',
      name: 'Revoked Agent',
      rawToken: 'token-revoked',
      scopes: ['context:read'],
      revokedAt: new Date().toISOString(),
    });

    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const rpcBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    };

    const cases: Array<{ label: string; headers?: Record<string, string> }> = [
      { label: 'missing Authorization header' },
      { label: 'invalid scheme', headers: { authorization: 'Basic dXNlcjpwYXNz' } },
      { label: 'empty bearer token', headers: { authorization: 'Bearer   ' } },
      {
        label: 'extra argument after bearer token',
        headers: { authorization: 'Bearer token-revoked extra' },
      },
      { label: 'unregistered token', headers: { authorization: 'Bearer unknown-token' } },
      { label: 'revoked token', headers: { authorization: 'Bearer token-revoked' } },
    ];

    for (const testCase of cases) {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...testCase.headers,
        },
        payload: rpcBody,
      });

      expect(res.statusCode, testCase.label).toBe(401);
      expect(res.headers['www-authenticate'], testCase.label).toBe('Bearer');
      expect(res.json(), testCase.label).toMatchObject({
        error: {
          code: 'UNAUTHORIZED',
        },
      });
    }
  });

  it('handles scopes_json corruption with 401 fail-closed and deduplicates valid scopes', async () => {
    db = openDatabase(':memory:');
    const now = new Date().toISOString();
    const insertRaw = db.raw.prepare(`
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

    insertRaw.run(
      'tok-bad-json',
      'agent-bad-json',
      'Bad JSON',
      sha256Hex('token-bad-json'),
      '{not-json',
      now,
    );
    insertRaw.run(
      'tok-non-array',
      'agent-non-array',
      'Non Array',
      sha256Hex('token-non-array'),
      JSON.stringify({ scope: 'context:read' }),
      now,
    );
    insertRaw.run(
      'tok-invalid-scope',
      'agent-invalid-scope',
      'Invalid Scope',
      sha256Hex('token-invalid-scope'),
      JSON.stringify(['context:read', 'admin:all']),
      now,
    );
    insertRaw.run(
      'tok-dup-scopes',
      'agent-dup',
      'Duplicate Scopes',
      sha256Hex('token-dup-scopes'),
      JSON.stringify(['context:read', 'context:read', 'collab:write', 'context:read']),
      now,
    );

    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const rpcBody = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    for (const rawToken of ['token-bad-json', 'token-non-array', 'token-invalid-scope']) {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          authorization: `Bearer ${rawToken}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        payload: rpcBody,
      });
      expect(res.statusCode, rawToken).toBe(401);
      expect(res.headers['www-authenticate'], rawToken).toBe('Bearer');
    }

    const { client, transport } = createMcpClient('client-dup', 'token-dup-scopes', () => app);
    clientsToClose.push(client);
    await client.connect(transport);

    const res = await client.callTool({ name: 'whoami', arguments: {} });
    expect(parseWhoamiPayload(res)).toEqual({
      agentId: 'agent-dup',
      scopes: ['context:read', 'collab:write'],
      status: 'ok',
    });
  });

  it('accepts case-insensitive bearer scheme with multiple spaces and ignores spoofed whoami args', async () => {
    db = openDatabase(':memory:');
    insertAgentToken(db, {
      id: 'tok-boundary',
      agentId: 'real-agent',
      name: 'Boundary Agent',
      rawToken: 'token-boundary',
      scopes: ['context:read'],
    });

    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const transport = new StreamableHTTPClientTransport(MCP_TEST_URL, {
      fetch: createInjectFetch(() => app),
      requestInit: {
        headers: {
          Authorization: 'bearer    token-boundary',
        },
      },
    });
    const client = new Client({ name: 'client-boundary', version: '0.1.0' });
    clientsToClose.push(client);

    await client.connect(transport);
    const callResult = await client.callTool({
      name: 'whoami',
      arguments: { agentId: 'spoofed' },
    });

    expect(parseWhoamiPayload(callResult)).toEqual({
      agentId: 'real-agent',
      scopes: ['context:read'],
      status: 'ok',
    });
  });

  it('returns stateless JSON response without mcp-session-id and 500 when authenticate throws', async () => {
    db = openDatabase(':memory:');
    insertAgentToken(db, {
      id: 'tok-stateless',
      agentId: 'stateless-agent',
      name: 'Stateless Agent',
      rawToken: 'token-stateless',
      scopes: ['context:read'],
    });

    const app = buildApp({ db, config: loadConfig({ NODE_ENV: 'test' }) });
    appsToClose.push(app);

    const initRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer token-stateless',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'raw-test', version: '0.1.0' },
        },
      },
    });

    expect(initRes.statusCode).toBe(200);
    expect(initRes.headers['mcp-session-id']).toBeUndefined();
    expect(String(initRes.headers['content-type'])).toContain('application/json');

    const failingApp = buildApp({
      db,
      config: loadConfig({ NODE_ENV: 'test' }),
      mcpAuthenticate: async () => {
        throw new Error('auth backend failure');
      },
    });
    appsToClose.push(failingApp);

    const errRes = await failingApp.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer token-stateless',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });

    expect(errRes.statusCode).toBe(500);
    expect(errRes.json()).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
  });
});
