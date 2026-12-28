import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { AgentScope, ErrorResponseBody } from '@my-context/shared';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type CollabService,
  type CollabSummary,
  type DiscussionCommentRecord,
  type DiscussionThreadRecord,
  type DiscussionThreadWithComments,
  type ListUpdatesResult,
  type ProgressLogRecord,
  type TaskRecord,
  createCollabService,
} from '../src/modules/collab/index.js';
import {
  type McpServices,
  createDbTokenAuthenticator,
  registerMcpRoutes,
} from '../src/modules/mcp/index.js';
import {
  type ProfileBundle,
  type ProfileService,
  createProfileService,
} from '../src/modules/profile/index.js';
import { sha256Hex } from '../src/modules/storage/crypto.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';
import {
  type FakeDriveGateway,
  type VaultNoteDetail,
  type VaultNoteSearchResult,
  type VaultNoteSummary,
  type VaultService,
  type VaultSyncStatus,
  type VaultTreeNode,
  createFakeDriveGateway,
  createVaultService,
} from '../src/modules/vault/index.js';

const MCP_TEST_URL = new URL('http://127.0.0.1/mcp');
const ROOT_FOLDER_ID = 'vault-root';

interface InsertTokenInput {
  id: string;
  agentId: string;
  name: string;
  rawToken: string;
  scopes: AgentScope[];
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
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
    `)
    .run(
      input.id,
      input.agentId,
      input.name,
      sha256Hex(input.rawToken),
      JSON.stringify(input.scopes),
      new Date().toISOString(),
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

function parseToolJson<T>(result: Awaited<ReturnType<Client['callTool']>>): T {
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error('Expected non-empty content array from tool call');
  }
  const first = content[0] as { type: string; text?: string };
  if (first.type !== 'text' || typeof first.text !== 'string') {
    throw new Error('Expected text content from tool call');
  }
  return JSON.parse(first.text) as T;
}

function parseResourceJson<T>(result: Awaited<ReturnType<Client['readResource']>>): T {
  expect(result.contents.length).toBeGreaterThan(0);
  const first = result.contents[0];
  if (!first || !('text' in first) || typeof first.text !== 'string') {
    throw new Error('Expected text content from resource read');
  }
  return JSON.parse(first.text) as T;
}

interface TestHarness {
  db: DatabaseHandle;
  drive: FakeDriveGateway;
  profile: ProfileService;
  vault: VaultService;
  collab: CollabService;
  services: McpServices;
  app: FastifyInstance;
  cacheDir: string;
}

describe('MCP full resources, tools, scopes, and concurrency', () => {
  const harnesses: TestHarness[] = [];
  const clientsToClose: Client[] = [];

  async function setupHarness(): Promise<TestHarness> {
    const db = openDatabase(':memory:');
    const drive = createFakeDriveGateway();
    drive.seedFolder({ id: ROOT_FOLDER_ID, name: 'ObsidianVault', parentId: null });
    const cacheDir = mkdtempSync(join(tmpdir(), 'my-context-mcp-full-'));

    const profile = createProfileService(db);
    const vault = createVaultService({
      db,
      drive,
      cacheDir,
      rootFolderId: ROOT_FOLDER_ID,
    });
    const collab = createCollabService(db);
    const services: McpServices = { profile, vault, collab };

    const app = Fastify({ logger: false });
    registerMcpRoutes(app, {
      authenticate: createDbTokenAuthenticator(db),
      services,
    });

    const harness: TestHarness = { db, drive, profile, vault, collab, services, app, cacheDir };
    harnesses.push(harness);
    return harness;
  }

  async function connectAgent(
    harness: TestHarness,
    name: string,
    rawToken: string,
  ): Promise<Client> {
    const { client, transport } = createMcpClient(name, rawToken, () => harness.app);
    clientsToClose.push(client);
    await client.connect(transport);
    return client;
  }

  afterEach(async () => {
    while (clientsToClose.length > 0) {
      const client = clientsToClose.pop();
      await client?.close().catch(() => undefined);
    }
    while (harnesses.length > 0) {
      const harness = harnesses.pop();
      if (!harness) {
        continue;
      }
      await harness.app.close().catch(() => undefined);
      harness.db.close();
      rmSync(harness.cacheDir, { recursive: true, force: true });
    }
  });

  it('registers all expected tools and serves all 4 resources with context:read scope', async () => {
    const harness = await setupHarness();

    const projectsFolder = harness.drive.seedFolder({
      id: 'folder-projects',
      name: 'Projects',
      parentId: ROOT_FOLDER_ID,
    });
    const seededNote = harness.drive.seedFile({
      id: 'note-alpha',
      name: 'My Note.md',
      parentId: projectsFolder.id,
      contentMd: '# Alpha\n\n#planning\n\nInitial project note.',
    });
    await harness.vault.triggerSync({ full: true });

    harness.profile.upsertSection({
      slug: 'identity',
      contentMd: 'Backend and AI systems engineer',
      actorId: 'owner',
    });
    harness.profile.pinNote({ driveFileId: seededNote.id, actorId: 'owner' });
    harness.collab.createTask({
      project: 'my-context',
      title: 'Wire MCP tools',
      status: 'in_progress',
      actorId: 'owner',
    });
    harness.collab.createThread({
      project: 'my-context',
      title: 'Resource URI format',
      bodyMd: 'Confirm URI template encoding.',
      actorId: 'owner',
    });

    insertAgentToken(harness.db, {
      id: 'tok-reader',
      agentId: 'reader-agent',
      name: 'Reader Agent',
      rawToken: 'token-reader',
      scopes: ['context:read'],
    });
    insertAgentToken(harness.db, {
      id: 'tok-no-read',
      agentId: 'writer-only',
      name: 'Writer Only',
      rawToken: 'token-no-read',
      scopes: ['collab:write'],
    });

    const reader = await connectAgent(harness, 'reader-client', 'token-reader');

    // Verify all 17 tools are registered (whoami + 16 domain tools)
    const toolsList = await reader.listTools();
    const toolNames = toolsList.tools.map((t) => t.name).sort();
    expect(toolNames).toEqual(
      [
        'whoami',
        'get_profile',
        'search_notes',
        'read_note',
        'list_notes',
        'list_tasks',
        'list_threads',
        'get_thread',
        'list_updates',
        'create_note',
        'update_note',
        'create_task',
        'update_task',
        'append_progress',
        'create_thread',
        'add_comment',
        'resolve_thread',
      ].sort(),
    );

    // Verify resources and templates discovery
    const resourcesList = await reader.listResources();
    expect(resourcesList.resources.map((r) => r.uri).sort()).toEqual([
      'context://collab/summary',
      'context://profile',
      'context://vault/tree',
    ]);

    const templatesList = await reader.listResourceTemplates();
    expect(templatesList.resourceTemplates.map((t) => t.uriTemplate)).toContain(
      'context://vault/note/{+path}',
    );

    // 1. context://profile
    const profileBundle = parseResourceJson<ProfileBundle>(
      await reader.readResource({ uri: 'context://profile' }),
    );
    expect(profileBundle.sections).toHaveLength(5);
    expect(profileBundle.sections.find((s) => s.slug === 'identity')?.contentMd).toBe(
      'Backend and AI systems engineer',
    );
    expect(profileBundle.pinnedNotes).toHaveLength(1);
    expect(profileBundle.pinnedNotes[0]?.path).toBe('Projects/My Note.md');
    expect(profileBundle.pinnedNotes[0]?.contentMd).toBeUndefined();

    // 2. context://vault/tree
    const vaultTreePayload = parseResourceJson<{
      tree: VaultTreeNode[];
      syncStatus: VaultSyncStatus;
    }>(await reader.readResource({ uri: 'context://vault/tree' }));
    expect(vaultTreePayload.tree.length).toBeGreaterThan(0);
    expect(vaultTreePayload.syncStatus.rootFolderId).toBe(ROOT_FOLDER_ID);
    expect(vaultTreePayload.syncStatus.counts.notes).toBe(1);

    // 3. context://vault/note/{+path} (with percent-encoded space)
    const noteResource = parseResourceJson<VaultNoteDetail>(
      await reader.readResource({ uri: 'context://vault/note/Projects/My%20Note.md' }),
    );
    expect(noteResource.driveFileId).toBe(seededNote.id);
    expect(noteResource.path).toBe('Projects/My Note.md');
    expect(noteResource.contentMd).toContain('Initial project note.');
    expect(noteResource.tags).toContain('planning');

    // 4. context://collab/summary
    const collabSummary = parseResourceJson<CollabSummary>(
      await reader.readResource({ uri: 'context://collab/summary' }),
    );
    expect(collabSummary.activeTasks).toHaveLength(1);
    expect(collabSummary.openThreads).toHaveLength(1);
    expect(collabSummary.latestSeq).toBeGreaterThan(0);

    // Verify context:read scope is enforced on resources with structured McpError data
    const writerOnly = await connectAgent(harness, 'writer-only-client', 'token-no-read');
    let resourceScopeErr: unknown;
    try {
      await writerOnly.readResource({ uri: 'context://profile' });
    } catch (err) {
      resourceScopeErr = err;
    }
    expect(resourceScopeErr).toBeInstanceOf(McpError);
    const mcpScopeErr = resourceScopeErr as McpError;
    expect(mcpScopeErr.code).toBe(ErrorCode.InvalidParams);
    expect(mcpScopeErr.data).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        details: { requiredScope: 'context:read' },
      },
    });
  });

  it('enforces scope isolation across context:read, vault:write, and collab:write tokens', async () => {
    const harness = await setupHarness();

    harness.drive.seedFile({
      id: 'note-1',
      name: 'Guide.md',
      parentId: ROOT_FOLDER_ID,
      contentMd: '# Guide\n\nSearchable keyword alpha.',
    });
    await harness.vault.triggerSync({ full: true });

    const task = harness.collab.createTask({
      project: 'my-context',
      title: 'Existing task',
      actorId: 'owner',
    });
    const createdThread = harness.collab.createThread({
      project: 'my-context',
      title: 'Existing thread',
      bodyMd: 'Hello',
      actorId: 'owner',
    });

    insertAgentToken(harness.db, {
      id: 'tok-read-only',
      agentId: 'agent-readonly',
      name: 'Read Only',
      rawToken: 'token-read-only',
      scopes: ['context:read'],
    });
    insertAgentToken(harness.db, {
      id: 'tok-vault-only',
      agentId: 'agent-vault-only',
      name: 'Vault Writer Only',
      rawToken: 'token-vault-only',
      scopes: ['vault:write'],
    });
    insertAgentToken(harness.db, {
      id: 'tok-collab-only',
      agentId: 'agent-collab-only',
      name: 'Collab Writer Only',
      rawToken: 'token-collab-only',
      scopes: ['collab:write'],
    });

    const readOnlyClient = await connectAgent(harness, 'readonly-client', 'token-read-only');

    // Read tools succeed with context:read
    const profileRes = await readOnlyClient.callTool({
      name: 'get_profile',
      arguments: { include_pinned_content: true },
    });
    expect(profileRes.isError).not.toBe(true);
    expect(parseToolJson<ProfileBundle>(profileRes).sections).toHaveLength(5);

    const searchRes = await readOnlyClient.callTool({
      name: 'search_notes',
      arguments: { query: 'alpha' },
    });
    expect(searchRes.isError).not.toBe(true);
    expect(parseToolJson<VaultNoteSearchResult[]>(searchRes)).toHaveLength(1);

    const listNotesRes = await readOnlyClient.callTool({
      name: 'list_notes',
      arguments: {},
    });
    expect(listNotesRes.isError).not.toBe(true);
    expect(parseToolJson<VaultNoteSummary[]>(listNotesRes)).toHaveLength(1);

    const readNoteRes = await readOnlyClient.callTool({
      name: 'read_note',
      arguments: { path: 'Guide.md' },
    });
    expect(readNoteRes.isError).not.toBe(true);
    const guideNote = parseToolJson<VaultNoteDetail>(readNoteRes);
    expect(guideNote.driveFileId).toBe('note-1');

    const listTasksRes = await readOnlyClient.callTool({
      name: 'list_tasks',
      arguments: { project: 'my-context' },
    });
    expect(listTasksRes.isError).not.toBe(true);
    expect(parseToolJson<TaskRecord[]>(listTasksRes)).toHaveLength(1);

    const listThreadsRes = await readOnlyClient.callTool({
      name: 'list_threads',
      arguments: { project: 'my-context' },
    });
    expect(listThreadsRes.isError).not.toBe(true);
    expect(parseToolJson<DiscussionThreadRecord[]>(listThreadsRes)).toHaveLength(1);

    // Write tools fail with isError: true + FORBIDDEN
    const createNoteRes = await readOnlyClient.callTool({
      name: 'create_note',
      arguments: { path: 'Forbidden.md', content_md: 'Should fail' },
    });
    expect(createNoteRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(createNoteRes)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        details: { requiredScope: 'vault:write' },
      },
    });

    const updateNoteRes = await readOnlyClient.callTool({
      name: 'update_note',
      arguments: {
        path: 'Guide.md',
        content_md: 'Updated',
        expected_revision: guideNote.revision,
      },
    });
    expect(updateNoteRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(updateNoteRes).error.code).toBe('FORBIDDEN');

    const createTaskRes = await readOnlyClient.callTool({
      name: 'create_task',
      arguments: { project: 'my-context', title: 'Forbidden task' },
    });
    expect(createTaskRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(createTaskRes)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        details: { requiredScope: 'collab:write' },
      },
    });

    const updateTaskRes = await readOnlyClient.callTool({
      name: 'update_task',
      arguments: { task_id: task.id, expected_revision: task.revision, status: 'done' },
    });
    expect(updateTaskRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(updateTaskRes).error.code).toBe('FORBIDDEN');

    const appendProgressRes = await readOnlyClient.callTool({
      name: 'append_progress',
      arguments: { project: 'my-context', summary: 'Forbidden progress' },
    });
    expect(appendProgressRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(appendProgressRes).error.code).toBe('FORBIDDEN');

    const createThreadRes = await readOnlyClient.callTool({
      name: 'create_thread',
      arguments: { project: 'my-context', title: 'Forbidden', body_md: 'Nope' },
    });
    expect(createThreadRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(createThreadRes).error.code).toBe('FORBIDDEN');

    const addCommentRes = await readOnlyClient.callTool({
      name: 'add_comment',
      arguments: { thread_id: createdThread.thread.id, body_md: 'Nope' },
    });
    expect(addCommentRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(addCommentRes).error.code).toBe('FORBIDDEN');

    const resolveThreadRes = await readOnlyClient.callTool({
      name: 'resolve_thread',
      arguments: {
        thread_id: createdThread.thread.id,
        expected_revision: createdThread.thread.revision,
        decision_summary: 'Nope',
      },
    });
    expect(resolveThreadRes.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(resolveThreadRes).error.code).toBe('FORBIDDEN');

    // vault:write-only token cannot call read tools or collab:write tools
    const vaultOnlyClient = await connectAgent(harness, 'vault-only-client', 'token-vault-only');
    const vaultOnlyRead = await vaultOnlyClient.callTool({
      name: 'get_profile',
      arguments: {},
    });
    expect(vaultOnlyRead.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(vaultOnlyRead)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        details: { requiredScope: 'context:read' },
      },
    });

    const vaultOnlyCollabWrite = await vaultOnlyClient.callTool({
      name: 'create_task',
      arguments: { project: 'my-context', title: 'Cross-scope forbidden task' },
    });
    expect(vaultOnlyCollabWrite.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(vaultOnlyCollabWrite)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        details: { requiredScope: 'collab:write' },
      },
    });

    // collab:write-only token cannot call vault:write tools
    const collabOnlyClient = await connectAgent(harness, 'collab-only-client', 'token-collab-only');
    const collabOnlyVaultWrite = await collabOnlyClient.callTool({
      name: 'create_note',
      arguments: { path: 'CrossScope.md', content_md: 'Forbidden' },
    });
    expect(collabOnlyVaultWrite.isError).toBe(true);
    expect(parseToolJson<ErrorResponseBody>(collabOnlyVaultWrite)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        details: { requiredScope: 'vault:write' },
      },
    });
  });

  it('handles concurrent update_note and update_task with CONFLICT latestSnapshot and allows retry', async () => {
    const harness = await setupHarness();

    const seededNote = harness.drive.seedFile({
      id: 'note-shared',
      name: 'Shared.md',
      parentId: ROOT_FOLDER_ID,
      contentMd: '# Shared\n\nv1 content',
    });
    await harness.vault.triggerSync({ full: true });
    const initialNote = harness.vault.readNote({ driveFileId: seededNote.id });

    const initialTask = harness.collab.createTask({
      project: 'my-context',
      title: 'Shared task',
      status: 'todo',
      progressPct: 0,
      actorId: 'owner',
    });

    insertAgentToken(harness.db, {
      id: 'tok-agent-a',
      agentId: 'agent-a',
      name: 'Agent A',
      rawToken: 'token-a',
      scopes: ['context:read', 'vault:write', 'collab:write'],
    });
    insertAgentToken(harness.db, {
      id: 'tok-agent-b',
      agentId: 'agent-b',
      name: 'Agent B',
      rawToken: 'token-b',
      scopes: ['context:read', 'vault:write', 'collab:write'],
    });

    const clientA = await connectAgent(harness, 'agent-a-client', 'token-a');
    const clientB = await connectAgent(harness, 'agent-b-client', 'token-b');

    // Concurrent update_note with same expected_revision
    const [noteResA, noteResB] = await Promise.all([
      clientA.callTool({
        name: 'update_note',
        arguments: {
          drive_file_id: seededNote.id,
          content_md: '# Shared\n\nUpdated by Agent A',
          expected_revision: initialNote.revision,
        },
      }),
      clientB.callTool({
        name: 'update_note',
        arguments: {
          drive_file_id: seededNote.id,
          content_md: '# Shared\n\nUpdated by Agent B',
          expected_revision: initialNote.revision,
        },
      }),
    ]);

    const noteOutcomes = [
      { agent: 'agent-a', client: clientA, result: noteResA },
      { agent: 'agent-b', client: clientB, result: noteResB },
    ];
    const noteWinner = noteOutcomes.find((o) => o.result.isError !== true);
    const noteLoser = noteOutcomes.find((o) => o.result.isError === true);
    expect(noteWinner).toBeDefined();
    expect(noteLoser).toBeDefined();

    if (!noteWinner || !noteLoser) {
      throw new Error('Expected one winner and one loser for concurrent update_note');
    }

    const winnerNote = parseToolJson<VaultNoteDetail>(noteWinner.result);
    const loserNoteErr = parseToolJson<ErrorResponseBody>(noteLoser.result);
    expect(loserNoteErr.error.code).toBe('CONFLICT');
    const latestNoteSnapshot = loserNoteErr.error.details?.latestSnapshot as
      | { revision?: string; contentMd?: string }
      | undefined;
    expect(latestNoteSnapshot?.revision).toBe(winnerNote.revision);
    expect(latestNoteSnapshot?.contentMd).toBe(winnerNote.contentMd);

    // Loser retries with latestSnapshot.revision and succeeds
    const noteRetryRes = await noteLoser.client.callTool({
      name: 'update_note',
      arguments: {
        drive_file_id: seededNote.id,
        content_md: `${latestNoteSnapshot?.contentMd}\nMerged by ${noteLoser.agent}`,
        expected_revision: latestNoteSnapshot?.revision ?? '',
      },
    });
    expect(noteRetryRes.isError).not.toBe(true);
    const mergedNote = parseToolJson<VaultNoteDetail>(noteRetryRes);
    expect(mergedNote.revision).not.toBe(winnerNote.revision);
    expect(mergedNote.contentMd).toContain(`Merged by ${noteLoser.agent}`);

    // Concurrent update_task with same expected_revision
    const [taskResA, taskResB] = await Promise.all([
      clientA.callTool({
        name: 'update_task',
        arguments: {
          task_id: initialTask.id,
          expected_revision: initialTask.revision,
          status: 'in_progress',
          progress_pct: 40,
        },
      }),
      clientB.callTool({
        name: 'update_task',
        arguments: {
          task_id: initialTask.id,
          expected_revision: initialTask.revision,
          status: 'blocked',
          progress_pct: 20,
        },
      }),
    ]);

    const taskOutcomes = [
      { agent: 'agent-a', client: clientA, result: taskResA },
      { agent: 'agent-b', client: clientB, result: taskResB },
    ];
    const taskWinner = taskOutcomes.find((o) => o.result.isError !== true);
    const taskLoser = taskOutcomes.find((o) => o.result.isError === true);
    expect(taskWinner).toBeDefined();
    expect(taskLoser).toBeDefined();

    if (!taskWinner || !taskLoser) {
      throw new Error('Expected one winner and one loser for concurrent update_task');
    }

    const winnerTask = parseToolJson<TaskRecord>(taskWinner.result);
    expect(winnerTask.revision).toBe(2);

    const loserTaskErr = parseToolJson<ErrorResponseBody>(taskLoser.result);
    expect(loserTaskErr.error.code).toBe('CONFLICT');
    const latestTaskSnapshot = loserTaskErr.error.details?.latestSnapshot as
      | { revision?: number; status?: string; updatedBy?: string }
      | undefined;
    expect(latestTaskSnapshot?.revision).toBe(2);
    expect(latestTaskSnapshot?.updatedBy).toBe(taskWinner.agent);

    // Loser retries with latestSnapshot.revision and succeeds
    const taskRetryRes = await taskLoser.client.callTool({
      name: 'update_task',
      arguments: {
        task_id: initialTask.id,
        expected_revision: latestTaskSnapshot?.revision ?? 0,
        status: 'done',
        progress_pct: 100,
      },
    });
    expect(taskRetryRes.isError).not.toBe(true);
    const retriedTask = parseToolJson<TaskRecord>(taskRetryRes);
    expect(retriedTask.revision).toBe(3);
    expect(retriedTask.status).toBe('done');
    expect(retriedTask.updatedBy).toBe(taskLoser.agent);
  });

  it('preserves AMBIGUOUS_PATH candidates and validates malformed resource URIs', async () => {
    const harness = await setupHarness();

    harness.drive.seedFile({
      id: 'dup-1',
      name: 'Duplicate.md',
      parentId: ROOT_FOLDER_ID,
      contentMd: '# First copy',
    });
    harness.drive.seedFile({
      id: 'dup-2',
      name: 'Duplicate.md',
      parentId: ROOT_FOLDER_ID,
      contentMd: '# Second copy',
    });
    await harness.vault.triggerSync({ full: true });

    insertAgentToken(harness.db, {
      id: 'tok-reader',
      agentId: 'reader-agent',
      name: 'Reader',
      rawToken: 'token-reader',
      scopes: ['context:read'],
    });
    const client = await connectAgent(harness, 'reader-client', 'token-reader');

    const res = await client.callTool({
      name: 'read_note',
      arguments: { path: 'Duplicate.md' },
    });
    expect(res.isError).toBe(true);
    const errBody = parseToolJson<ErrorResponseBody>(res);
    expect(errBody.error.code).toBe('AMBIGUOUS_PATH');
    const candidates = errBody.error.details?.candidates as
      | Array<{ driveFileId: string; path: string }>
      | undefined;
    expect(candidates).toHaveLength(2);
    expect(candidates?.map((c) => c.driveFileId).sort()).toEqual(['dup-1', 'dup-2']);

    // Resource URI AMBIGUOUS_PATH preserves structured candidates in McpError.data
    let ambiguousResourceErr: unknown;
    try {
      await client.readResource({ uri: 'context://vault/note/Duplicate.md' });
    } catch (err) {
      ambiguousResourceErr = err;
    }
    expect(ambiguousResourceErr).toBeInstanceOf(McpError);
    const mcpAmbiguousErr = ambiguousResourceErr as McpError;
    expect(mcpAmbiguousErr.code).toBe(ErrorCode.InvalidParams);
    const ambiguousData = mcpAmbiguousErr.data as ErrorResponseBody | undefined;
    expect(ambiguousData?.error.code).toBe('AMBIGUOUS_PATH');
    const resourceCandidates = ambiguousData?.error.details?.candidates as
      | Array<{ driveFileId: string; path: string }>
      | undefined;
    expect(resourceCandidates).toHaveLength(2);
    expect(resourceCandidates?.map((c) => c.driveFileId).sort()).toEqual(['dup-1', 'dup-2']);

    // Malformed percent-encoding (%ZZ) returns structured VALIDATION_ERROR via McpError
    let badEncodingErr: unknown;
    try {
      await client.readResource({ uri: 'context://vault/note/%ZZ.md' });
    } catch (err) {
      badEncodingErr = err;
    }
    expect(badEncodingErr).toBeInstanceOf(McpError);
    const mcpEncodingErr = badEncodingErr as McpError;
    expect(mcpEncodingErr.code).toBe(ErrorCode.InvalidParams);
    expect(mcpEncodingErr.data).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
      },
    });

    // Decoded whitespace-only path (%20%20) also returns VALIDATION_ERROR
    let blankPathErr: unknown;
    try {
      await client.readResource({ uri: 'context://vault/note/%20%20' });
    } catch (err) {
      blankPathErr = err;
    }
    expect(blankPathErr).toBeInstanceOf(McpError);
    expect((blankPathErr as McpError).data).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
      },
    });
  });

  it('tracks thread lifecycle, list_updates cursor continuity, and server-bound actorId', async () => {
    const harness = await setupHarness();

    insertAgentToken(harness.db, {
      id: 'tok-a',
      agentId: 'claude-code',
      name: 'Claude Code',
      rawToken: 'token-claude',
      scopes: ['context:read', 'vault:write', 'collab:write'],
    });
    insertAgentToken(harness.db, {
      id: 'tok-b',
      agentId: 'codex-cli',
      name: 'Codex CLI',
      rawToken: 'token-codex',
      scopes: ['context:read', 'vault:write', 'collab:write'],
    });

    const claude = await connectAgent(harness, 'claude-client', 'token-claude');
    const codex = await connectAgent(harness, 'codex-client', 'token-codex');

    const initialUpdates = parseToolJson<ListUpdatesResult>(
      await claude.callTool({ name: 'list_updates', arguments: { since_seq: 0 } }),
    );
    expect(initialUpdates.events).toHaveLength(0);
    expect(initialUpdates.nextSeq).toBe(0);

    // Create note with spoofed actor fields ignored
    const createNoteRes = await claude.callTool({
      name: 'create_note',
      arguments: {
        path: 'Specs/MCP.md',
        content_md: '# MCP Spec\n\nAll tools ready.',
        actorId: 'spoofed-actor',
        agent_id: 'spoofed-agent',
      },
    });
    expect(createNoteRes.isError).not.toBe(true);
    const createdNote = parseToolJson<VaultNoteDetail>(createNoteRes);
    expect(createdNote.path).toBe('Specs/MCP.md');

    // Create task with spoofed actor fields ignored
    const createTaskRes = await claude.callTool({
      name: 'create_task',
      arguments: {
        project: 'my-context',
        title: 'Ship Wave 3',
        assignee_agent_id: 'codex-cli',
        actorId: 'spoofed-actor',
      },
    });
    expect(createTaskRes.isError).not.toBe(true);
    const createdTask = parseToolJson<TaskRecord>(createTaskRes);
    expect(createdTask.createdBy).toBe('claude-code');
    expect(createdTask.updatedBy).toBe('claude-code');

    // create_thread -> add_comment -> get_thread -> resolve_thread
    const threadCreateRes = await claude.callTool({
      name: 'create_thread',
      arguments: {
        project: 'my-context',
        task_id: createdTask.id,
        title: 'Scope enforcement design',
        body_md: 'Should every tool wrap handlers in runTool?',
        actorId: 'spoofed-actor',
      },
    });
    expect(threadCreateRes.isError).not.toBe(true);
    const threadBundle = parseToolJson<DiscussionThreadWithComments>(threadCreateRes);
    expect(threadBundle.thread.createdBy).toBe('claude-code');
    expect(threadBundle.comments).toHaveLength(1);
    expect(threadBundle.comments[0]?.agentId).toBe('claude-code');

    const commentRes = await codex.callTool({
      name: 'add_comment',
      arguments: {
        thread_id: threadBundle.thread.id,
        body_md: 'Yes, runTool preserves AppError details cleanly.',
        agent_id: 'spoofed-commenter',
      },
    });
    expect(commentRes.isError).not.toBe(true);
    const addedComment = parseToolJson<DiscussionCommentRecord>(commentRes);
    expect(addedComment.agentId).toBe('codex-cli');

    const getThreadRes = await claude.callTool({
      name: 'get_thread',
      arguments: { thread_id: threadBundle.thread.id },
    });
    expect(getThreadRes.isError).not.toBe(true);
    const fetchedThread = parseToolJson<DiscussionThreadWithComments>(getThreadRes);
    expect(fetchedThread.comments).toHaveLength(2);
    expect(fetchedThread.comments.map((c) => c.agentId)).toEqual(['claude-code', 'codex-cli']);

    const resolveRes = await codex.callTool({
      name: 'resolve_thread',
      arguments: {
        thread_id: threadBundle.thread.id,
        expected_revision: threadBundle.thread.revision,
        decision_summary: 'Adopted runTool wrapper for all MCP tools.',
        status: 'resolved',
      },
    });
    expect(resolveRes.isError).not.toBe(true);
    const resolvedThread = parseToolJson<DiscussionThreadRecord>(resolveRes);
    expect(resolvedThread.status).toBe('resolved');
    expect(resolvedThread.updatedBy).toBe('codex-cli');
    expect(resolvedThread.revision).toBe(2);

    // Stale expected_revision on resolve_thread returns CONFLICT with latestSnapshot
    const staleResolveRes = await claude.callTool({
      name: 'resolve_thread',
      arguments: {
        thread_id: threadBundle.thread.id,
        expected_revision: threadBundle.thread.revision,
        decision_summary: 'Stale attempt should conflict.',
        status: 'archived',
      },
    });
    expect(staleResolveRes.isError).toBe(true);
    const staleResolveErr = parseToolJson<ErrorResponseBody>(staleResolveRes);
    expect(staleResolveErr.error.code).toBe('CONFLICT');
    const latestThreadSnapshot = staleResolveErr.error.details?.latestSnapshot as
      | { revision?: number; status?: string; updatedBy?: string }
      | undefined;
    expect(latestThreadSnapshot?.revision).toBe(2);
    expect(latestThreadSnapshot?.status).toBe('resolved');
    expect(latestThreadSnapshot?.updatedBy).toBe('codex-cli');

    // Check cursor continuity with list_updates
    const firstBatch = parseToolJson<ListUpdatesResult>(
      await claude.callTool({
        name: 'list_updates',
        arguments: { since_seq: initialUpdates.nextSeq },
      }),
    );
    expect(firstBatch.events.length).toBeGreaterThanOrEqual(5);
    expect(firstBatch.events.map((e) => e.entityType)).toEqual([
      'vault_file',
      'task',
      'discussion_thread',
      'discussion_comment',
      'discussion_thread',
    ]);
    expect(firstBatch.events.map((e) => e.actorId)).toEqual([
      'claude-code',
      'claude-code',
      'claude-code',
      'codex-cli',
      'codex-cli',
    ]);
    // Ensure strictly increasing seq and nextSeq === last event seq
    for (let i = 1; i < firstBatch.events.length; i += 1) {
      const prev = firstBatch.events[i - 1];
      const curr = firstBatch.events[i];
      if (prev && curr) {
        expect(curr.seq).toBeGreaterThan(prev.seq);
      }
    }
    const lastSeq = firstBatch.events[firstBatch.events.length - 1]?.seq ?? 0;
    expect(firstBatch.nextSeq).toBe(lastSeq);

    // Polling again with nextSeq returns empty events and same nextSeq
    const emptyBatch = parseToolJson<ListUpdatesResult>(
      await codex.callTool({
        name: 'list_updates',
        arguments: { since_seq: firstBatch.nextSeq },
      }),
    );
    expect(emptyBatch.events).toHaveLength(0);
    expect(emptyBatch.nextSeq).toBe(firstBatch.nextSeq);

    // Appending progress produces exactly 1 new event after nextSeq
    const progressRes = await codex.callTool({
      name: 'append_progress',
      arguments: {
        project: 'my-context',
        task_id: createdTask.id,
        summary: 'Completed MCP integration test verification',
        details_md: 'All tools and resources verified.',
      },
    });
    expect(progressRes.isError).not.toBe(true);
    const progressLog = parseToolJson<ProgressLogRecord>(progressRes);
    expect(progressLog.agentId).toBe('codex-cli');

    const incrementalBatch = parseToolJson<ListUpdatesResult>(
      await claude.callTool({
        name: 'list_updates',
        arguments: { since_seq: firstBatch.nextSeq },
      }),
    );
    expect(incrementalBatch.events).toHaveLength(1);
    expect(incrementalBatch.events[0]?.entityType).toBe('progress_log');
    expect(incrementalBatch.events[0]?.actorId).toBe('codex-cli');
    expect(incrementalBatch.nextSeq).toBe(incrementalBatch.events[0]?.seq);
  });
});
