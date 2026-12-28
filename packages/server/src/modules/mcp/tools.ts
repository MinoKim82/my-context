import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ACTIVITY_ENTITY_TYPES, TASK_STATUSES, THREAD_STATUSES } from '@my-context/shared';
import { z } from 'zod';
import { requireScope, runTool } from './errors.js';
import type { McpAuthContext, McpServices } from './types.js';

export function registerMcpTools(
  server: McpServer,
  authContext: McpAuthContext,
  services: McpServices,
): void {
  // Read tools (context:read)
  server.registerTool(
    'get_profile',
    {
      description: 'Read user profile sections and pinned notes.',
      inputSchema: {
        include_pinned_content: z.boolean().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.profile.getProfileBundle({
          includePinnedContent: args.include_pinned_content,
        });
      }),
  );

  server.registerTool(
    'search_notes',
    {
      description: 'Full-text search across Obsidian vault markdown notes.',
      inputSchema: {
        query: z.string(),
        folder: z.string().optional(),
        tag: z.string().optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.vault.searchNotes({
          query: args.query,
          folder: args.folder,
          tag: args.tag,
          limit: args.limit,
        });
      }),
  );

  server.registerTool(
    'read_note',
    {
      description: 'Read a single vault note by path or drive_file_id.',
      inputSchema: {
        path: z.string().optional(),
        drive_file_id: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.vault.readNote({
          path: args.path,
          driveFileId: args.drive_file_id,
        });
      }),
  );

  server.registerTool(
    'list_notes',
    {
      description:
        'List active vault markdown notes with optional folder and updated_since filters.',
      inputSchema: {
        folder: z.string().optional(),
        updated_since: z.string().optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.vault.listNotes({
          folder: args.folder,
          updatedSince: args.updated_since,
          limit: args.limit,
        });
      }),
  );

  server.registerTool(
    'list_tasks',
    {
      description: 'List shared collaboration tasks with optional filters.',
      inputSchema: {
        project: z.string().optional(),
        status: z.enum(TASK_STATUSES).optional(),
        assignee_agent_id: z.string().optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.collab.listTasks({
          project: args.project,
          status: args.status,
          assigneeAgentId: args.assignee_agent_id,
          limit: args.limit,
        });
      }),
  );

  server.registerTool(
    'list_threads',
    {
      description: 'List collaboration discussion threads with optional filters.',
      inputSchema: {
        project: z.string().optional(),
        task_id: z.string().optional(),
        status: z.enum(THREAD_STATUSES).optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.collab.listThreads({
          project: args.project,
          taskId: args.task_id,
          status: args.status,
          limit: args.limit,
        });
      }),
  );

  server.registerTool(
    'get_thread',
    {
      description: 'Get a collaboration discussion thread along with all comments.',
      inputSchema: {
        thread_id: z.string(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.collab.getThreadWithComments(args.thread_id);
      }),
  );

  server.registerTool(
    'list_updates',
    {
      description: 'Fetch incremental collaboration and vault activity events using a cursor.',
      inputSchema: {
        since_seq: z.number().int().min(0).optional(),
        since_iso: z.string().optional(),
        entity_types: z.array(z.enum(ACTIVITY_ENTITY_TYPES)).optional(),
        project: z.string().optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'context:read');
        return services.collab.listUpdates({
          sinceSeq: args.since_seq,
          sinceIso: args.since_iso,
          entityTypes: args.entity_types,
          project: args.project,
          limit: args.limit,
        });
      }),
  );

  // Vault write tools (vault:write)
  server.registerTool(
    'create_note',
    {
      description: 'Create a new markdown note in the Obsidian vault.',
      inputSchema: {
        path: z.string(),
        content_md: z.string(),
      },
    },
    async (args) =>
      runTool(async () => {
        requireScope(authContext, 'vault:write');
        return services.vault.createNote({
          path: args.path,
          contentMd: args.content_md,
          actorId: authContext.agentId,
        });
      }),
  );

  server.registerTool(
    'update_note',
    {
      description: 'Update an existing vault note with optimistic concurrency check.',
      inputSchema: {
        path: z.string().optional(),
        drive_file_id: z.string().optional(),
        content_md: z.string(),
        expected_revision: z.string(),
      },
    },
    async (args) =>
      runTool(async () => {
        requireScope(authContext, 'vault:write');
        return services.vault.updateNote({
          path: args.path,
          driveFileId: args.drive_file_id,
          contentMd: args.content_md,
          expectedRevision: args.expected_revision,
          actorId: authContext.agentId,
        });
      }),
  );

  // Collaboration write tools (collab:write)
  server.registerTool(
    'create_task',
    {
      description: 'Create a shared collaboration task.',
      inputSchema: {
        project: z.string(),
        title: z.string(),
        description_md: z.string().optional(),
        status: z.enum(TASK_STATUSES).optional(),
        assignee_agent_id: z.string().nullable().optional(),
        progress_pct: z.number().int().min(0).max(100).optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'collab:write');
        return services.collab.createTask({
          project: args.project,
          title: args.title,
          descriptionMd: args.description_md,
          status: args.status,
          assigneeAgentId: args.assignee_agent_id,
          progressPct: args.progress_pct,
          actorId: authContext.agentId,
        });
      }),
  );

  server.registerTool(
    'update_task',
    {
      description: 'Update a shared collaboration task with optimistic concurrency check.',
      inputSchema: {
        task_id: z.string(),
        expected_revision: z.number().int().positive(),
        title: z.string().optional(),
        description_md: z.string().optional(),
        status: z.enum(TASK_STATUSES).optional(),
        assignee_agent_id: z.string().nullable().optional(),
        progress_pct: z.number().int().min(0).max(100).optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'collab:write');
        return services.collab.updateTask({
          taskId: args.task_id,
          expectedRevision: args.expected_revision,
          title: args.title,
          descriptionMd: args.description_md,
          status: args.status,
          assigneeAgentId: args.assignee_agent_id,
          progressPct: args.progress_pct,
          actorId: authContext.agentId,
        });
      }),
  );

  server.registerTool(
    'append_progress',
    {
      description: 'Append an immutable progress log entry for a project or task.',
      inputSchema: {
        project: z.string(),
        task_id: z.string().nullable().optional(),
        summary: z.string(),
        details_md: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'collab:write');
        return services.collab.appendProgress({
          project: args.project,
          taskId: args.task_id,
          summary: args.summary,
          detailsMd: args.details_md,
          actorId: authContext.agentId,
        });
      }),
  );

  server.registerTool(
    'create_thread',
    {
      description: 'Create a collaboration discussion thread with an initial comment.',
      inputSchema: {
        project: z.string(),
        task_id: z.string().nullable().optional(),
        title: z.string(),
        body_md: z.string(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'collab:write');
        return services.collab.createThread({
          project: args.project,
          taskId: args.task_id,
          title: args.title,
          bodyMd: args.body_md,
          actorId: authContext.agentId,
        });
      }),
  );

  server.registerTool(
    'add_comment',
    {
      description: 'Add a comment to an existing discussion thread.',
      inputSchema: {
        thread_id: z.string(),
        body_md: z.string(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'collab:write');
        return services.collab.addComment({
          threadId: args.thread_id,
          bodyMd: args.body_md,
          actorId: authContext.agentId,
        });
      }),
  );

  server.registerTool(
    'resolve_thread',
    {
      description: 'Resolve or archive a discussion thread with optimistic concurrency check.',
      inputSchema: {
        thread_id: z.string(),
        expected_revision: z.number().int().positive(),
        decision_summary: z.string(),
        status: z.enum(['resolved', 'archived']).optional(),
      },
    },
    async (args) =>
      runTool(() => {
        requireScope(authContext, 'collab:write');
        return services.collab.resolveThread({
          threadId: args.thread_id,
          expectedRevision: args.expected_revision,
          decisionSummary: args.decision_summary,
          status: args.status,
          actorId: authContext.agentId,
        });
      }),
  );
}
