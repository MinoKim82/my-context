import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ActivityEntityType } from '@my-context/shared';
import Database from 'better-sqlite3';
import { MIGRATIONS } from './migrations.js';

export interface ActivityEventInput {
  entityType: ActivityEntityType;
  entityId: string;
  project?: string | null;
  action: string;
  actorId: string;
  summary: string;
  createdAt?: string;
}

export interface ActivityEventRecord {
  seq: number;
  entityType: ActivityEntityType;
  entityId: string;
  project: string | null;
  action: string;
  actorId: string;
  summary: string;
  createdAt: string;
}

export interface DatabaseHandle {
  readonly raw: Database.Database;
  migrate(): number;
  transaction<T>(fn: () => T): T;
  appendActivityEvent(input: ActivityEventInput): ActivityEventRecord;
  ping(): boolean;
  backup(destPath: string): Promise<void>;
  close(): void;
}

function runMigrations(sqlite: Database.Database): number {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = sqlite.prepare('SELECT id FROM schema_migrations').all() as Array<{
    id: string;
  }>;
  const appliedIds = new Set(appliedRows.map((row) => row.id));
  const insertMigration = sqlite.prepare(
    'INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)',
  );

  let newlyApplied = 0;
  for (const migration of MIGRATIONS) {
    if (appliedIds.has(migration.id)) {
      continue;
    }
    const applyOne = sqlite.transaction(() => {
      sqlite.exec(migration.sql);
      insertMigration.run(migration.id, new Date().toISOString());
    });
    applyOne();
    newlyApplied += 1;
  }

  return newlyApplied;
}

export function openDatabase(dbPath: string): DatabaseHandle {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
  if (dbPath !== ':memory:') {
    sqlite.pragma('journal_mode = WAL');
  }

  runMigrations(sqlite);

  const insertEventStmt = sqlite.prepare(`
    INSERT INTO activity_events (
      entity_type,
      entity_id,
      project,
      action,
      actor_id,
      summary,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const pingStmt = sqlite.prepare('SELECT 1 AS ok');

  return {
    raw: sqlite,
    migrate(): number {
      return runMigrations(sqlite);
    },
    transaction<T>(fn: () => T): T {
      const wrapped = sqlite.transaction(fn);
      return wrapped();
    },
    appendActivityEvent(input: ActivityEventInput): ActivityEventRecord {
      const createdAt = input.createdAt ?? new Date().toISOString();
      const project = input.project ?? null;
      const result = insertEventStmt.run(
        input.entityType,
        input.entityId,
        project,
        input.action,
        input.actorId,
        input.summary,
        createdAt,
      );
      return {
        seq: Number(result.lastInsertRowid),
        entityType: input.entityType,
        entityId: input.entityId,
        project,
        action: input.action,
        actorId: input.actorId,
        summary: input.summary,
        createdAt,
      };
    },
    ping(): boolean {
      const row = pingStmt.get() as { ok: number } | undefined;
      return row?.ok === 1;
    },
    async backup(destPath: string): Promise<void> {
      mkdirSync(dirname(destPath), { recursive: true });
      await sqlite.backup(destPath);
    },
    close(): void {
      sqlite.close();
    },
  };
}
