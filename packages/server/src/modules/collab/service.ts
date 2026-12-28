import { randomUUID } from 'node:crypto';
import {
  ACTIVITY_ENTITY_TYPES,
  type ActivityEntityType,
  AppError,
  TASK_STATUSES,
  THREAD_STATUSES,
  type TaskStatus,
  type ThreadStatus,
} from '@my-context/shared';
import { z } from 'zod';
import type { ActivityEventRecord, DatabaseHandle } from '../storage/db.js';

export interface TaskRecord {
  id: string;
  project: string;
  title: string;
  descriptionMd: string;
  status: TaskStatus;
  assigneeAgentId: string | null;
  progressPct: number;
  revision: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProgressLogRecord {
  id: string;
  taskId: string | null;
  project: string;
  agentId: string;
  summary: string;
  detailsMd: string;
  createdAt: string;
}

export interface DiscussionThreadRecord {
  id: string;
  project: string;
  taskId: string | null;
  title: string;
  status: ThreadStatus;
  decisionSummary: string | null;
  revision: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DiscussionCommentRecord {
  id: string;
  threadId: string;
  agentId: string;
  bodyMd: string;
  createdAt: string;
}

export interface DiscussionThreadWithComments {
  thread: DiscussionThreadRecord;
  comments: DiscussionCommentRecord[];
}

export interface ListTasksInput {
  project?: string;
  status?: TaskStatus;
  assigneeAgentId?: string;
  limit?: number;
}

export interface CreateTaskInput {
  project: string;
  title: string;
  descriptionMd?: string;
  status?: TaskStatus;
  assigneeAgentId?: string | null;
  progressPct?: number;
  actorId: string;
}

export interface UpdateTaskInput {
  taskId: string;
  expectedRevision: number;
  title?: string;
  descriptionMd?: string;
  status?: TaskStatus;
  assigneeAgentId?: string | null;
  progressPct?: number;
  actorId: string;
}

export interface AppendProgressInput {
  project: string;
  taskId?: string | null;
  summary: string;
  detailsMd?: string;
  actorId: string;
}

export interface ListProgressInput {
  project?: string;
  taskId?: string;
  limit?: number;
}

export interface ListThreadsInput {
  project?: string;
  taskId?: string;
  status?: ThreadStatus;
  limit?: number;
}

export interface CreateThreadInput {
  project: string;
  taskId?: string | null;
  title: string;
  bodyMd: string;
  actorId: string;
}

export interface AddCommentInput {
  threadId: string;
  bodyMd: string;
  actorId: string;
}

export interface ResolveThreadInput {
  threadId: string;
  expectedRevision: number;
  decisionSummary: string;
  status?: 'resolved' | 'archived';
  actorId: string;
}

export interface ListUpdatesInput {
  sinceSeq?: number;
  sinceIso?: string;
  entityTypes?: ActivityEntityType[];
  project?: string;
  limit?: number;
}

export interface ListUpdatesResult {
  events: ActivityEventRecord[];
  nextSeq: number;
}

export interface GetCollabSummaryInput {
  project?: string;
  limit?: number;
}

export interface CollabSummary {
  activeTasks: TaskRecord[];
  openThreads: DiscussionThreadRecord[];
  latestSeq: number;
  generatedAt: string;
}

export interface CollabService {
  listTasks(input?: ListTasksInput): TaskRecord[];
  getTask(taskId: string): TaskRecord;
  createTask(input: CreateTaskInput): TaskRecord;
  updateTask(input: UpdateTaskInput): TaskRecord;
  appendProgress(input: AppendProgressInput): ProgressLogRecord;
  listProgress(input?: ListProgressInput): ProgressLogRecord[];
  listThreads(input?: ListThreadsInput): DiscussionThreadRecord[];
  getThreadWithComments(threadId: string): DiscussionThreadWithComments;
  createThread(input: CreateThreadInput): DiscussionThreadWithComments;
  addComment(input: AddCommentInput): DiscussionCommentRecord;
  resolveThread(input: ResolveThreadInput): DiscussionThreadRecord;
  listUpdates(input?: ListUpdatesInput): ListUpdatesResult;
  getCollabSummary(input?: GetCollabSummaryInput): CollabSummary;
}

interface TaskRow {
  id: string;
  project: string;
  title: string;
  description_md: string;
  status: TaskStatus;
  assignee_agent_id: string | null;
  progress_pct: number;
  revision: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

interface ProgressLogRow {
  id: string;
  task_id: string | null;
  project: string;
  agent_id: string;
  summary: string;
  details_md: string;
  created_at: string;
}

interface DiscussionThreadRow {
  id: string;
  project: string;
  task_id: string | null;
  title: string;
  status: ThreadStatus;
  decision_summary: string | null;
  revision: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

interface DiscussionCommentRow {
  id: string;
  thread_id: string;
  agent_id: string;
  body_md: string;
  created_at: string;
}

interface ActivityEventRow {
  seq: number;
  entity_type: ActivityEntityType;
  entity_id: string;
  project: string | null;
  action: string;
  actor_id: string;
  summary: string;
  created_at: string;
}

const VALID_TASK_STATUS_SET = new Set<string>(TASK_STATUSES);
const VALID_THREAD_STATUS_SET = new Set<string>(THREAD_STATUSES);
const VALID_ENTITY_TYPE_SET = new Set<string>(ACTIVITY_ENTITY_TYPES);
const ISO_DATETIME_SCHEMA = z.string().datetime({ offset: true });

function mapTaskRow(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    descriptionMd: row.description_md,
    status: row.status,
    assigneeAgentId: row.assignee_agent_id,
    progressPct: row.progress_pct,
    revision: row.revision,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProgressLogRow(row: ProgressLogRow): ProgressLogRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    project: row.project,
    agentId: row.agent_id,
    summary: row.summary,
    detailsMd: row.details_md,
    createdAt: row.created_at,
  };
}

function mapThreadRow(row: DiscussionThreadRow): DiscussionThreadRecord {
  return {
    id: row.id,
    project: row.project,
    taskId: row.task_id,
    title: row.title,
    status: row.status,
    decisionSummary: row.decision_summary,
    revision: row.revision,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCommentRow(row: DiscussionCommentRow): DiscussionCommentRecord {
  return {
    id: row.id,
    threadId: row.thread_id,
    agentId: row.agent_id,
    bodyMd: row.body_md,
    createdAt: row.created_at,
  };
}

function mapActivityEventRow(row: ActivityEventRow): ActivityEventRecord {
  return {
    seq: row.seq,
    entityType: row.entity_type,
    entityId: row.entity_id,
    project: row.project,
    action: row.action,
    actorId: row.actor_id,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

function requireNonEmpty(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new AppError('VALIDATION_ERROR', `${field} must not be empty`);
  }
  return trimmed;
}

function requireNonEmptyPreserving(value: string, field: string): string {
  if (value.trim().length === 0) {
    throw new AppError('VALIDATION_ERROR', `${field} must not be empty`);
  }
  return value;
}

function normalizeSinceIso(value: string): string {
  const trimmed = requireNonEmpty(value, 'sinceIso');
  const parsed = ISO_DATETIME_SCHEMA.safeParse(trimmed);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', `Invalid ISO-8601 timestamp: ${trimmed}`);
  }
  const parsedMs = Date.parse(parsed.data);
  if (Number.isNaN(parsedMs)) {
    throw new AppError('VALIDATION_ERROR', `Invalid ISO-8601 timestamp: ${trimmed}`);
  }
  return new Date(parsedMs).toISOString();
}

function validateTaskStatus(status: string): TaskStatus {
  if (!VALID_TASK_STATUS_SET.has(status)) {
    throw new AppError('VALIDATION_ERROR', `Invalid task status: ${status}`);
  }
  return status as TaskStatus;
}

function validateThreadStatus(status: string): ThreadStatus {
  if (!VALID_THREAD_STATUS_SET.has(status)) {
    throw new AppError('VALIDATION_ERROR', `Invalid thread status: ${status}`);
  }
  return status as ThreadStatus;
}

function validateProgressPct(progressPct: number): number {
  if (!Number.isInteger(progressPct) || progressPct < 0 || progressPct > 100) {
    throw new AppError('VALIDATION_ERROR', 'progressPct must be an integer between 0 and 100');
  }
  return progressPct;
}

function validateExpectedRevision(expectedRevision: number): number {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    throw new AppError('VALIDATION_ERROR', 'expectedRevision must be a positive integer');
  }
  return expectedRevision;
}

function normalizeLimit(limit: number | undefined, defaultLimit: number, maxLimit: number): number {
  if (limit === undefined) {
    return defaultLimit;
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
    throw new AppError('VALIDATION_ERROR', `limit must be an integer between 1 and ${maxLimit}`);
  }
  return limit;
}

export function createCollabService(db: DatabaseHandle): CollabService {
  const selectTaskByIdStmt = db.raw.prepare(`
    SELECT
      id, project, title, description_md, status, assignee_agent_id,
      progress_pct, revision, created_by, updated_by, created_at, updated_at
    FROM tasks
    WHERE id = ?
  `);

  const insertTaskStmt = db.raw.prepare(`
    INSERT INTO tasks (
      id, project, title, description_md, status, assignee_agent_id,
      progress_pct, revision, created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);

  const insertProgressStmt = db.raw.prepare(`
    INSERT INTO progress_logs (
      id, task_id, project, agent_id, summary, details_md, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const selectThreadByIdStmt = db.raw.prepare(`
    SELECT
      id, project, task_id, title, status, decision_summary,
      revision, created_by, updated_by, created_at, updated_at
    FROM discussion_threads
    WHERE id = ?
  `);

  const insertThreadStmt = db.raw.prepare(`
    INSERT INTO discussion_threads (
      id, project, task_id, title, status, decision_summary,
      revision, created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'open', NULL, 1, ?, ?, ?, ?)
  `);

  const updateThreadActivityStmt = db.raw.prepare(`
    UPDATE discussion_threads
    SET updated_by = ?, updated_at = ?
    WHERE id = ?
  `);

  const resolveThreadStmt = db.raw.prepare(`
    UPDATE discussion_threads
    SET status = ?, decision_summary = ?, revision = revision + 1, updated_by = ?, updated_at = ?
    WHERE id = ? AND revision = ?
  `);

  const selectCommentsByThreadStmt = db.raw.prepare(`
    SELECT id, thread_id, agent_id, body_md, created_at
    FROM discussion_comments
    WHERE thread_id = ?
    ORDER BY created_at ASC, rowid ASC
  `);

  const insertCommentStmt = db.raw.prepare(`
    INSERT INTO discussion_comments (
      id, thread_id, agent_id, body_md, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `);

  const selectLatestSeqStmt = db.raw.prepare(`
    SELECT COALESCE(MAX(seq), 0) AS latest_seq
    FROM activity_events
  `);

  function getTaskOrThrow(taskId: string): TaskRecord {
    const id = requireNonEmpty(taskId, 'taskId');
    const row = selectTaskByIdStmt.get(id) as TaskRow | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', `Task not found: ${id}`);
    }
    return mapTaskRow(row);
  }

  function getThreadOrThrow(threadId: string): DiscussionThreadRecord {
    const id = requireNonEmpty(threadId, 'threadId');
    const row = selectThreadByIdStmt.get(id) as DiscussionThreadRow | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', `Discussion thread not found: ${id}`);
    }
    return mapThreadRow(row);
  }

  return {
    listTasks(input: ListTasksInput = {}): TaskRecord[] {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (input.project !== undefined) {
        conditions.push('project = ?');
        params.push(requireNonEmpty(input.project, 'project'));
      }
      if (input.status !== undefined) {
        conditions.push('status = ?');
        params.push(validateTaskStatus(input.status));
      }
      if (input.assigneeAgentId !== undefined) {
        conditions.push('assignee_agent_id = ?');
        params.push(requireNonEmpty(input.assigneeAgentId, 'assigneeAgentId'));
      }

      const limit = normalizeLimit(input.limit, 50, 200);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `
        SELECT
          id, project, title, description_md, status, assignee_agent_id,
          progress_pct, revision, created_by, updated_by, created_at, updated_at
        FROM tasks
        ${whereClause}
        ORDER BY updated_at DESC, rowid DESC
        LIMIT ?
      `;

      const rows = db.raw.prepare(sql).all(...params, limit) as TaskRow[];
      return rows.map(mapTaskRow);
    },

    getTask(taskId: string): TaskRecord {
      return getTaskOrThrow(taskId);
    },

    createTask(input: CreateTaskInput): TaskRecord {
      const project = requireNonEmpty(input.project, 'project');
      const title = requireNonEmpty(input.title, 'title');
      const actorId = requireNonEmpty(input.actorId, 'actorId');
      const descriptionMd = input.descriptionMd ?? '';
      const status = input.status !== undefined ? validateTaskStatus(input.status) : 'todo';
      const assigneeAgentId =
        input.assigneeAgentId !== undefined && input.assigneeAgentId !== null
          ? requireNonEmpty(input.assigneeAgentId, 'assigneeAgentId')
          : null;
      const progressPct =
        input.progressPct !== undefined ? validateProgressPct(input.progressPct) : 0;

      return db.transaction(() => {
        const id = randomUUID();
        const now = new Date().toISOString();

        insertTaskStmt.run(
          id,
          project,
          title,
          descriptionMd,
          status,
          assigneeAgentId,
          progressPct,
          actorId,
          actorId,
          now,
          now,
        );

        db.appendActivityEvent({
          entityType: 'task',
          entityId: id,
          project,
          action: 'created',
          actorId,
          summary: `Created task: ${title}`,
          createdAt: now,
        });

        return {
          id,
          project,
          title,
          descriptionMd,
          status,
          assigneeAgentId,
          progressPct,
          revision: 1,
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: now,
          updatedAt: now,
        };
      });
    },

    updateTask(input: UpdateTaskInput): TaskRecord {
      const taskId = requireNonEmpty(input.taskId, 'taskId');
      const actorId = requireNonEmpty(input.actorId, 'actorId');
      const expectedRevision = validateExpectedRevision(input.expectedRevision);

      const setClauses: string[] = [];
      const setParams: unknown[] = [];

      if (input.title !== undefined) {
        setClauses.push('title = ?');
        setParams.push(requireNonEmpty(input.title, 'title'));
      }
      if (input.descriptionMd !== undefined) {
        setClauses.push('description_md = ?');
        setParams.push(input.descriptionMd);
      }
      if (input.status !== undefined) {
        setClauses.push('status = ?');
        setParams.push(validateTaskStatus(input.status));
      }
      if (input.assigneeAgentId !== undefined) {
        const normalizedAssignee =
          input.assigneeAgentId !== null
            ? requireNonEmpty(input.assigneeAgentId, 'assigneeAgentId')
            : null;
        setClauses.push('assignee_agent_id = ?');
        setParams.push(normalizedAssignee);
      }
      if (input.progressPct !== undefined) {
        setClauses.push('progress_pct = ?');
        setParams.push(validateProgressPct(input.progressPct));
      }

      if (setClauses.length === 0) {
        throw new AppError('VALIDATION_ERROR', 'At least one updatable field is required');
      }

      return db.transaction(() => {
        const now = new Date().toISOString();
        setClauses.push('revision = revision + 1', 'updated_by = ?', 'updated_at = ?');
        const sql = `
          UPDATE tasks
          SET ${setClauses.join(', ')}
          WHERE id = ? AND revision = ?
        `;
        const result = db.raw
          .prepare(sql)
          .run(...setParams, actorId, now, taskId, expectedRevision);

        if (result.changes === 0) {
          const latestRow = selectTaskByIdStmt.get(taskId) as TaskRow | undefined;
          if (!latestRow) {
            throw new AppError('NOT_FOUND', `Task not found: ${taskId}`);
          }
          const latestSnapshot = mapTaskRow(latestRow);
          throw new AppError('CONFLICT', `Task revision conflict for ${taskId}`, {
            details: {
              expectedRevision,
              currentRevision: latestSnapshot.revision,
              latestSnapshot,
            },
          });
        }

        const updatedRow = selectTaskByIdStmt.get(taskId) as TaskRow;
        const updated = mapTaskRow(updatedRow);

        db.appendActivityEvent({
          entityType: 'task',
          entityId: updated.id,
          project: updated.project,
          action: 'updated',
          actorId,
          summary: `Updated task: ${updated.title} (${updated.status}, ${updated.progressPct}%)`,
          createdAt: now,
        });

        return updated;
      });
    },

    appendProgress(input: AppendProgressInput): ProgressLogRecord {
      const project = requireNonEmpty(input.project, 'project');
      const summary = requireNonEmpty(input.summary, 'summary');
      const actorId = requireNonEmpty(input.actorId, 'actorId');
      const detailsMd = input.detailsMd ?? '';
      const taskId =
        input.taskId !== undefined && input.taskId !== null
          ? requireNonEmpty(input.taskId, 'taskId')
          : null;

      return db.transaction(() => {
        if (taskId !== null) {
          const task = getTaskOrThrow(taskId);
          if (task.project !== project) {
            throw new AppError(
              'VALIDATION_ERROR',
              `Task ${taskId} belongs to project "${task.project}", not "${project}"`,
            );
          }
        }

        const id = randomUUID();
        const now = new Date().toISOString();

        insertProgressStmt.run(id, taskId, project, actorId, summary, detailsMd, now);

        db.appendActivityEvent({
          entityType: 'progress_log',
          entityId: id,
          project,
          action: 'appended',
          actorId,
          summary,
          createdAt: now,
        });

        return {
          id,
          taskId,
          project,
          agentId: actorId,
          summary,
          detailsMd,
          createdAt: now,
        };
      });
    },

    listProgress(input: ListProgressInput = {}): ProgressLogRecord[] {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (input.project !== undefined) {
        conditions.push('project = ?');
        params.push(requireNonEmpty(input.project, 'project'));
      }
      if (input.taskId !== undefined) {
        conditions.push('task_id = ?');
        params.push(requireNonEmpty(input.taskId, 'taskId'));
      }

      const limit = normalizeLimit(input.limit, 50, 200);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `
        SELECT id, task_id, project, agent_id, summary, details_md, created_at
        FROM progress_logs
        ${whereClause}
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      `;

      const rows = db.raw.prepare(sql).all(...params, limit) as ProgressLogRow[];
      return rows.map(mapProgressLogRow);
    },

    listThreads(input: ListThreadsInput = {}): DiscussionThreadRecord[] {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (input.project !== undefined) {
        conditions.push('project = ?');
        params.push(requireNonEmpty(input.project, 'project'));
      }
      if (input.taskId !== undefined) {
        conditions.push('task_id = ?');
        params.push(requireNonEmpty(input.taskId, 'taskId'));
      }
      if (input.status !== undefined) {
        conditions.push('status = ?');
        params.push(validateThreadStatus(input.status));
      }

      const limit = normalizeLimit(input.limit, 50, 200);
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `
        SELECT
          id, project, task_id, title, status, decision_summary,
          revision, created_by, updated_by, created_at, updated_at
        FROM discussion_threads
        ${whereClause}
        ORDER BY updated_at DESC, rowid DESC
        LIMIT ?
      `;

      const rows = db.raw.prepare(sql).all(...params, limit) as DiscussionThreadRow[];
      return rows.map(mapThreadRow);
    },

    getThreadWithComments(threadId: string): DiscussionThreadWithComments {
      const thread = getThreadOrThrow(threadId);
      const commentRows = selectCommentsByThreadStmt.all(thread.id) as DiscussionCommentRow[];
      return {
        thread,
        comments: commentRows.map(mapCommentRow),
      };
    },

    createThread(input: CreateThreadInput): DiscussionThreadWithComments {
      const project = requireNonEmpty(input.project, 'project');
      const title = requireNonEmpty(input.title, 'title');
      const bodyMd = requireNonEmptyPreserving(input.bodyMd, 'bodyMd');
      const actorId = requireNonEmpty(input.actorId, 'actorId');
      const taskId =
        input.taskId !== undefined && input.taskId !== null
          ? requireNonEmpty(input.taskId, 'taskId')
          : null;

      return db.transaction(() => {
        if (taskId !== null) {
          const task = getTaskOrThrow(taskId);
          if (task.project !== project) {
            throw new AppError(
              'VALIDATION_ERROR',
              `Task ${taskId} belongs to project "${task.project}", not "${project}"`,
            );
          }
        }

        const threadId = randomUUID();
        const commentId = randomUUID();
        const now = new Date().toISOString();

        insertThreadStmt.run(threadId, project, taskId, title, actorId, actorId, now, now);
        insertCommentStmt.run(commentId, threadId, actorId, bodyMd, now);

        db.appendActivityEvent({
          entityType: 'discussion_thread',
          entityId: threadId,
          project,
          action: 'created',
          actorId,
          summary: `Created thread: ${title}`,
          createdAt: now,
        });

        const thread: DiscussionThreadRecord = {
          id: threadId,
          project,
          taskId,
          title,
          status: 'open',
          decisionSummary: null,
          revision: 1,
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: now,
          updatedAt: now,
        };

        const firstComment: DiscussionCommentRecord = {
          id: commentId,
          threadId,
          agentId: actorId,
          bodyMd,
          createdAt: now,
        };

        return {
          thread,
          comments: [firstComment],
        };
      });
    },

    addComment(input: AddCommentInput): DiscussionCommentRecord {
      const threadId = requireNonEmpty(input.threadId, 'threadId');
      const bodyMd = requireNonEmptyPreserving(input.bodyMd, 'bodyMd');
      const actorId = requireNonEmpty(input.actorId, 'actorId');

      return db.transaction(() => {
        const thread = getThreadOrThrow(threadId);
        const commentId = randomUUID();
        const now = new Date().toISOString();

        insertCommentStmt.run(commentId, thread.id, actorId, bodyMd, now);
        updateThreadActivityStmt.run(actorId, now, thread.id);

        db.appendActivityEvent({
          entityType: 'discussion_comment',
          entityId: commentId,
          project: thread.project,
          action: 'commented',
          actorId,
          summary: `Commented on thread: ${thread.title}`,
          createdAt: now,
        });

        return {
          id: commentId,
          threadId: thread.id,
          agentId: actorId,
          bodyMd,
          createdAt: now,
        };
      });
    },

    resolveThread(input: ResolveThreadInput): DiscussionThreadRecord {
      const threadId = requireNonEmpty(input.threadId, 'threadId');
      const expectedRevision = validateExpectedRevision(input.expectedRevision);
      const decisionSummary = requireNonEmpty(input.decisionSummary, 'decisionSummary');
      const actorId = requireNonEmpty(input.actorId, 'actorId');
      const status = input.status ?? 'resolved';

      if (status !== 'resolved' && status !== 'archived') {
        throw new AppError('VALIDATION_ERROR', `Invalid resolve status: ${status}`);
      }

      return db.transaction(() => {
        const now = new Date().toISOString();
        const result = resolveThreadStmt.run(
          status,
          decisionSummary,
          actorId,
          now,
          threadId,
          expectedRevision,
        );

        if (result.changes === 0) {
          const latestRow = selectThreadByIdStmt.get(threadId) as DiscussionThreadRow | undefined;
          if (!latestRow) {
            throw new AppError('NOT_FOUND', `Discussion thread not found: ${threadId}`);
          }
          const latestSnapshot = mapThreadRow(latestRow);
          throw new AppError('CONFLICT', `Discussion thread revision conflict for ${threadId}`, {
            details: {
              expectedRevision,
              currentRevision: latestSnapshot.revision,
              latestSnapshot,
            },
          });
        }

        const updatedRow = selectThreadByIdStmt.get(threadId) as DiscussionThreadRow;
        const updated = mapThreadRow(updatedRow);

        db.appendActivityEvent({
          entityType: 'discussion_thread',
          entityId: updated.id,
          project: updated.project,
          action: status,
          actorId,
          summary: `${status === 'archived' ? 'Archived' : 'Resolved'} thread: ${updated.title}`,
          createdAt: now,
        });

        return updated;
      });
    },

    listUpdates(input: ListUpdatesInput = {}): ListUpdatesResult {
      const conditions: string[] = [];
      const params: unknown[] = [];

      if (input.sinceSeq !== undefined) {
        if (!Number.isInteger(input.sinceSeq) || input.sinceSeq < 0) {
          throw new AppError('VALIDATION_ERROR', 'sinceSeq must be a non-negative integer');
        }
        conditions.push('seq > ?');
        params.push(input.sinceSeq);
      }

      if (input.sinceIso !== undefined) {
        conditions.push('created_at >= ?');
        params.push(normalizeSinceIso(input.sinceIso));
      }

      if (input.project !== undefined) {
        conditions.push('project = ?');
        params.push(requireNonEmpty(input.project, 'project'));
      }

      const limit = normalizeLimit(input.limit, 100, 500);

      if (input.entityTypes !== undefined) {
        const uniqueEntityTypes = Array.from(new Set(input.entityTypes));
        if (uniqueEntityTypes.length === 0) {
          const nextSeq =
            input.sinceSeq !== undefined
              ? input.sinceSeq
              : (selectLatestSeqStmt.get() as { latest_seq: number }).latest_seq;
          return {
            events: [],
            nextSeq,
          };
        }
        for (const entityType of uniqueEntityTypes) {
          if (!VALID_ENTITY_TYPE_SET.has(entityType)) {
            throw new AppError('VALIDATION_ERROR', `Invalid entityType: ${entityType}`);
          }
        }
        const placeholders = uniqueEntityTypes.map(() => '?').join(', ');
        conditions.push(`entity_type IN (${placeholders})`);
        params.push(...uniqueEntityTypes);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const sql = `
        SELECT seq, entity_type, entity_id, project, action, actor_id, summary, created_at
        FROM activity_events
        ${whereClause}
        ORDER BY seq ASC
        LIMIT ?
      `;

      const rows = db.raw.prepare(sql).all(...params, limit) as ActivityEventRow[];
      const events = rows.map(mapActivityEventRow);
      const lastEvent = events[events.length - 1];
      let nextSeq: number;
      if (lastEvent !== undefined) {
        nextSeq = lastEvent.seq;
      } else if (input.sinceSeq !== undefined) {
        nextSeq = input.sinceSeq;
      } else {
        nextSeq = (selectLatestSeqStmt.get() as { latest_seq: number }).latest_seq;
      }

      return {
        events,
        nextSeq,
      };
    },

    getCollabSummary(input: GetCollabSummaryInput = {}): CollabSummary {
      const limit = normalizeLimit(input.limit, 20, 100);
      const projectFilter =
        input.project !== undefined ? requireNonEmpty(input.project, 'project') : undefined;

      const taskWhere =
        projectFilter !== undefined
          ? "WHERE status IN ('todo', 'in_progress', 'blocked') AND project = ?"
          : "WHERE status IN ('todo', 'in_progress', 'blocked')";
      const taskParams = projectFilter !== undefined ? [projectFilter, limit] : [limit];

      const activeTaskRows = db.raw
        .prepare(`
          SELECT
            id, project, title, description_md, status, assignee_agent_id,
            progress_pct, revision, created_by, updated_by, created_at, updated_at
          FROM tasks
          ${taskWhere}
          ORDER BY updated_at DESC, rowid DESC
          LIMIT ?
        `)
        .all(...taskParams) as TaskRow[];

      const threadWhere =
        projectFilter !== undefined
          ? "WHERE status = 'open' AND project = ?"
          : "WHERE status = 'open'";
      const threadParams = projectFilter !== undefined ? [projectFilter, limit] : [limit];

      const openThreadRows = db.raw
        .prepare(`
          SELECT
            id, project, task_id, title, status, decision_summary,
            revision, created_by, updated_by, created_at, updated_at
          FROM discussion_threads
          ${threadWhere}
          ORDER BY updated_at DESC, rowid DESC
          LIMIT ?
        `)
        .all(...threadParams) as DiscussionThreadRow[];

      const seqRow = selectLatestSeqStmt.get() as { latest_seq: number };

      return {
        activeTasks: activeTaskRows.map(mapTaskRow),
        openThreads: openThreadRows.map(mapThreadRow),
        latestSeq: seqRow.latest_seq,
        generatedAt: new Date().toISOString(),
      };
    },
  };
}
