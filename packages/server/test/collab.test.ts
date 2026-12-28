import { AppError } from '@my-context/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type CollabService, createCollabService } from '../src/modules/collab/index.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';

function expectAppError(fn: () => unknown, expectedCode: AppError['code']): AppError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(expectedCode);
    return appErr;
  }
  throw new Error(`Expected AppError(${expectedCode}) to be thrown`);
}

describe('collab service', () => {
  let db: DatabaseHandle;
  let collab: CollabService;

  beforeEach(() => {
    db = openDatabase(':memory:');
    collab = createCollabService(db);
  });

  afterEach(() => {
    db.close();
  });

  describe('tasks', () => {
    it('creates, gets, and filters tasks while recording activity events', () => {
      const taskA = collab.createTask({
        project: 'my-context',
        title: 'Implement collab module',
        descriptionMd: 'Build service and tests',
        status: 'in_progress',
        assigneeAgentId: 'codex',
        progressPct: 30,
        actorId: 'claude-code',
      });

      const taskB = collab.createTask({
        project: 'my-context',
        title: 'Write docs',
        actorId: 'claude-code',
      });

      const taskC = collab.createTask({
        project: 'other-project',
        title: 'Setup CI',
        status: 'blocked',
        assigneeAgentId: 'antigravity',
        actorId: 'antigravity',
      });

      expect(taskA.revision).toBe(1);
      expect(taskA.status).toBe('in_progress');
      expect(taskA.progressPct).toBe(30);
      expect(taskA.assigneeAgentId).toBe('codex');
      expect(taskB.status).toBe('todo');
      expect(taskB.progressPct).toBe(0);
      expect(taskB.assigneeAgentId).toBeNull();

      expect(collab.getTask(taskA.id)).toEqual(taskA);

      expect(collab.listTasks({ project: 'my-context' }).map((t) => t.id)).toEqual([
        taskB.id,
        taskA.id,
      ]);
      expect(collab.listTasks({ status: 'blocked' }).map((t) => t.id)).toEqual([taskC.id]);
      expect(collab.listTasks({ assigneeAgentId: 'codex' }).map((t) => t.id)).toEqual([taskA.id]);
      expect(collab.listTasks({ limit: 2 })).toHaveLength(2);

      const updates = collab.listUpdates();
      expect(updates.events).toHaveLength(3);
      expect(updates.events[0]?.entityType).toBe('task');
      expect(updates.events[0]?.entityId).toBe(taskA.id);
      expect(updates.events[0]?.action).toBe('created');
    });

    it('updates tasks with optimistic locking and increments revision', () => {
      const created = collab.createTask({
        project: 'my-context',
        title: 'Initial title',
        actorId: 'claude-code',
      });

      const updated = collab.updateTask({
        taskId: created.id,
        expectedRevision: 1,
        title: 'Updated title',
        descriptionMd: 'Detailed notes',
        status: 'in_progress',
        assigneeAgentId: 'codex',
        progressPct: 60,
        actorId: 'codex',
      });

      expect(updated.revision).toBe(2);
      expect(updated.title).toBe('Updated title');
      expect(updated.descriptionMd).toBe('Detailed notes');
      expect(updated.status).toBe('in_progress');
      expect(updated.assigneeAgentId).toBe('codex');
      expect(updated.progressPct).toBe(60);
      expect(updated.updatedBy).toBe('codex');

      const unassigned = collab.updateTask({
        taskId: created.id,
        expectedRevision: 2,
        assigneeAgentId: null,
        status: 'done',
        progressPct: 100,
        actorId: 'claude-code',
      });
      expect(unassigned.revision).toBe(3);
      expect(unassigned.assigneeAgentId).toBeNull();
      expect(unassigned.status).toBe('done');
    });

    it('returns CONFLICT with latestSnapshot on concurrent revision mismatch', () => {
      const created = collab.createTask({
        project: 'my-context',
        title: 'Shared task',
        actorId: 'claude-code',
      });

      const firstUpdate = collab.updateTask({
        taskId: created.id,
        expectedRevision: 1,
        status: 'in_progress',
        progressPct: 40,
        actorId: 'codex',
      });

      const conflict = expectAppError(
        () =>
          collab.updateTask({
            taskId: created.id,
            expectedRevision: 1,
            status: 'done',
            progressPct: 100,
            actorId: 'antigravity',
          }),
        'CONFLICT',
      );

      expect(conflict.statusCode).toBe(409);
      expect(conflict.details).toEqual({
        expectedRevision: 1,
        currentRevision: 2,
        latestSnapshot: firstUpdate,
      });
    });

    it('returns NOT_FOUND when getting or updating a non-existent task', () => {
      expectAppError(() => collab.getTask('missing-task-id'), 'NOT_FOUND');
      expectAppError(
        () =>
          collab.updateTask({
            taskId: 'missing-task-id',
            expectedRevision: 1,
            status: 'done',
            actorId: 'codex',
          }),
        'NOT_FOUND',
      );
    });

    it('rejects invalid progressPct values on create and update', () => {
      for (const invalidPct of [-1, 101, 12.5, Number.NaN]) {
        expectAppError(
          () =>
            collab.createTask({
              project: 'my-context',
              title: 'Bad progress',
              progressPct: invalidPct,
              actorId: 'codex',
            }),
          'VALIDATION_ERROR',
        );
      }

      const task = collab.createTask({
        project: 'my-context',
        title: 'Valid task',
        actorId: 'codex',
      });

      for (const invalidPct of [-10, 150, 33.3]) {
        expectAppError(
          () =>
            collab.updateTask({
              taskId: task.id,
              expectedRevision: 1,
              progressPct: invalidPct,
              actorId: 'codex',
            }),
          'VALIDATION_ERROR',
        );
      }
    });
  });

  describe('progress logs', () => {
    it('appends progress logs with or without taskId and lists with filters', () => {
      const task = collab.createTask({
        project: 'my-context',
        title: 'Build search index',
        actorId: 'codex',
      });

      const linked = collab.appendProgress({
        project: 'my-context',
        taskId: task.id,
        summary: 'Implemented FTS5 query builder',
        detailsMd: 'Added prefix match support',
        actorId: 'codex',
      });

      const unlinked = collab.appendProgress({
        project: 'my-context',
        summary: 'Reviewed architecture docs',
        actorId: 'claude-code',
      });

      const otherProject = collab.appendProgress({
        project: 'other-project',
        summary: 'Standalone update',
        actorId: 'antigravity',
      });

      expect(linked.taskId).toBe(task.id);
      expect(linked.detailsMd).toBe('Added prefix match support');
      expect(unlinked.taskId).toBeNull();
      expect(unlinked.detailsMd).toBe('');

      expect(collab.listProgress({ project: 'my-context' }).map((p) => p.id)).toEqual([
        unlinked.id,
        linked.id,
      ]);
      expect(collab.listProgress({ taskId: task.id }).map((p) => p.id)).toEqual([linked.id]);
      expect(collab.listProgress({ limit: 1 })).toHaveLength(1);
      expect(otherProject.project).toBe('other-project');

      const updates = collab.listUpdates({ entityTypes: ['progress_log'] });
      expect(updates.events.map((e) => e.entityId)).toEqual([
        linked.id,
        unlinked.id,
        otherProject.id,
      ]);
    });

    it('rejects appendProgress when taskId does not exist', () => {
      expectAppError(
        () =>
          collab.appendProgress({
            project: 'my-context',
            taskId: 'non-existent-task',
            summary: 'Should fail',
            actorId: 'codex',
          }),
        'NOT_FOUND',
      );

      expect(collab.listProgress()).toEqual([]);
      expect(collab.listUpdates().events).toEqual([]);
    });
  });

  describe('discussions', () => {
    it('creates thread with initial comment, appends comments, and fetches in order', () => {
      const task = collab.createTask({
        project: 'my-context',
        title: 'Design API contract',
        actorId: 'claude-code',
      });

      const created = collab.createThread({
        project: 'my-context',
        taskId: task.id,
        title: 'Cursor pagination strategy',
        bodyMd: 'Should we use seq or timestamp?',
        actorId: 'claude-code',
      });

      expect(created.thread.status).toBe('open');
      expect(created.thread.revision).toBe(1);
      expect(created.thread.taskId).toBe(task.id);
      expect(created.comments).toHaveLength(1);
      expect(created.comments[0]?.bodyMd).toBe('Should we use seq or timestamp?');

      const reply1 = collab.addComment({
        threadId: created.thread.id,
        bodyMd: 'Use monotonic seq to avoid clock skew.',
        actorId: 'codex',
      });

      const reply2 = collab.addComment({
        threadId: created.thread.id,
        bodyMd: 'Agreed, seq plus optional sinceIso.',
        actorId: 'antigravity',
      });

      const fetched = collab.getThreadWithComments(created.thread.id);
      expect(fetched.thread.revision).toBe(1);
      expect(fetched.thread.updatedBy).toBe('antigravity');
      expect(fetched.comments.map((c) => c.id)).toEqual([
        created.comments[0]?.id,
        reply1.id,
        reply2.id,
      ]);

      expect(
        collab.listThreads({ project: 'my-context', taskId: task.id, status: 'open' }),
      ).toHaveLength(1);

      expectAppError(() => collab.getThreadWithComments('missing-thread'), 'NOT_FOUND');
      expectAppError(
        () =>
          collab.addComment({
            threadId: 'missing-thread',
            bodyMd: 'hello',
            actorId: 'codex',
          }),
        'NOT_FOUND',
      );
    });

    it('resolves and archives threads with optimistic locking and CONFLICT snapshot', () => {
      const { thread } = collab.createThread({
        project: 'my-context',
        title: 'Retry policy',
        bodyMd: 'How many retries?',
        actorId: 'claude-code',
      });

      const resolved = collab.resolveThread({
        threadId: thread.id,
        expectedRevision: 1,
        decisionSummary: 'Use exponential backoff up to 3 retries.',
        actorId: 'codex',
      });

      expect(resolved.status).toBe('resolved');
      expect(resolved.revision).toBe(2);
      expect(resolved.decisionSummary).toBe('Use exponential backoff up to 3 retries.');

      const conflict = expectAppError(
        () =>
          collab.resolveThread({
            threadId: thread.id,
            expectedRevision: 1,
            decisionSummary: 'Stale decision',
            actorId: 'antigravity',
          }),
        'CONFLICT',
      );

      expect(conflict.statusCode).toBe(409);
      expect(conflict.details).toEqual({
        expectedRevision: 1,
        currentRevision: 2,
        latestSnapshot: resolved,
      });

      const archived = collab.resolveThread({
        threadId: thread.id,
        expectedRevision: 2,
        decisionSummary: 'Archived after implementation.',
        status: 'archived',
        actorId: 'claude-code',
      });
      expect(archived.status).toBe('archived');
      expect(archived.revision).toBe(3);

      expectAppError(
        () =>
          collab.resolveThread({
            threadId: 'missing-thread',
            expectedRevision: 1,
            decisionSummary: 'None',
            actorId: 'codex',
          }),
        'NOT_FOUND',
      );
    });
  });

  describe('updates feed and collab summary', () => {
    it('supports sinceSeq cursor pagination, sinceIso, project, and entityTypes filters', () => {
      const task = collab.createTask({
        project: 'alpha',
        title: 'Alpha task',
        actorId: 'codex',
      });
      collab.appendProgress({
        project: 'alpha',
        taskId: task.id,
        summary: 'Alpha step 1',
        actorId: 'codex',
      });
      const { thread } = collab.createThread({
        project: 'beta',
        title: 'Beta question',
        bodyMd: 'Initial question',
        actorId: 'claude-code',
      });
      collab.addComment({
        threadId: thread.id,
        bodyMd: 'Follow up comment',
        actorId: 'antigravity',
      });
      collab.resolveThread({
        threadId: thread.id,
        expectedRevision: 1,
        decisionSummary: 'Decided',
        actorId: 'claude-code',
      });

      // Paginate through all 5 events with limit=2
      const page1 = collab.listUpdates({ sinceSeq: 0, limit: 2 });
      expect(page1.events.map((e) => e.seq)).toEqual([1, 2]);
      expect(page1.nextSeq).toBe(2);

      const page2 = collab.listUpdates({ sinceSeq: page1.nextSeq, limit: 2 });
      expect(page2.events.map((e) => e.seq)).toEqual([3, 4]);
      expect(page2.nextSeq).toBe(4);

      const page3 = collab.listUpdates({ sinceSeq: page2.nextSeq, limit: 2 });
      expect(page3.events.map((e) => e.seq)).toEqual([5]);
      expect(page3.nextSeq).toBe(5);

      const page4 = collab.listUpdates({ sinceSeq: page3.nextSeq, limit: 2 });
      expect(page4.events).toEqual([]);
      expect(page4.nextSeq).toBe(5);

      // Filter by project and entityTypes
      const alphaOnly = collab.listUpdates({ project: 'alpha' });
      expect(alphaOnly.events.map((e) => e.entityType)).toEqual(['task', 'progress_log']);

      const commentsAndThreads = collab.listUpdates({
        entityTypes: ['discussion_thread', 'discussion_comment'],
      });
      expect(commentsAndThreads.events.map((e) => e.seq)).toEqual([3, 4, 5]);

      // Filter by sinceIso using explicit timestamps
      db.appendActivityEvent({
        entityType: 'task',
        entityId: 'future-task',
        project: 'alpha',
        action: 'created',
        actorId: 'codex',
        summary: 'Future event',
        createdAt: '2099-01-01T00:00:00.000Z',
      });

      const futureOnly = collab.listUpdates({ sinceIso: '2098-01-01T00:00:00.000Z' });
      expect(futureOnly.events).toHaveLength(1);
      expect(futureOnly.events[0]?.entityId).toBe('future-task');
      expect(futureOnly.nextSeq).toBe(6);
    });

    it('returns only active tasks and open threads in getCollabSummary', () => {
      const todoTask = collab.createTask({
        project: 'my-context',
        title: 'Todo task',
        status: 'todo',
        actorId: 'codex',
      });
      const inProgressTask = collab.createTask({
        project: 'my-context',
        title: 'In progress task',
        status: 'in_progress',
        actorId: 'codex',
      });
      const blockedTask = collab.createTask({
        project: 'my-context',
        title: 'Blocked task',
        status: 'blocked',
        actorId: 'codex',
      });
      collab.createTask({
        project: 'my-context',
        title: 'Done task',
        status: 'done',
        actorId: 'codex',
      });
      collab.createTask({
        project: 'my-context',
        title: 'Cancelled task',
        status: 'cancelled',
        actorId: 'codex',
      });

      const openThread = collab.createThread({
        project: 'my-context',
        title: 'Open thread',
        bodyMd: 'Still discussing',
        actorId: 'claude-code',
      });
      const toResolve = collab.createThread({
        project: 'my-context',
        title: 'Resolved thread',
        bodyMd: 'Will be resolved',
        actorId: 'claude-code',
      });
      collab.resolveThread({
        threadId: toResolve.thread.id,
        expectedRevision: 1,
        decisionSummary: 'Done',
        actorId: 'claude-code',
      });

      const summary = collab.getCollabSummary();
      expect(summary.activeTasks.map((t) => t.id)).toEqual([
        blockedTask.id,
        inProgressTask.id,
        todoTask.id,
      ]);
      expect(summary.openThreads.map((t) => t.id)).toEqual([openThread.thread.id]);
      expect(summary.latestSeq).toBeGreaterThan(0);
      expect(Number.isNaN(Date.parse(summary.generatedAt))).toBe(false);

      const limited = collab.getCollabSummary({ limit: 2 });
      expect(limited.activeTasks).toHaveLength(2);
      expect(limited.openThreads).toHaveLength(1);
    });
  });
});
