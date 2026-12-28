import { AppError, PROFILE_SECTION_SLUGS, type ProfileSectionSlug } from '@my-context/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PROFILE_SECTION_TITLES,
  type ProfileService,
  createProfileService,
} from '../src/modules/profile/index.js';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';

interface VaultFileSeed {
  driveFileId: string;
  path: string;
  name: string;
  fileKind?: 'folder' | 'note' | 'image' | 'pdf' | 'other';
  trashed?: 0 | 1;
  contentMd?: string | null;
  modifiedTime?: string | null;
}

interface ActivityRow {
  entity_type: string;
  entity_id: string;
  action: string;
  actor_id: string;
  summary: string;
}

function seedVaultFile(db: DatabaseHandle, file: VaultFileSeed): void {
  const now = new Date().toISOString();
  const fileKind = file.fileKind ?? 'note';
  const mimeType =
    fileKind === 'note'
      ? 'text/markdown'
      : fileKind === 'image'
        ? 'image/png'
        : fileKind === 'pdf'
          ? 'application/pdf'
          : 'application/octet-stream';

  db.raw
    .prepare(`
      INSERT INTO vault_files (
        drive_file_id, parent_drive_id, is_folder, path, name, mime_type,
        file_kind, size_bytes, modified_time, trashed, content_md, synced_at
      ) VALUES (?, 'root', ?, ?, ?, ?, ?, 100, ?, ?, ?, ?)
    `)
    .run(
      file.driveFileId,
      fileKind === 'folder' ? 1 : 0,
      file.path,
      file.name,
      mimeType,
      fileKind,
      file.modifiedTime ?? '2026-12-28T00:00:00.000Z',
      file.trashed ?? 0,
      file.contentMd ?? null,
      now,
    );
}

function getActivityEvents(db: DatabaseHandle): ActivityRow[] {
  return db.raw
    .prepare(
      'SELECT entity_type, entity_id, action, actor_id, summary FROM activity_events ORDER BY seq ASC',
    )
    .all() as ActivityRow[];
}

