import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '@my-context/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type DatabaseHandle, openDatabase } from '../src/modules/storage/db.js';
import {
  AssetCache,
  DRIVE_SHORTCUT_MIME,
  type FakeDriveGateway,
  PerNoteMutex,
  type VaultService,
  classifyAssetMime,
  createFakeDriveGateway,
  createHttpDriveGateway,
  createVaultService,
  normalizeVaultPath,
  parseMarkdownMeta,
} from '../src/modules/vault/index.js';

function expectAppErrorCode(fn: () => unknown, expectedCode: string): AppError {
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

async function expectAsyncAppErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: string,
): Promise<AppError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appErr = err as AppError;
    expect(appErr.code).toBe(expectedCode);
    return appErr;
  }
  throw new Error(`Expected AppError(${expectedCode}) to be thrown`);
}

describe('vault utilities', () => {
  it('normalizes vault paths to NFC POSIX and rejects traversal or null bytes', () => {
    const nfdPath = '/프로젝트//회의록.md/'.normalize('NFD');
    const normalized = normalizeVaultPath(nfdPath);
    expect(normalized).toBe('프로젝트/회의록.md'.normalize('NFC'));
    expect(normalizeVaultPath('a\\b\\c.md')).toBe('a/b/c.md');
    expect(normalizeVaultPath('/')).toBe('');

    expectAppErrorCode(() => normalizeVaultPath('../secret.md'), 'VALIDATION_ERROR');
    expectAppErrorCode(() => normalizeVaultPath('projects/../secret.md'), 'VALIDATION_ERROR');
    expectAppErrorCode(() => normalizeVaultPath('./note.md'), 'VALIDATION_ERROR');
    expectAppErrorCode(() => normalizeVaultPath('bad\0path.md'), 'VALIDATION_ERROR');
  });

  it('parses frontmatter, inline tags, and wikilinks while ignoring code blocks', () => {
    const content = [
      '---',
      'title: 프로젝트 계획',
      'status: active',
      'tags:',
      '  - 기획',
      '  - roadmap',
      '---',
      '',
      '# 제목',
      '본문에서 #개발/백엔드 태그와 [[설계문서|설계]] 링크를 참조합니다.',
      '첨부 이미지 ![[diagram.png]] 와 PDF ![[spec.pdf]].',
      '',
      '```markdown',
      '코드블록 안의 #ignored_tag 와 [[ignored_link]] 는 무시됩니다.',
      '```',
      '인라인 코드 `#also_ignored` 와 `[[not_a_link]]`.',
    ].join('\n');

    const parsed = parseMarkdownMeta(content);
    expect(parsed.frontmatter.title).toBe('프로젝트 계획');
    expect(parsed.frontmatter.status).toBe('active');
    expect(parsed.tags).toEqual(['기획', 'roadmap', '개발/백엔드']);
    expect(parsed.links).toEqual([
      { raw: '[[설계문서|설계]]', target: '설계문서', alias: '설계', embed: false },
      { raw: '![[diagram.png]]', target: 'diagram.png', embed: true },
      { raw: '![[spec.pdf]]', target: 'spec.pdf', embed: true },
    ]);
  });

  it('serializes per-note mutex tasks and removes idle keys', async () => {
    const mutex = new PerNoteMutex();
    const order: string[] = [];

    const p1 = mutex.runExclusive('note-1', async () => {
      order.push('start-1');
      await new Promise((r) => setTimeout(r, 25));
      order.push('end-1');
      return 1;
    });

    const p2 = mutex.runExclusive('note-1', async () => {
      order.push('start-2');
      order.push('end-2');
      return 2;
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect([r1, r2]).toEqual([1, 2]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
    expect(mutex.activeCount).toBe(0);
  });

  it('releases per-note mutex lock when a task throws and allows subsequent tasks', async () => {
    const mutex = new PerNoteMutex();

    const failing = mutex.runExclusive('note-err', async () => {
      await new Promise((r) => setTimeout(r, 10));
      throw new Error('boom');
    });

    const succeeding = mutex.runExclusive('note-err', async () => 'recovered');

    await expect(failing).rejects.toThrow('boom');
    await expect(succeeding).resolves.toBe('recovered');
    expect(mutex.activeCount).toBe(0);
  });

  it('deduplicates in-flight downloads and evicts oldest files over maxBytes in AssetCache', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'my-context-asset-cache-'));
    try {
      const cache = new AssetCache({ cacheDir: tmpDir, maxBytes: 10 });
      let fetchCalls = 0;

      const fetcher = async () => {
        fetchCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return new Uint8Array([1, 2, 3, 4, 5, 6]); // 6 bytes
      };

      const [resA, resB] = await Promise.all([
        cache.getOrFetch({ fileId: 'file-1', md5Checksum: 'md5-a', fetcher }),
        cache.getOrFetch({ fileId: 'file-1', md5Checksum: 'md5-a', fetcher }),
      ]);

      expect(fetchCalls).toBe(1);
      expect(resA.filePath).toBe(resB.filePath);
      expect(existsSync(resA.filePath)).toBe(true);

      // Wait briefly so mtimeMs differs, then write another 6-byte file (total 12 > maxBytes 10)
      await new Promise((r) => setTimeout(r, 15));
      const resC = await cache.getOrFetch({
        fileId: 'file-2',
        md5Checksum: 'md5-b',
        fetcher: async () => new Uint8Array([7, 8, 9, 10, 11, 12]),
      });

      expect(existsSync(resC.filePath)).toBe(true);
      expect(existsSync(resA.filePath)).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces Shared Drive rejection and Shortcut filtering in HttpDriveGateway', async () => {
    const sharedDriveGateway = createHttpDriveGateway({
      getAccessToken: async () => 'test-token',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            id: 'f-shared',
            name: 'shared.md',
            mimeType: 'text/markdown',
            parents: ['root'],
            driveId: 'shared-drive-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    await expectAsyncAppErrorCode(() => sharedDriveGateway.getFileMeta('f-shared'), 'FORBIDDEN');

    const shortcutGateway = createHttpDriveGateway({
      getAccessToken: async () => 'test-token',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            files: [
              {
                id: 'sc-1',
                name: 'link-to-note',
                mimeType: DRIVE_SHORTCUT_MIME,
                parents: ['root'],
              },
              {
                id: 'n-1',
                name: 'real.md',
                mimeType: 'text/markdown',
                parents: ['root'],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const page = await shortcutGateway.listChildren('root');
    expect(page.files).toHaveLength(1);
    expect(page.files[0]?.id).toBe('n-1');
  });
});

describe('vault service', () => {
  let db: DatabaseHandle;
  let drive: FakeDriveGateway;
  let cacheDir: string;
  let rootId: string;
  let service: VaultService;

  beforeEach(() => {
    db = openDatabase(':memory:');
    drive = createFakeDriveGateway();
    cacheDir = mkdtempSync(join(tmpdir(), 'my-context-vault-test-'));
    const root = drive.seedFolder({ id: 'vault-root', name: 'ObsidianVault' });
    rootId = root.id;
    service = createVaultService({
      db,
      drive,
      cacheDir,
      rootFolderId: rootId,
    });
  });

  afterEach(() => {
    db.close();
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('performs full sync, excludes shortcuts, rejects shared drives, and trashes missing files', async () => {
    const projects = drive.seedFolder({ id: 'fld-proj', name: 'projects', parentId: rootId });
    drive.seedFile({
      id: 'note-1',
      name: 'alpha.md',
      parentId: projects.id,
      contentMd: '# Alpha\n#project\nHello world',
    });
    drive.seedFile({
      id: 'shortcut-1',
      name: 'shortcut-note',
      parentId: rootId,
      mimeType: DRIVE_SHORTCUT_MIME,
      contentMd: '',
    });
    drive.seedFile({
      id: 'img-1',
      name: 'arch.png',
      parentId: rootId,
      mimeType: 'image/png',
      contentBytes: new Uint8Array([137, 80, 78, 71]),
    });

    const firstSync = await service.triggerSync();
    expect(firstSync.mode).toBe('full');
    expect(firstSync.syncedCount).toBe(3);

    const status = service.getSyncStatus();
    expect(status.rootFolderId).toBe(rootId);
    expect(status.counts).toEqual({ total: 3, notes: 1, folders: 1, assets: 1 });

    const tree = service.getTree();
    expect(tree.map((n) => n.name)).toEqual(['projects', 'arch.png']);
    expect(tree[0]?.children?.map((n) => n.path)).toEqual(['projects/alpha.md']);

    // Delete file externally and force full sync -> should mark trashed
    drive.deleteFile('note-1');
    const secondSync = await service.triggerSync({ full: true });
    expect(secondSync.mode).toBe('full');
    expect(secondSync.trashedCount).toBe(1);
    expect(service.listNotes()).toHaveLength(0);

    // Seed Shared Drive file inside root -> full sync must reject with FORBIDDEN
    drive.seedFile({
      id: 'shared-1',
      name: 'shared.md',
      parentId: rootId,
      contentMd: 'shared',
      driveId: 'shared-drive-xyz',
    });
    await expectAsyncAppErrorCode(() => service.triggerSync({ full: true }), 'FORBIDDEN');
  });

  it('handles incremental sync: folder move-in backfill, rename path recalculation, and move-out/trash deactivation', async () => {
    const folderA = drive.seedFolder({ id: 'fld-a', name: 'work', parentId: rootId });
    drive.seedFile({
      id: 'note-a',
      name: 'todo.md',
      parentId: folderA.id,
      contentMd: '# Work Todo',
    });

    // External folder outside root with nested children
    const outsideParent = drive.seedFolder({ id: 'outside-root', name: 'Outside' });
    const movingFolder = drive.seedFolder({
      id: 'fld-in',
      name: 'imported',
      parentId: outsideParent.id,
    });
    const nestedSub = drive.seedFolder({
      id: 'fld-in-sub',
      name: 'sub',
      parentId: movingFolder.id,
    });
    drive.seedFile({
      id: 'note-in',
      name: 'deep.md',
      parentId: nestedSub.id,
      contentMd: '# Deep Imported Note',
    });

    await service.triggerSync();
    expect(service.listNotes().map((n) => n.path)).toEqual(['work/todo.md']);

    // 1. Move-in folder into root (Drive only emits change for movingFolder, not children)
    drive.moveFile(movingFolder.id, rootId);
    const incMoveIn = await service.triggerSync();
    expect(incMoveIn.mode).toBe('incremental');
    expect(service.readNote({ path: 'imported/sub/deep.md' }).driveFileId).toBe('note-in');

    // 2. Rename folder -> recalculates descendant NFC paths
    drive.renameFile(movingFolder.id, '가져온문서'.normalize('NFD'));
    await service.triggerSync();
    expect(service.readNote({ path: '가져온문서/sub/deep.md' }).driveFileId).toBe('note-in');
    expectAppErrorCode(() => service.readNote({ path: 'imported/sub/deep.md' }), 'NOT_FOUND');

    // 3. Move-out folder -> deactivates folder and all descendants
    drive.moveFile(movingFolder.id, outsideParent.id);
    const incMoveOut = await service.triggerSync();
    expect(incMoveOut.trashedCount).toBeGreaterThanOrEqual(3);
    expectAppErrorCode(() => service.readNote({ path: '가져온문서/sub/deep.md' }), 'NOT_FOUND');

    // 4. Trash remaining folder -> deactivates folder and child note
    drive.trashFile(folderA.id);
    const incTrash = await service.triggerSync();
    expect(incTrash.trashedCount).toBeGreaterThanOrEqual(2);
    expect(service.listNotes()).toHaveLength(0);
  });

  it('allows duplicate-name files with NFD/NFC normalization and returns AMBIGUOUS_PATH with candidates', async () => {
    const nfdName = '회의록.md'.normalize('NFD');
    const nfcName = '회의록.md'.normalize('NFC');

    drive.seedFile({
      id: 'dup-1',
      name: nfdName,
      parentId: rootId,
      contentMd: '# 회의록 1',
    });
    drive.seedFile({
      id: 'dup-2',
      name: nfcName,
      parentId: rootId,
      contentMd: '# 회의록 2',
    });

    await service.triggerSync();

    const err = expectAppErrorCode(() => service.readNote({ path: nfdName }), 'AMBIGUOUS_PATH');
    const candidates = err.details?.candidates as Array<{ driveFileId: string; path: string }>;
    expect(candidates).toHaveLength(2);
    expect(candidates.map((c) => c.driveFileId).sort()).toEqual(['dup-1', 'dup-2']);
    expect(candidates.every((c) => c.path === nfcName)).toBe(true);

    // Direct lookup by driveFileId works unambiguously
    expect(service.readNote({ driveFileId: 'dup-1' }).contentMd).toBe('# 회의록 1');
    expect(service.readNote({ driveFileId: 'dup-2' }).contentMd).toBe('# 회의록 2');
  });

  it('supports FTS5 search in Korean and English with folder/tag filters and resolves wikilinks', async () => {
    const devFolder = drive.seedFolder({ id: 'fld-dev', name: 'dev', parentId: rootId });
    const lifeFolder = drive.seedFolder({ id: 'fld-life', name: 'life', parentId: rootId });

    drive.seedFile({
      id: 'note-arch',
      name: 'architecture.md',
      parentId: devFolder.id,
      contentMd: [
        '---',
        'tags: [backend, sqlite]',
        '---',
        '# 시스템 아키텍처',
        'SQLite FTS5 검색과 [[roadmap|로드맵]] 그리고 ![[diagram.png]] 와 ![[guide.pdf]] 를 포함합니다.',
        '없는 링크 [[missing-note]] 도 있습니다.',
      ].join('\n'),
    });
    drive.seedFile({
      id: 'note-roadmap',
      name: 'roadmap.md',
      parentId: devFolder.id,
      contentMd: '# Roadmap\n#backend\nMilestone planning for search engine.',
    });
    drive.seedFile({
      id: 'note-diary',
      name: 'diary.md',
      parentId: lifeFolder.id,
      contentMd: '# 일기\n#personal\n오늘은 검색 기능을 테스트했다.',
    });
    drive.seedFile({
      id: 'asset-img',
      name: 'diagram.png',
      parentId: devFolder.id,
      mimeType: 'image/png',
      contentBytes: new Uint8Array([1, 2, 3]),
    });
    drive.seedFile({
      id: 'asset-pdf',
      name: 'guide.pdf',
      parentId: devFolder.id,
      mimeType: 'application/pdf',
      contentBytes: new Uint8Array([37, 80, 68, 70]),
    });

    await service.triggerSync();

    // Korean search
    const koResults = service.searchNotes({ query: '검색' });
    expect(koResults.length).toBe(2);

    // Folder filter
    const devOnly = service.searchNotes({ query: '검색', folder: 'dev' });
    expect(devOnly.map((r) => r.driveFileId)).toEqual(['note-arch']);

    // Tag filter + English search
    const backendResults = service.searchNotes({ query: 'FTS5', tag: 'sqlite' });
    expect(backendResults.map((r) => r.driveFileId)).toEqual(['note-arch']);
    expect(backendResults[0]?.snippet).toContain('FTS5');

    // FTS5 special characters do not break query
    const specialCharResults = service.searchNotes({ query: 'FTS5 "OR" -NOT (test)' });
    expect(Array.isArray(specialCharResults)).toBe(true);

    // Wikilink resolution
    const detail = service.readNote({ driveFileId: 'note-arch' });
    const byTarget = new Map(detail.resolvedLinks.map((l) => [l.target, l]));
    expect(byTarget.get('roadmap')).toMatchObject({
      status: 'resolved',
      driveFileId: 'note-roadmap',
      path: 'dev/roadmap.md',
      fileKind: 'note',
      alias: '로드맵',
    });
    expect(byTarget.get('diagram.png')).toMatchObject({
      status: 'resolved',
      driveFileId: 'asset-img',
      fileKind: 'image',
      embed: true,
    });
    expect(byTarget.get('guide.pdf')).toMatchObject({
      status: 'resolved',
      driveFileId: 'asset-pdf',
      fileKind: 'pdf',
      embed: true,
    });
    expect(byTarget.get('missing-note')).toMatchObject({
      status: 'unresolved',
      driveFileId: null,
    });
  });

  it('creates notes with auto folder creation and logs activity events', async () => {
    await service.triggerSync();

    const created = await service.createNote({
      path: 'projects/2026/메모.md'.normalize('NFD'),
      contentMd: '# 새 노트\n#created\n내용입니다.',
      actorId: 'agent-codex',
    });

    expect(created.path).toBe('projects/2026/메모.md'.normalize('NFC'));
    expect(created.tags).toEqual(['created']);
    expect(service.searchNotes({ query: '내용입니다' })).toHaveLength(1);

    // Duplicate path rejected with CONFLICT
    await expectAsyncAppErrorCode(
      () =>
        service.createNote({
          path: 'projects/2026/메모.md',
          contentMd: 'dup',
          actorId: 'agent-codex',
        }),
      'CONFLICT',
    );

    // Non-.md path rejected
    await expectAsyncAppErrorCode(
      () =>
        service.createNote({
          path: 'projects/2026/file.txt',
          contentMd: 'nope',
          actorId: 'agent-codex',
        }),
      'VALIDATION_ERROR',
    );

    const events = db.raw
      .prepare(
        "SELECT entity_type, entity_id, action, actor_id FROM activity_events WHERE entity_type = 'vault_file'",
      )
      .all() as Array<{ entity_type: string; entity_id: string; action: string; actor_id: string }>;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      entity_type: 'vault_file',
      entity_id: created.driveFileId,
      action: 'created',
      actor_id: 'agent-codex',
    });
  });

  it('handles updateNote write-through, per-note mutex serialization, external conflict, 0-byte null md5, and root escape', async () => {
    drive.seedFile({
      id: 'note-w1',
      name: 'shared.md',
      parentId: rootId,
      contentMd: 'v1 content',
    });
    drive.seedFile({
      id: 'note-empty',
      name: 'empty.md',
      parentId: rootId,
      contentMd: '',
      md5Checksum: null,
    });

    await service.triggerSync();

    // 1. 0-byte empty note with null md5Checksum updates cleanly
    const emptyNote = service.readNote({ driveFileId: 'note-empty' });
    const updatedEmpty = await service.updateNote({
      driveFileId: 'note-empty',
      contentMd: 'now has content',
      expectedRevision: emptyNote.revision,
      actorId: 'agent-a',
    });
    expect(updatedEmpty.contentMd).toBe('now has content');
    expect(updatedEmpty.revision).not.toBe(emptyNote.revision);

    // 2. Concurrent updateNote calls serialized by PerNoteMutex: first succeeds, second gets CONFLICT
    const initial = service.readNote({ driveFileId: 'note-w1' });
    drive.onBeforeUpdate = async () => {
      await new Promise((r) => setTimeout(r, 30));
    };

    const [firstResult, secondResult] = await Promise.allSettled([
      service.updateNote({
        driveFileId: 'note-w1',
        contentMd: 'v2 from agent-1',
        expectedRevision: initial.revision,
        actorId: 'agent-1',
      }),
      service.updateNote({
        driveFileId: 'note-w1',
        contentMd: 'v2 from agent-2',
        expectedRevision: initial.revision,
        actorId: 'agent-2',
      }),
    ]);
    drive.onBeforeUpdate = null;

    expect(firstResult.status).toBe('fulfilled');
    expect(secondResult.status).toBe('rejected');
    if (secondResult.status === 'rejected') {
      expect(secondResult.reason).toBeInstanceOf(AppError);
      const conflictErr = secondResult.reason as AppError;
      expect(conflictErr.code).toBe('CONFLICT');
      const snapshot = conflictErr.details?.latestSnapshot as { contentMd: string };
      expect(snapshot.contentMd).toBe('v2 from agent-1');
    }

    // 3. External Obsidian edit before updateNote -> CONFLICT with refreshed latestSnapshot
    const beforeExternal = service.readNote({ driveFileId: 'note-w1' });
    drive.externalUpdateFile('note-w1', { contentMd: 'edited externally in Obsidian' });

    const extConflict = await expectAsyncAppErrorCode(
      () =>
        service.updateNote({
          driveFileId: 'note-w1',
          contentMd: 'stale agent write',
          expectedRevision: beforeExternal.revision,
          actorId: 'agent-1',
        }),
      'CONFLICT',
    );
    const latestSnapshot = extConflict.details?.latestSnapshot as {
      contentMd: string;
      revision: string;
    };
    expect(latestSnapshot.contentMd).toBe('edited externally in Obsidian');
    expect(extConflict.details?.expectedRevision).toBe(beforeExternal.revision);
    expect(extConflict.details?.currentRevision).toBe(latestSnapshot.revision);
    // Local cache should also have been refreshed on conflict
    expect(service.readNote({ driveFileId: 'note-w1' }).contentMd).toBe(
      'edited externally in Obsidian',
    );

    // 4. Root escape on Drive -> FORBIDDEN
    const outside = drive.seedFolder({ id: 'outside-2', name: 'Outside2' });
    drive.moveFile('note-w1', outside.id);
    await expectAsyncAppErrorCode(
      () =>
        service.updateNote({
          driveFileId: 'note-w1',
          contentMd: 'should fail',
          expectedRevision: latestSnapshot.revision,
          actorId: 'agent-1',
        }),
      'FORBIDDEN',
    );
  });

  it('serves on-demand cached assets with IDOR protection, md5 invalidation, and MIME inline policy', async () => {
    const outside = drive.seedFolder({ id: 'outside-assets', name: 'OutsideAssets' });
    drive.seedFile({
      id: 'outside-secret',
      name: 'secret.png',
      parentId: outside.id,
      mimeType: 'image/png',
      contentBytes: new Uint8Array([9, 9, 9]),
    });

    drive.seedFile({
      id: 'asset-png',
      name: 'photo.png',
      parentId: rootId,
      mimeType: 'image/png',
      contentBytes: new Uint8Array([1, 2, 3, 4]),
    });
    drive.seedFile({
      id: 'asset-pdf',
      name: 'manual.pdf',
      parentId: rootId,
      mimeType: 'application/pdf',
      contentBytes: new Uint8Array([37, 80, 68, 70]),
    });
    drive.seedFile({
      id: 'asset-svg',
      name: 'vector.svg',
      parentId: rootId,
      mimeType: 'image/svg+xml',
      contentBytes: new TextEncoder().encode('<svg><script>alert(1)</script></svg>'),
    });

    await service.triggerSync();

    // IDOR: file exists on Drive outside vault -> NOT_FOUND
    await expectAsyncAppErrorCode(
      () => service.getAsset({ driveFileId: 'outside-secret' }),
      'NOT_FOUND',
    );

    // First fetch -> cache miss
    const png1 = await service.getAsset({ driveFileId: 'asset-png' });
    expect(png1.cacheHit).toBe(false);
    expect(png1.inlineAllowed).toBe(true);
    expect(drive.downloadBytesCalls).toBe(1);
    expect(new Uint8Array(readFileSync(png1.cachePath))).toEqual(new Uint8Array([1, 2, 3, 4]));

    // Second fetch -> cache hit (no extra Drive download)
    const png2 = await service.getAsset({ driveFileId: 'asset-png' });
    expect(png2.cacheHit).toBe(true);
    expect(drive.downloadBytesCalls).toBe(1);

    // External update changes md5Checksum -> incremental sync -> cache miss with new content
    drive.externalUpdateFile('asset-png', { contentBytes: new Uint8Array([5, 6, 7, 8, 9]) });
    await service.triggerSync();
    const png3 = await service.getAsset({ driveFileId: 'asset-png' });
    expect(png3.cacheHit).toBe(false);
    expect(png3.etag).not.toBe(png1.etag);
    expect(drive.downloadBytesCalls).toBe(2);
    expect(new Uint8Array(readFileSync(png3.cachePath))).toEqual(new Uint8Array([5, 6, 7, 8, 9]));

    // PDF inline allowed, SVG inline blocked
    const pdf = await service.getAsset({ driveFileId: 'asset-pdf' });
    expect(pdf.inlineAllowed).toBe(true);

    const svg = await service.getAsset({ driveFileId: 'asset-svg' });
    expect(svg.inlineAllowed).toBe(false);

    // Direct MIME classifier checks
    expect(classifyAssetMime('image/jpeg', 'pic.jpg').inlineAllowed).toBe(true);
    expect(classifyAssetMime('image/webp', 'pic.webp').inlineAllowed).toBe(true);
    expect(classifyAssetMime('image/gif', 'anim.gif').inlineAllowed).toBe(true);
    expect(classifyAssetMime('text/html', 'page.html').inlineAllowed).toBe(false);
    expect(classifyAssetMime('image/png', 'tricky.svg').inlineAllowed).toBe(false);

    // Google Workspace native file cannot be fetched as binary asset
    drive.seedFile({
      id: 'gdoc-1',
      name: 'NativeDoc',
      parentId: rootId,
      mimeType: 'application/vnd.google-apps.document',
      contentMd: '',
      recordChange: true,
    });
    await service.triggerSync();
    await expectAsyncAppErrorCode(
      () => service.getAsset({ driveFileId: 'gdoc-1' }),
      'VALIDATION_ERROR',
    );
  });

  it('serializes concurrent createNote and triggerSync calls and rejects non-note rename on updateNote', async () => {
    drive.seedFile({
      id: 'note-dot',
      name: 'v1.2.md',
      parentId: drive.seedFolder({ id: 'fld-docs', name: 'docs', parentId: rootId }).id,
      contentMd: '# Version 1.2',
    });
    drive.seedFile({
      id: 'note-ref',
      name: 'index.md',
      parentId: rootId,
      contentMd: 'See [[docs/v1.2]] for details.',
    });

    // 1. Concurrent triggerSync calls serialize cleanly (first full, second incremental)
    const [sync1, sync2] = await Promise.all([service.triggerSync(), service.triggerSync()]);
    expect(sync1.mode).toBe('full');
    expect(sync2.mode).toBe('incremental');

    // Dotted filename wikilink resolves properly
    const indexNote = service.readNote({ driveFileId: 'note-ref' });
    expect(indexNote.resolvedLinks[0]).toMatchObject({
      status: 'resolved',
      driveFileId: 'note-dot',
      path: 'docs/v1.2.md',
    });

    // 2. Concurrent createNote on the same path: first succeeds, second gets CONFLICT
    const [create1, create2] = await Promise.allSettled([
      service.createNote({
        path: 'race/same.md',
        contentMd: '# First',
        actorId: 'agent-1',
      }),
      service.createNote({
        path: 'race/same.md',
        contentMd: '# Second',
        actorId: 'agent-2',
      }),
    ]);
    const fulfilledCreates = [create1, create2].filter((r) => r.status === 'fulfilled');
    const rejectedCreates = [create1, create2].filter((r) => r.status === 'rejected');
    expect(fulfilledCreates).toHaveLength(1);
    expect(rejectedCreates).toHaveLength(1);
    if (rejectedCreates[0]?.status === 'rejected') {
      expect(rejectedCreates[0].reason).toBeInstanceOf(AppError);
      expect((rejectedCreates[0].reason as AppError).code).toBe('CONFLICT');
    }

    // 3. External rename to .txt (non-note) -> updateNote rejects with VALIDATION_ERROR
    const beforeRename = service.readNote({ driveFileId: 'note-dot' });
    drive.externalUpdateFile('note-dot', { name: 'v1.2.txt', mimeType: 'text/plain' });
    await expectAsyncAppErrorCode(
      () =>
        service.updateNote({
          driveFileId: 'note-dot',
          contentMd: '# Should fail',
          expectedRevision: beforeRename.revision,
          actorId: 'agent-1',
        }),
      'VALIDATION_ERROR',
    );
  });
});
