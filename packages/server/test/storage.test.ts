import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';

describe('storage database', () => {
  let db: DatabaseHandle;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('applies migrations idempotently and responds to ping', () => {
    expect(db.ping()).toBe(true);
    expect(db.migrate()).toBe(0);

    const migrations = db.raw.prepare('SELECT id FROM schema_migrations').all() as Array<{
      id: string;
    }>;
    expect(migrations.map((m) => m.id)).toEqual(['0001_initial']);
  });

  it('enforces foreign key constraints', () => {
    const now = new Date().toISOString();

    expect(() => {
      db.raw
        .prepare(
          'INSERT INTO pinned_notes (drive_file_id, sort_order, created_at) VALUES (?, ?, ?)',
        )
        .run('missing-file-id', 0, now);
    }).toThrow(/FOREIGN KEY constraint failed/);

    expect(() => {
      db.raw
        .prepare(
          'INSERT INTO discussion_comments (id, thread_id, agent_id, body_md, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run('c-1', 'missing-thread', 'agent-a', 'hello', now);
    }).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('allows duplicate paths in vault_files (non-unique path index)', () => {
    const now = new Date().toISOString();
    const insert = db.raw.prepare(`
      INSERT INTO vault_files (
        drive_file_id, parent_drive_id, is_folder, path, name, mime_type,
        file_kind, size_bytes, trashed, content_md, synced_at
      ) VALUES (?, ?, 0, ?, ?, 'text/markdown', 'note', 10, 0, ?, ?)
    `);

    insert.run('file-1', 'root', 'notes/duplicate.md', 'duplicate.md', 'first body', now);
    insert.run('file-2', 'root', 'notes/duplicate.md', 'duplicate.md', 'second body', now);

    const rows = db.raw
      .prepare('SELECT drive_file_id FROM vault_files WHERE path = ? ORDER BY drive_file_id')
      .all('notes/duplicate.md') as Array<{ drive_file_id: string }>;
    expect(rows.map((r) => r.drive_file_id)).toEqual(['file-1', 'file-2']);
  });

  it('syncs vault_notes_fts via triggers on insert, update, trash, restore, and delete', () => {
    const now = new Date().toISOString();
    const insertFile = db.raw.prepare(`
      INSERT INTO vault_files (
        drive_file_id, parent_drive_id, is_folder, path, name, mime_type,
        file_kind, size_bytes, trashed, content_md, tags_json, synced_at
      ) VALUES (?, 'root', 0, ?, ?, ?, ?, 100, ?, ?, ?, ?)
    `);

    const search = (query: string): string[] => {
      const rows = db.raw
        .prepare('SELECT drive_file_id FROM vault_notes_fts WHERE vault_notes_fts MATCH ?')
        .all(query) as Array<{ drive_file_id: string }>;
      return rows.map((r) => r.drive_file_id);
    };

    // Active note should be indexed
    insertFile.run(
      'note-1',
      'projects/alpha.md',
      'alpha.md',
      'text/markdown',
      'note',
      0,
      'Obsidian vault synchronization design',
      '["architecture","sync"]',
      now,
    );

    // Non-note image should NOT be indexed
    insertFile.run(
      'img-1',
      'assets/diagram.png',
      'diagram.png',
      'image/png',
      'image',
      0,
      'synchronization',
      null,
      now,
    );

    // Trashed note should NOT be indexed
    insertFile.run(
      'note-trashed',
      'projects/old.md',
      'old.md',
      'text/markdown',
      'note',
      1,
      'synchronization',
      null,
      now,
    );

    expect(search('synchronization')).toEqual(['note-1']);
    expect(search('architecture')).toEqual(['note-1']);

    // Update note content -> old term removed, new term indexed
    db.raw
      .prepare('UPDATE vault_files SET content_md = ? WHERE drive_file_id = ?')
      .run('Updated markdown with SQLite FTS5 indexing', 'note-1');
    expect(search('synchronization')).toEqual([]);
    expect(search('FTS5')).toEqual(['note-1']);

    // Mark note trashed -> removed from FTS5
    db.raw.prepare('UPDATE vault_files SET trashed = 1 WHERE drive_file_id = ?').run('note-1');
    expect(search('FTS5')).toEqual([]);

    // Updating content while trashed=1 must NOT re-index into FTS5
    db.raw
      .prepare('UPDATE vault_files SET content_md = ? WHERE drive_file_id = ?')
      .run('Edited while trashed keyword_hidden', 'note-1');
    expect(search('keyword_hidden')).toEqual([]);

    // Restore note -> re-indexed into FTS5 with latest content
    db.raw.prepare('UPDATE vault_files SET trashed = 0 WHERE drive_file_id = ?').run('note-1');
    expect(search('keyword_hidden')).toEqual(['note-1']);

    // Non-note -> note transition indexes into FTS5; note -> non-note removes from FTS5
    db.raw
      .prepare("UPDATE vault_files SET file_kind = 'note', content_md = ? WHERE drive_file_id = ?")
      .run('Converted diagram caption', 'img-1');
    expect(search('diagram')).toEqual(['img-1']);

    db.raw
      .prepare("UPDATE vault_files SET file_kind = 'image' WHERE drive_file_id = ?")
      .run('img-1');
    expect(search('diagram')).toEqual([]);

    // Delete note -> removed from FTS5
    db.raw.prepare('DELETE FROM vault_files WHERE drive_file_id = ?').run('note-1');
    expect(search('keyword_hidden')).toEqual([]);
  });

  it('rolls back transactions on error', () => {
    expect(() => {
      db.transaction(() => {
        db.appendActivityEvent({
          entityType: 'profile',
          entityId: 'identity',
          action: 'updated',
          actorId: 'user',
          summary: 'Should roll back',
        });
        throw new Error('boom');
      });
    }).toThrow('boom');

    const countRow = db.raw.prepare('SELECT COUNT(*) AS count FROM activity_events').get() as {
      count: number;
    };
    expect(countRow.count).toBe(0);
  });

  it('creates a readable snapshot via db.backup()', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'my-context-backup-'));
    try {
      db.appendActivityEvent({
        entityType: 'task',
        entityId: 'task-backup-1',
        project: 'my-context',
        action: 'created',
        actorId: 'claude-code',
        summary: 'Persisted before backup',
      });

      const backupPath = join(tempDir, 'snapshot.db');
      await db.backup(backupPath);

      const restored = openDatabase(backupPath);
      try {
        const rows = restored.raw
          .prepare('SELECT entity_id, summary FROM activity_events')
          .all() as Array<{ entity_id: string; summary: string }>;
        expect(rows).toEqual([{ entity_id: 'task-backup-1', summary: 'Persisted before backup' }]);
      } finally {
        restored.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('appends activity_events with monotonically increasing seq', () => {
    const events = db.transaction(() => [
      db.appendActivityEvent({
        entityType: 'task',
        entityId: 'task-1',
        project: 'my-context',
        action: 'created',
        actorId: 'claude-code',
        summary: 'Created initial task',
      }),
      db.appendActivityEvent({
        entityType: 'progress_log',
        entityId: 'log-1',
        project: 'my-context',
        action: 'appended',
        actorId: 'codex',
        summary: 'Logged progress update',
      }),
      db.appendActivityEvent({
        entityType: 'vault_file',
        entityId: 'file-1',
        action: 'updated',
        actorId: 'antigravity',
        summary: 'Updated note',
      }),
    ]);

    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events[0]?.seq).toBeLessThan(events[1]?.seq ?? 0);
    expect(events[1]?.seq).toBeLessThan(events[2]?.seq ?? 0);
    expect(events[2]?.project).toBeNull();
  });
});