describe('profile service', () => {
  let db: DatabaseHandle;
  let service: ProfileService;

  beforeEach(() => {
    db = openDatabase(':memory:');
    service = createProfileService(db);
  });

  afterEach(() => {
    vi.useRealTimers();
    db.close();
  });

  it('returns all 5 default sections in consistent order on an empty database', () => {
    const bundle = service.getProfileBundle();

    expect(bundle.pinnedNotes).toEqual([]);
    expect(bundle.sections).toEqual(
      PROFILE_SECTION_SLUGS.map((slug) => ({
        slug,
        title: DEFAULT_PROFILE_SECTION_TITLES[slug],
        contentMd: '',
        updatedAt: null,
      })),
    );
  });

  it('upserts sections, preserves or overrides title, and records activity_events', () => {
    const first = service.upsertSection({
      slug: 'identity',
      contentMd: '# About me\nBackend engineer',
      actorId: 'user-web',
      expectedUpdatedAt: null,
    });

    expect(first.slug).toBe('identity');
    expect(first.title).toBe('기본 프로필');
    expect(first.contentMd).toBe('# About me\nBackend engineer');
    expect(first.updatedAt).not.toBeNull();

    const updated = service.upsertSection({
      slug: 'identity',
      title: '내 프로필',
      contentMd: '# About me\nFull-stack engineer',
      actorId: 'claude-code',
      expectedUpdatedAt: first.updatedAt,
    });

    expect(updated.title).toBe('내 프로필');
    expect(updated.contentMd).toBe('# About me\nFull-stack engineer');
    expect(updated.updatedAt).not.toBe(first.updatedAt);

    const bundle = service.getProfileBundle();
    const identitySection = bundle.sections.find((s) => s.slug === 'identity');
    expect(identitySection).toEqual(updated);

    const events = getActivityEvents(db);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      entity_type: 'profile',
      entity_id: 'identity',
      action: 'section_updated',
      actor_id: 'user-web',
    });
    expect(events[1]).toMatchObject({
      entity_type: 'profile',
      entity_id: 'identity',
      action: 'section_updated',
      actor_id: 'claude-code',
    });
  });

  it('throws CONFLICT with current snapshot when expectedUpdatedAt does not match', () => {
    // Expecting a timestamp on an uninitialized section
    try {
      service.upsertSection({
        slug: 'rules',
        contentMd: 'Should fail',
        actorId: 'agent-a',
        expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
      });
      expect.unreachable('Expected CONFLICT error');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.code).toBe('CONFLICT');
      expect(appErr.statusCode).toBe(409);
      expect(appErr.details).toEqual({
        current: {
          slug: 'rules',
          title: '작업 규칙',
          contentMd: '',
          updatedAt: null,
        },
      });
    }

    // Stale expectedUpdatedAt after an update
    const v1 = service.upsertSection({
      slug: 'rules',
      contentMd: 'v1',
      actorId: 'agent-a',
    });
    const v2 = service.upsertSection({
      slug: 'rules',
      contentMd: 'v2',
      actorId: 'agent-b',
      expectedUpdatedAt: v1.updatedAt,
    });

    try {
      service.upsertSection({
        slug: 'rules',
        contentMd: 'stale write',
        actorId: 'agent-a',
        expectedUpdatedAt: v1.updatedAt,
      });
      expect.unreachable('Expected CONFLICT error');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.code).toBe('CONFLICT');
      expect(appErr.statusCode).toBe(409);
      expect(appErr.details).toEqual({ current: v2 });
    }

    // Passing expectedUpdatedAt: null on an already-saved section must also fail with CONFLICT
    try {
      service.upsertSection({
        slug: 'rules',
        contentMd: 'overwrite as new',
        actorId: 'agent-a',
        expectedUpdatedAt: null,
      });
      expect.unreachable('Expected CONFLICT error');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.code).toBe('CONFLICT');
      expect(appErr.statusCode).toBe(409);
      expect(appErr.details).toEqual({ current: v2 });
    }

    // Only the two successful writes should have recorded activity events
    expect(getActivityEvents(db)).toHaveLength(2);
  });

  it('guarantees monotonic updatedAt within the same millisecond using fake timers', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'));

    const first = service.upsertSection({
      slug: 'preferences',
      contentMd: 'v1',
      actorId: 'user-web',
    });
    const second = service.upsertSection({
      slug: 'preferences',
      contentMd: 'v2',
      actorId: 'user-web',
      expectedUpdatedAt: first.updatedAt,
    });

    expect(first.updatedAt).toBe('2026-12-28T12:00:00.000Z');
    expect(second.updatedAt).toBe('2026-12-28T12:00:00.001Z');
  });

  it('rejects invalid slugs, empty titles, and blank actorIds, and trims actorId in events', () => {
    for (const invalidCall of [
      () =>
        service.upsertSection({
          slug: 'unknown_slug' as ProfileSectionSlug,
          contentMd: 'bad',
          actorId: 'user-web',
        }),
      () =>
        service.upsertSection({
          slug: 'identity',
          title: '   ',
          contentMd: 'bad',
          actorId: 'user-web',
        }),
      () =>
        service.upsertSection({
          slug: 'identity',
          contentMd: 'bad',
          actorId: '   ',
        }),
      () =>
        service.pinNote({
          driveFileId: 'note-1',
          actorId: '  ',
        }),
      () =>
        service.unpinNote({
          driveFileId: 'note-1',
          actorId: '',
        }),
      () =>
        service.reorderPins({
          driveFileIds: [],
          actorId: '\t\n',
        }),
    ]) {
      try {
        invalidCall();
        expect.unreachable('Expected VALIDATION_ERROR');
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe('VALIDATION_ERROR');
        expect((err as AppError).statusCode).toBe(400);
      }
    }

    service.upsertSection({
      slug: 'identity',
      contentMd: 'trimmed actor',
      actorId: '  user-web  ',
    });
    expect(getActivityEvents(db)[0]?.actor_id).toBe('user-web');
  });

  it('pins active notes with incrementing sortOrder and handles duplicate pins idempotently', () => {
    seedVaultFile(db, {
      driveFileId: 'note-1',
      path: 'projects/alpha.md',
      name: 'alpha.md',
      contentMd: '# Alpha\nActive project',
      modifiedTime: '2026-12-28T01:00:00.000Z',
    });
    seedVaultFile(db, {
      driveFileId: 'note-2',
      path: 'projects/beta.md',
      name: 'beta.md',
      contentMd: '# Beta\nSecond project',
      modifiedTime: '2026-12-28T02:00:00.000Z',
    });

    const p1 = service.pinNote({ driveFileId: 'note-1', actorId: 'user-web' });
    const p2 = service.pinNote({ driveFileId: 'note-2', actorId: 'user-web' });
    const p1Again = service.pinNote({ driveFileId: 'note-1', actorId: 'user-web' });

    expect(p1).toEqual({
      driveFileId: 'note-1',
      path: 'projects/alpha.md',
      name: 'alpha.md',
      sortOrder: 0,
      modifiedTime: '2026-12-28T01:00:00.000Z',
    });
    expect(p2.sortOrder).toBe(1);
    expect(p1Again).toEqual(p1);

    // Duplicate pin should not add an extra activity event
    const events = getActivityEvents(db);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      entity_type: 'pinned_note',
      entity_id: 'note-1',
      action: 'note_pinned',
    });
    expect(events[1]).toMatchObject({
      entity_type: 'pinned_note',
      entity_id: 'note-2',
      action: 'note_pinned',
    });
  });

  it('rejects pinning missing, non-note, or trashed files with NOT_FOUND', () => {
    seedVaultFile(db, {
      driveFileId: 'img-1',
      path: 'assets/logo.png',
      name: 'logo.png',
      fileKind: 'image',
    });
    seedVaultFile(db, {
      driveFileId: 'note-trashed',
      path: 'archive/old.md',
      name: 'old.md',
      fileKind: 'note',
      trashed: 1,
    });

    for (const badId of ['does-not-exist', 'img-1', 'note-trashed']) {
      try {
        service.pinNote({ driveFileId: badId, actorId: 'user-web' });
        expect.unreachable(`Expected NOT_FOUND for ${badId}`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe('NOT_FOUND');
        expect((err as AppError).statusCode).toBe(404);
      }
    }

    expect(getActivityEvents(db)).toHaveLength(0);
  });

  it('includes or omits pinned note contentMd based on includePinnedContent and filters trashed notes', () => {
    seedVaultFile(db, {
      driveFileId: 'note-1',
      path: 'notes/one.md',
      name: 'one.md',
      contentMd: '# One\nBody text',
    });
    seedVaultFile(db, {
      driveFileId: 'note-2',
      path: 'notes/two.md',
      name: 'two.md',
      contentMd: '# Two\nWill be trashed',
    });

    service.pinNote({ driveFileId: 'note-1', actorId: 'user-web' });
    service.pinNote({ driveFileId: 'note-2', actorId: 'user-web' });

    // Trash note-2 after pinning
    db.raw.prepare('UPDATE vault_files SET trashed = 1 WHERE drive_file_id = ?').run('note-2');

    const withoutContent = service.getProfileBundle();
    expect(withoutContent.pinnedNotes).toHaveLength(1);
    expect(withoutContent.pinnedNotes[0]).toEqual({
      driveFileId: 'note-1',
      path: 'notes/one.md',
      name: 'one.md',
      sortOrder: 0,
      modifiedTime: '2026-12-28T00:00:00.000Z',
    });
    expect(withoutContent.pinnedNotes[0]).not.toHaveProperty('contentMd');

    const withContent = service.getProfileBundle({ includePinnedContent: true });
    expect(withContent.pinnedNotes).toHaveLength(1);
    expect(withContent.pinnedNotes[0]?.contentMd).toBe('# One\nBody text');
  });

  it('reorders pinned notes atomically, handles partial/empty/trashed pins, and rolls back on error', () => {
    seedVaultFile(db, { driveFileId: 'n1', path: 'a.md', name: 'a.md' });
    seedVaultFile(db, { driveFileId: 'n2', path: 'b.md', name: 'b.md' });
    seedVaultFile(db, { driveFileId: 'n3', path: 'c.md', name: 'c.md' });
    seedVaultFile(db, { driveFileId: 'n4', path: 'd.md', name: 'd.md' });

    service.pinNote({ driveFileId: 'n1', actorId: 'user-web' });
    service.pinNote({ driveFileId: 'n2', actorId: 'user-web' });
    service.pinNote({ driveFileId: 'n3', actorId: 'user-web' });
    service.pinNote({ driveFileId: 'n4', actorId: 'user-web' });

    // Trash n2 after pinning so active pins are [n1, n3, n4] and inactive pin is [n2]
    db.raw.prepare('UPDATE vault_files SET trashed = 1 WHERE drive_file_id = ?').run('n2');

    // Full active reorder places active pins at 0..2 and pushes trashed pin n2 behind them
    const reordered = service.reorderPins({
      driveFileIds: ['n4', 'n1', 'n3'],
      actorId: '  user-web  ',
    });
    expect(reordered.map((item) => ({ id: item.driveFileId, order: item.sortOrder }))).toEqual([
      { id: 'n4', order: 0 },
      { id: 'n1', order: 1 },
      { id: 'n3', order: 2 },
    ]);

    const rawOrders = db.raw
      .prepare('SELECT drive_file_id, sort_order FROM pinned_notes ORDER BY sort_order ASC')
      .all() as Array<{ drive_file_id: string; sort_order: number }>;
    expect(rawOrders).toEqual([
      { drive_file_id: 'n4', sort_order: 0 },
      { drive_file_id: 'n1', sort_order: 1 },
      { drive_file_id: 'n3', sort_order: 2 },
      { drive_file_id: 'n2', sort_order: 3 },
    ]);

    // Partial list moves specified IDs first and preserves remaining active pin order
    const partial = service.reorderPins({
      driveFileIds: ['n3'],
      actorId: 'user-web',
    });
    expect(partial.map((item) => ({ id: item.driveFileId, order: item.sortOrder }))).toEqual([
      { id: 'n3', order: 0 },
      { id: 'n4', order: 1 },
      { id: 'n1', order: 2 },
    ]);

    // Empty list keeps active order intact while recording reorder event
    const emptyReorder = service.reorderPins({
      driveFileIds: [],
      actorId: 'user-web',
    });
    expect(emptyReorder.map((item) => item.driveFileId)).toEqual(['n3', 'n4', 'n1']);

    const eventsBeforeError = getActivityEvents(db);
    expect(eventsBeforeError[eventsBeforeError.length - 1]).toMatchObject({
      entity_type: 'pinned_note',
      entity_id: 'pinned_notes',
      action: 'pins_reordered',
      actor_id: 'user-web',
    });

    // Unregistered ID, inactive (trashed) ID, and duplicate ID all fail with VALIDATION_ERROR
    for (const invalidIds of [
      ['n1', 'unregistered-id'],
      ['n1', 'n2'],
      ['n1', 'n1'],
    ]) {
      try {
        service.reorderPins({
          driveFileIds: invalidIds,
          actorId: 'user-web',
        });
        expect.unreachable(`Expected VALIDATION_ERROR for ${invalidIds.join(',')}`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe('VALIDATION_ERROR');
        expect((err as AppError).statusCode).toBe(400);
      }
    }

    // Order and activity events remain unchanged after failed attempts
    expect(service.getProfileBundle().pinnedNotes.map((item) => item.driveFileId)).toEqual([
      'n3',
      'n4',
      'n1',
    ]);
    expect(getActivityEvents(db)).toHaveLength(eventsBeforeError.length);
  });

  it('unpins notes, records pinned_note activity event with path, and throws NOT_FOUND for missing pins', () => {
    seedVaultFile(db, { driveFileId: 'n1', path: 'projects/a.md', name: 'a.md' });
    service.pinNote({ driveFileId: 'n1', actorId: 'user-web' });

    service.unpinNote({ driveFileId: 'n1', actorId: '  user-web  ' });
    expect(service.getProfileBundle().pinnedNotes).toEqual([]);

    const events = getActivityEvents(db);
    expect(events[events.length - 1]).toMatchObject({
      entity_type: 'pinned_note',
      entity_id: 'n1',
      action: 'note_unpinned',
      actor_id: 'user-web',
      summary: "Unpinned note 'projects/a.md'",
    });

    try {
      service.unpinNote({ driveFileId: 'n1', actorId: 'user-web' });
      expect.unreachable('Expected NOT_FOUND');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('NOT_FOUND');
      expect((err as AppError).statusCode).toBe(404);
    }
  });
});
