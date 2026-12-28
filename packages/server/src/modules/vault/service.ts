import { AppError, type VaultFileKind } from '@my-context/shared';
import type { DatabaseHandle } from '../storage/db.js';
import { AssetCache, classifyAssetMime } from './asset-cache.js';
import {
  DRIVE_FOLDER_MIME,
  DRIVE_GOOGLE_APPS_PREFIX,
  DRIVE_SHORTCUT_MIME,
  type DriveFileMeta,
  type DriveGateway,
} from './drive-gateway.js';
import { PerNoteMutex } from './note-lock.js';
import { type VaultWikiLink, normalizeVaultPath, parseMarkdownMeta } from './wikilink.js';

const SYNC_KEY_ROOT_FOLDER_ID = 'drive_root_folder_id';
const SYNC_KEY_START_PAGE_TOKEN = 'drive_start_page_token';
const SYNC_KEY_LAST_SYNC_AT = 'last_sync_at';
const SYNC_KEY_LAST_SYNC_MODE = 'last_sync_mode';

const MAX_PARENT_DEPTH = 64;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

export function formatRevision(headRevisionId: string | null, md5Checksum: string | null): string {
  return `v1:${headRevisionId ?? ''}:${md5Checksum ?? ''}`;
}

export function classifyFileKind(mimeType: string, name: string): VaultFileKind {
  if (mimeType === DRIVE_FOLDER_MIME) {
    return 'folder';
  }
  if (mimeType.startsWith(DRIVE_GOOGLE_APPS_PREFIX)) {
    return 'other';
  }
  const lowerName = name.toLowerCase();
  if (lowerName.endsWith('.md') || mimeType === 'text/markdown' || mimeType === 'text/x-markdown') {
    return 'note';
  }
  if (mimeType.startsWith('image/')) {
    return 'image';
  }
  if (mimeType === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return 'pdf';
  }
  return 'other';
}

function escapeLikePattern(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function buildSafeFtsQuery(rawQuery: string): string | null {
  const normalized = rawQuery.normalize('NFC').trim();
  if (normalized === '') {
    throw new AppError('VALIDATION_ERROR', 'Search query must not be empty');
  }
  const terms = normalized
    .split(/\s+/)
    .map((term) => term.replace(/"/g, '').trim())
    .filter((term) => /[\p{L}\p{N}]/u.test(term));

  if (terms.length === 0) {
    return null;
  }
  return terms.map((term) => `"${term}"*`).join(' AND ');
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface VaultFileRow {
  drive_file_id: string;
  parent_drive_id: string | null;
  is_folder: number;
  path: string;
  name: string;
  mime_type: string;
  file_kind: VaultFileKind;
  size_bytes: number;
  md5_checksum: string | null;
  head_revision_id: string | null;
  modified_time: string | null;
  trashed: number;
  content_md: string | null;
  frontmatter_json: string | null;
  tags_json: string | null;
  links_json: string | null;
  synced_at: string;
}

interface SearchNoteRow {
  drive_file_id: string;
  path: string;
  name: string;
  tags_json: string | null;
  modified_time: string | null;
  head_revision_id: string | null;
  md5_checksum: string | null;
  score: number;
  snippet: string;
}

export interface VaultSyncStatus {
  rootFolderId: string | null;
  startPageToken: string | null;
  lastSyncAt: string | null;
  lastSyncMode: 'full' | 'incremental' | null;
  counts: {
    total: number;
    notes: number;
    folders: number;
    assets: number;
  };
}

export interface TriggerSyncOptions {
  full?: boolean;
  rootFolderId?: string;
}

export interface VaultSyncResult {
  mode: 'full' | 'incremental';
  syncedCount: number;
  trashedCount: number;
  startPageToken: string;
  syncedAt: string;
}

export interface VaultTreeNode {
  driveFileId: string;
  parentDriveId: string | null;
  name: string;
  path: string;
  isFolder: boolean;
  fileKind: VaultFileKind;
  mimeType: string;
  sizeBytes: number;
  modifiedTime: string | null;
  children?: VaultTreeNode[];
}

export interface ListNotesOptions {
  folder?: string;
  updatedSince?: string;
  limit?: number;
}

export interface VaultNoteSummary {
  driveFileId: string;
  path: string;
  name: string;
  tags: string[];
  sizeBytes: number;
  modifiedTime: string | null;
  revision: string;
}

export interface SearchNotesOptions {
  query: string;
  folder?: string;
  tag?: string;
  limit?: number;
}

export interface VaultNoteSearchResult {
  driveFileId: string;
  path: string;
  name: string;
  tags: string[];
  modifiedTime: string | null;
  revision: string;
  score: number;
  snippet: string;
}

export interface ResolvedWikiLink {
  raw: string;
  target: string;
  embed: boolean;
  alias?: string;
  heading?: string;
  status: 'resolved' | 'ambiguous' | 'unresolved';
  driveFileId: string | null;
  path: string | null;
  fileKind: VaultFileKind | null;
  candidates?: Array<{
    driveFileId: string;
    path: string;
    fileKind: VaultFileKind;
  }>;
}

export interface VaultNoteDetail {
  driveFileId: string;
  parentDriveId: string | null;
  path: string;
  name: string;
  contentMd: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  links: VaultWikiLink[];
  resolvedLinks: ResolvedWikiLink[];
  sizeBytes: number;
  modifiedTime: string | null;
  revision: string;
}

export interface ReadNoteInput {
  path?: string;
  driveFileId?: string;
}

export interface GetAssetInput {
  driveFileId: string;
}

export interface VaultAssetResult {
  driveFileId: string;
  name: string;
  path: string;
  mimeType: string;
  fileKind: VaultFileKind;
  sizeBytes: number;
  cachePath: string;
  etag: string;
  inlineAllowed: boolean;
  cacheHit: boolean;
}

export interface CreateNoteInput {
  path: string;
  contentMd: string;
  actorId: string;
}

export interface UpdateNoteInput {
  path?: string;
  driveFileId?: string;
  contentMd: string;
  expectedRevision: string;
  actorId: string;
}

export interface CreateVaultServiceOptions {
  db: DatabaseHandle;
  drive: DriveGateway;
  cacheDir: string;
  rootFolderId?: string;
  maxAssetCacheBytes?: number;
}

export interface VaultService {
  setRootFolderId(folderId: string): void;
  getSyncStatus(): VaultSyncStatus;
  triggerSync(options?: TriggerSyncOptions): Promise<VaultSyncResult>;
  getTree(): VaultTreeNode[];
  listNotes(options?: ListNotesOptions): VaultNoteSummary[];
  searchNotes(options: SearchNotesOptions): VaultNoteSearchResult[];
  readNote(input: ReadNoteInput): VaultNoteDetail;
  getAsset(input: GetAssetInput): Promise<VaultAssetResult>;
  createNote(input: CreateNoteInput): Promise<VaultNoteDetail>;
  updateNote(input: UpdateNoteInput): Promise<VaultNoteDetail>;
}

export function createVaultService(options: CreateVaultServiceOptions): VaultService {
  const { db, drive } = options;
  const assetCache = new AssetCache({
    cacheDir: options.cacheDir,
    maxBytes: options.maxAssetCacheBytes,
  });
  const noteMutex = new PerNoteMutex();
  const syncMutex = new PerNoteMutex();

  const getSyncStateStmt = db.raw.prepare('SELECT value FROM sync_state WHERE key = ?');
  const setSyncStateStmt = db.raw.prepare(`
    INSERT INTO sync_state (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `);
  const deleteSyncStateStmt = db.raw.prepare('DELETE FROM sync_state WHERE key = ?');

  const getFileByIdStmt = db.raw.prepare('SELECT * FROM vault_files WHERE drive_file_id = ?');
  const getActiveNoteByIdStmt = db.raw.prepare(
    "SELECT * FROM vault_files WHERE drive_file_id = ? AND file_kind = 'note' AND trashed = 0",
  );
  const getActiveNotesByPathStmt = db.raw.prepare(
    "SELECT * FROM vault_files WHERE path = ? AND file_kind = 'note' AND trashed = 0 ORDER BY modified_time DESC, drive_file_id ASC",
  );
  const getActiveAssetByIdStmt = db.raw.prepare(
    'SELECT * FROM vault_files WHERE drive_file_id = ? AND trashed = 0 AND is_folder = 0',
  );
  const getActiveByPathNonFolderStmt = db.raw.prepare(
    'SELECT drive_file_id FROM vault_files WHERE path = ? AND trashed = 0 AND is_folder = 0',
  );
  const getActiveFolderByParentAndNameStmt = db.raw.prepare(
    'SELECT * FROM vault_files WHERE parent_drive_id = ? AND name = ? AND is_folder = 1 AND trashed = 0',
  );
  const listChildrenByParentStmt = db.raw.prepare(
    'SELECT * FROM vault_files WHERE parent_drive_id = ?',
  );
  const listActiveFilesStmt = db.raw.prepare(
    'SELECT * FROM vault_files WHERE trashed = 0 ORDER BY is_folder DESC, path ASC, drive_file_id ASC',
  );
  const listActiveIdsStmt = db.raw.prepare(
    'SELECT drive_file_id, synced_at FROM vault_files WHERE trashed = 0',
  );
  const markTrashedStmt = db.raw.prepare(
    'UPDATE vault_files SET trashed = 1, synced_at = ? WHERE drive_file_id = ? AND trashed = 0',
  );
  const updatePathStmt = db.raw.prepare(
    'UPDATE vault_files SET path = ?, synced_at = ? WHERE drive_file_id = ?',
  );

  // IMPORTANT: Always use ON CONFLICT(drive_file_id) DO UPDATE (never INSERT OR REPLACE)
  // so SQLite preserves rowid and fires FTS5 AFTER UPDATE triggers cleanly.
  const upsertFileStmt = db.raw.prepare(`
    INSERT INTO vault_files (
      drive_file_id,
      parent_drive_id,
      is_folder,
      path,
      name,
      mime_type,
      file_kind,
      size_bytes,
      md5_checksum,
      head_revision_id,
      modified_time,
      trashed,
      content_md,
      frontmatter_json,
      tags_json,
      links_json,
      synced_at
    ) VALUES (
      @drive_file_id,
      @parent_drive_id,
      @is_folder,
      @path,
      @name,
      @mime_type,
      @file_kind,
      @size_bytes,
      @md5_checksum,
      @head_revision_id,
      @modified_time,
      @trashed,
      @content_md,
      @frontmatter_json,
      @tags_json,
      @links_json,
      @synced_at
    )
    ON CONFLICT(drive_file_id) DO UPDATE SET
      parent_drive_id = excluded.parent_drive_id,
      is_folder = excluded.is_folder,
      path = excluded.path,
      name = excluded.name,
      mime_type = excluded.mime_type,
      file_kind = excluded.file_kind,
      size_bytes = excluded.size_bytes,
      md5_checksum = excluded.md5_checksum,
      head_revision_id = excluded.head_revision_id,
      modified_time = excluded.modified_time,
      trashed = excluded.trashed,
      content_md = excluded.content_md,
      frontmatter_json = excluded.frontmatter_json,
      tags_json = excluded.tags_json,
      links_json = excluded.links_json,
      synced_at = excluded.synced_at
  `);

  function getSyncState(key: string): string | null {
    const row = getSyncStateStmt.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  function setSyncState(key: string, value: string, updatedAt = new Date().toISOString()): void {
    setSyncStateStmt.run(key, value, updatedAt);
  }

  function getConfiguredRootFolderId(): string | null {
    return getSyncState(SYNC_KEY_ROOT_FOLDER_ID);
  }

  if (options.rootFolderId && options.rootFolderId.trim() !== '') {
    const existing = getConfiguredRootFolderId();
    if (!existing) {
      setSyncState(SYNC_KEY_ROOT_FOLDER_ID, options.rootFolderId.trim());
    }
  }

  function assertNotSharedDrive(meta: DriveFileMeta): void {
    if (meta.driveId !== null && meta.driveId !== '') {
      throw new AppError('FORBIDDEN', 'Shared Drive is not supported', {
        details: { fileId: meta.id, driveId: meta.driveId },
      });
    }
  }

  function upsertVaultRecord(params: {
    meta: DriveFileMeta;
    parentDriveId: string | null;
    path: string;
    contentMd: string | null;
    syncedAt: string;
  }): void {
    const { meta, parentDriveId, path, contentMd, syncedAt } = params;
    const nfcName = meta.name.normalize('NFC');
    const fileKind = classifyFileKind(meta.mimeType, nfcName);
    const isFolder = fileKind === 'folder' ? 1 : 0;

    let frontmatterJson: string | null = null;
    let tagsJson: string | null = null;
    let linksJson: string | null = null;

    if (fileKind === 'note' && contentMd !== null) {
      const parsed = parseMarkdownMeta(contentMd);
      frontmatterJson = JSON.stringify(parsed.frontmatter);
      tagsJson = JSON.stringify(parsed.tags);
      linksJson = JSON.stringify(parsed.links);
    }

    upsertFileStmt.run({
      drive_file_id: meta.id,
      parent_drive_id: parentDriveId,
      is_folder: isFolder,
      path,
      name: nfcName,
      mime_type: meta.mimeType,
      file_kind: fileKind,
      size_bytes: meta.sizeBytes,
      md5_checksum: meta.md5Checksum,
      head_revision_id: meta.headRevisionId,
      modified_time: meta.modifiedTime,
      trashed: meta.trashed ? 1 : 0,
      content_md: fileKind === 'note' ? contentMd : null,
      frontmatter_json: frontmatterJson,
      tags_json: tagsJson,
      links_json: linksJson,
      synced_at: syncedAt,
    });
  }

  function markSubtreeTrashed(rootId: string, syncedAt: string): number {
    let trashedCount = 0;
    const queue: string[] = [rootId];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const currentId = queue.shift();
      if (!currentId || visited.has(currentId)) {
        continue;
      }
      visited.add(currentId);

      const info = markTrashedStmt.run(syncedAt, currentId);
      trashedCount += info.changes;

      const children = listChildrenByParentStmt.all(currentId) as VaultFileRow[];
      for (const child of children) {
        if (!visited.has(child.drive_file_id)) {
          queue.push(child.drive_file_id);
        }
      }
    }

    return trashedCount;
  }

  function recalculateDescendantPaths(
    folderId: string,
    folderPath: string,
    syncedAt: string,
  ): void {
    const queue: Array<{ id: string; path: string }> = [{ id: folderId, path: folderPath }];
    const visited = new Set<string>([folderId]);

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) {
        continue;
      }
      const children = listChildrenByParentStmt.all(current.id) as VaultFileRow[];
      for (const child of children) {
        if (child.trashed === 1 || visited.has(child.drive_file_id)) {
          continue;
        }
        visited.add(child.drive_file_id);
        const childName = child.name.normalize('NFC');
        const nextPath = normalizeVaultPath(
          current.path ? `${current.path}/${childName}` : childName,
        );
        if (child.path !== nextPath) {
          updatePathStmt.run(nextPath, syncedAt, child.drive_file_id);
        }
        if (child.is_folder === 1) {
          queue.push({ id: child.drive_file_id, path: nextPath });
        }
      }
    }
  }

  async function listAllChildren(folderId: string): Promise<DriveFileMeta[]> {
    const results: DriveFileMeta[] = [];
    let pageToken: string | undefined;
    do {
      const page = await drive.listChildren(folderId, pageToken);
      for (const file of page.files) {
        assertNotSharedDrive(file);
        if (file.mimeType === DRIVE_SHORTCUT_MIME) {
          continue;
        }
        if (file.trashed) {
          continue;
        }
        results.push(file);
      }
      pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);
    return results;
  }

  async function fetchNoteContentIfNeeded(meta: DriveFileMeta): Promise<string> {
    const existing = getFileByIdStmt.get(meta.id) as VaultFileRow | undefined;
    if (
      existing &&
      existing.trashed === 0 &&
      existing.content_md !== null &&
      existing.head_revision_id !== null &&
      existing.head_revision_id === meta.headRevisionId &&
      existing.md5_checksum === meta.md5Checksum
    ) {
      return existing.content_md;
    }
    return drive.downloadFileText(meta.id);
  }

  async function crawlSubtree(
    startFolderId: string,
    startFolderPath: string,
    syncedAt: string,
    seenIds?: Set<string>,
  ): Promise<number> {
    let syncedCount = 0;
    const queue: Array<{ folderId: string; folderPath: string }> = [
      { folderId: startFolderId, folderPath: startFolderPath },
    ];
    const visitedFolders = new Set<string>([startFolderId]);

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) {
        continue;
      }

      const children = await listAllChildren(current.folderId);
      for (const child of children) {
        const nfcName = child.name.normalize('NFC');
        const childPath = normalizeVaultPath(
          current.folderPath ? `${current.folderPath}/${nfcName}` : nfcName,
        );
        const fileKind = classifyFileKind(child.mimeType, nfcName);
        const contentMd = fileKind === 'note' ? await fetchNoteContentIfNeeded(child) : null;

        upsertVaultRecord({
          meta: child,
          parentDriveId: current.folderId,
          path: childPath,
          contentMd,
          syncedAt,
        });
        syncedCount += 1;
        seenIds?.add(child.id);

        if (fileKind === 'folder' && !visitedFolders.has(child.id)) {
          visitedFolders.add(child.id);
          queue.push({ folderId: child.id, folderPath: childPath });
        }
      }
    }

    return syncedCount;
  }

  async function resolveRemotePathUnderRoot(
    meta: DriveFileMeta,
    rootFolderId: string,
    useLocalCache: boolean,
  ): Promise<{ insideRoot: boolean; path: string; parentDriveId: string | null }> {
    assertNotSharedDrive(meta);
    if (meta.trashed) {
      return { insideRoot: false, path: '', parentDriveId: meta.parents[0] ?? null };
    }

    const parentId = meta.parents[0] ?? null;
    if (!parentId) {
      return { insideRoot: false, path: '', parentDriveId: null };
    }

    const segments: string[] = [meta.name.normalize('NFC')];
    let currentParentId: string | null = parentId;
    const visited = new Set<string>([meta.id]);
    let depth = 0;

    while (currentParentId && depth < MAX_PARENT_DEPTH) {
      if (currentParentId === rootFolderId) {
        return {
          insideRoot: true,
          path: normalizeVaultPath(segments.reverse().join('/')),
          parentDriveId: parentId,
        };
      }
      if (visited.has(currentParentId)) {
        return { insideRoot: false, path: '', parentDriveId: parentId };
      }
      visited.add(currentParentId);
      depth += 1;

      if (useLocalCache) {
        const localParent = getFileByIdStmt.get(currentParentId) as VaultFileRow | undefined;
        if (localParent && localParent.trashed === 0 && localParent.is_folder === 1) {
          const fullPath = normalizeVaultPath(
            localParent.path
              ? `${localParent.path}/${segments.reverse().join('/')}`
              : segments.reverse().join('/'),
          );
          return {
            insideRoot: true,
            path: fullPath,
            parentDriveId: parentId,
          };
        }
      }

      const remoteParent = await drive.getFileMeta(currentParentId);
      if (!remoteParent || remoteParent.trashed) {
        return { insideRoot: false, path: '', parentDriveId: parentId };
      }
      assertNotSharedDrive(remoteParent);
      segments.push(remoteParent.name.normalize('NFC'));
      currentParentId = remoteParent.parents[0] ?? null;
    }

    return { insideRoot: false, path: '', parentDriveId: parentId };
  }

  function resolveWikiLinksForNote(links: VaultWikiLink[]): ResolvedWikiLink[] {
    if (links.length === 0) {
      return [];
    }
    const activeFiles = listActiveFilesStmt.all() as VaultFileRow[];
    const nonFolders = activeFiles.filter((row) => row.is_folder === 0);

    return links.map((link) => {
      const normalizedTarget = link.target.normalize('NFC').replace(/\\/g, '/').replace(/^\/+/, '');
      const targetWithMd = normalizedTarget.toLowerCase().endsWith('.md')
        ? normalizedTarget
        : `${normalizedTarget}.md`;

      // 1. Exact path match
      let matches = nonFolders.filter(
        (row) => row.path === normalizedTarget || row.path === targetWithMd,
      );

      // 2. Basename match if no exact path match
      if (matches.length === 0 && !normalizedTarget.includes('/')) {
        matches = nonFolders.filter((row) => {
          if (row.name === normalizedTarget || row.name === targetWithMd) {
            return true;
          }
          if (row.file_kind === 'note' && row.name.toLowerCase().endsWith('.md')) {
            return row.name.slice(0, -3) === normalizedTarget;
          }
          return false;
        });
      }

      const base: Omit<ResolvedWikiLink, 'status' | 'driveFileId' | 'path' | 'fileKind'> = {
        raw: link.raw,
        target: link.target,
        embed: link.embed,
        ...(link.alias !== undefined ? { alias: link.alias } : {}),
        ...(link.heading !== undefined ? { heading: link.heading } : {}),
      };

      if (matches.length === 1) {
        const hit = matches[0];
        if (hit) {
          return {
            ...base,
            status: 'resolved',
            driveFileId: hit.drive_file_id,
            path: hit.path,
            fileKind: hit.file_kind,
          };
        }
      }

      if (matches.length > 1) {
        return {
          ...base,
          status: 'ambiguous',
          driveFileId: null,
          path: null,
          fileKind: null,
          candidates: matches.map((m) => ({
            driveFileId: m.drive_file_id,
            path: m.path,
            fileKind: m.file_kind,
          })),
        };
      }

      return {
        ...base,
        status: 'unresolved',
        driveFileId: null,
        path: null,
        fileKind: null,
      };
    });
  }

  function mapNoteDetail(row: VaultFileRow): VaultNoteDetail {
    const frontmatter = parseJsonSafe<Record<string, unknown>>(row.frontmatter_json, {});
    const tags = parseJsonSafe<string[]>(row.tags_json, []);
    const links = parseJsonSafe<VaultWikiLink[]>(row.links_json, []);

    return {
      driveFileId: row.drive_file_id,
      parentDriveId: row.parent_drive_id,
      path: row.path,
      name: row.name,
      contentMd: row.content_md ?? '',
      frontmatter,
      tags,
      links,
      resolvedLinks: resolveWikiLinksForNote(links),
      sizeBytes: row.size_bytes,
      modifiedTime: row.modified_time,
      revision: formatRevision(row.head_revision_id, row.md5_checksum),
    };
  }

  function resolveTargetNoteRow(input: ReadNoteInput): VaultFileRow {
    if (input.driveFileId && input.driveFileId.trim() !== '') {
      const row = getActiveNoteByIdStmt.get(input.driveFileId.trim()) as VaultFileRow | undefined;
      if (!row) {
        throw new AppError('NOT_FOUND', `Note not found: ${input.driveFileId}`);
      }
      return row;
    }

    if (input.path !== undefined) {
      const normalizedPath = normalizeVaultPath(input.path);
      if (normalizedPath === '') {
        throw new AppError('VALIDATION_ERROR', 'Note path must not be empty');
      }
      const rows = getActiveNotesByPathStmt.all(normalizedPath) as VaultFileRow[];
      if (rows.length === 0) {
        throw new AppError('NOT_FOUND', `Note not found at path: ${normalizedPath}`);
      }
      if (rows.length > 1) {
        throw new AppError(
          'AMBIGUOUS_PATH',
          `Multiple active notes found at path: ${normalizedPath}`,
          {
            details: {
              path: normalizedPath,
              candidates: rows.map((r) => ({
                driveFileId: r.drive_file_id,
                path: r.path,
                modifiedTime: r.modified_time,
              })),
            },
          },
        );
      }
      const single = rows[0];
      if (!single) {
        throw new AppError('NOT_FOUND', `Note not found at path: ${normalizedPath}`);
      }
      return single;
    }

    throw new AppError('VALIDATION_ERROR', 'Either path or driveFileId must be provided');
  }

  async function ensureFolderChain(
    rootFolderId: string,
    folderSegments: string[],
    syncedAt: string,
  ): Promise<string> {
    let currentParentId = rootFolderId;
    let currentPath = '';

    for (const segment of folderSegments) {
      const nfcSegment = segment.normalize('NFC');
      currentPath = currentPath ? `${currentPath}/${nfcSegment}` : nfcSegment;
      const parentForSegment = currentParentId;
      const pathForSegment = currentPath;

      currentParentId = await noteMutex.runExclusive(
        `folder:${parentForSegment}:${nfcSegment}`,
        async () => {
          const localFolder = getActiveFolderByParentAndNameStmt.get(
            parentForSegment,
            nfcSegment,
          ) as VaultFileRow | undefined;
          if (localFolder) {
            return localFolder.drive_file_id;
          }

          const remoteChildren = await listAllChildren(parentForSegment);
          const existingRemote = remoteChildren.find(
            (child) =>
              child.mimeType === DRIVE_FOLDER_MIME && child.name.normalize('NFC') === nfcSegment,
          );

          if (existingRemote) {
            upsertVaultRecord({
              meta: existingRemote,
              parentDriveId: parentForSegment,
              path: pathForSegment,
              contentMd: null,
              syncedAt,
            });
            return existingRemote.id;
          }

          const createdFolder = await drive.createFolder({
            name: nfcSegment,
            parentId: parentForSegment,
          });
          upsertVaultRecord({
            meta: createdFolder,
            parentDriveId: parentForSegment,
            path: pathForSegment,
            contentMd: null,
            syncedAt,
          });
          return createdFolder.id;
        },
      );
    }

    return currentParentId;
  }

  return {
    setRootFolderId(folderId: string): void {
      const trimmed = folderId.trim();
      if (trimmed === '') {
        throw new AppError('VALIDATION_ERROR', 'rootFolderId must not be empty');
      }
      const previous = getConfiguredRootFolderId();
      const now = new Date().toISOString();
      db.transaction(() => {
        setSyncState(SYNC_KEY_ROOT_FOLDER_ID, trimmed, now);
        if (previous !== trimmed) {
          deleteSyncStateStmt.run(SYNC_KEY_START_PAGE_TOKEN);
        }
      });
    },

    getSyncStatus(): VaultSyncStatus {
      const rootFolderId = getConfiguredRootFolderId();
      const startPageToken = getSyncState(SYNC_KEY_START_PAGE_TOKEN);
      const lastSyncAt = getSyncState(SYNC_KEY_LAST_SYNC_AT);
      const rawMode = getSyncState(SYNC_KEY_LAST_SYNC_MODE);
      const lastSyncMode = rawMode === 'full' || rawMode === 'incremental' ? rawMode : null;

      const countRows = db.raw
        .prepare(
          'SELECT file_kind, COUNT(*) AS cnt FROM vault_files WHERE trashed = 0 GROUP BY file_kind',
        )
        .all() as Array<{ file_kind: VaultFileKind; cnt: number }>;

      let notes = 0;
      let folders = 0;
      let assets = 0;
      let total = 0;
      for (const row of countRows) {
        total += row.cnt;
        if (row.file_kind === 'note') {
          notes += row.cnt;
        } else if (row.file_kind === 'folder') {
          folders += row.cnt;
        } else {
          assets += row.cnt;
        }
      }

      return {
        rootFolderId,
        startPageToken,
        lastSyncAt,
        lastSyncMode,
        counts: { total, notes, folders, assets },
      };
    },

    async triggerSync(syncOptions: TriggerSyncOptions = {}): Promise<VaultSyncResult> {
      return syncMutex.runExclusive('sync', async () => {
        let forceFull = Boolean(syncOptions.full);
        const previousRoot = getConfiguredRootFolderId();

        if (syncOptions.rootFolderId && syncOptions.rootFolderId.trim() !== '') {
          const nextRoot = syncOptions.rootFolderId.trim();
          if (nextRoot !== previousRoot) {
            this.setRootFolderId(nextRoot);
            forceFull = true;
          }
        }

        const rootFolderId = getConfiguredRootFolderId();
        if (!rootFolderId) {
          throw new AppError('VALIDATION_ERROR', 'Drive root folder ID is not configured');
        }

        const existingToken = getSyncState(SYNC_KEY_START_PAGE_TOKEN);
        const syncStartedAt = new Date().toISOString();

        if (forceFull || !existingToken) {
          const rootMeta = await drive.getFileMeta(rootFolderId);
          if (!rootMeta || rootMeta.trashed) {
            throw new AppError('NOT_FOUND', `Drive root folder not found: ${rootFolderId}`);
          }
          assertNotSharedDrive(rootMeta);
          if (rootMeta.mimeType !== DRIVE_FOLDER_MIME) {
            throw new AppError('VALIDATION_ERROR', 'Configured rootFolderId is not a folder', {
              details: { rootFolderId, mimeType: rootMeta.mimeType },
            });
          }

          const startPageToken = await drive.getStartPageToken();
          const seenIds = new Set<string>();
          const syncedCount = await crawlSubtree(rootFolderId, '', syncStartedAt, seenIds);

          let trashedCount = 0;
          db.transaction(() => {
            const activeRows = listActiveIdsStmt.all() as Array<{
              drive_file_id: string;
              synced_at: string;
            }>;
            for (const row of activeRows) {
              if (!seenIds.has(row.drive_file_id) && row.synced_at <= syncStartedAt) {
                const info = markTrashedStmt.run(syncStartedAt, row.drive_file_id);
                trashedCount += info.changes;
              }
            }
            setSyncState(SYNC_KEY_START_PAGE_TOKEN, startPageToken, syncStartedAt);
            setSyncState(SYNC_KEY_LAST_SYNC_AT, syncStartedAt, syncStartedAt);
            setSyncState(SYNC_KEY_LAST_SYNC_MODE, 'full', syncStartedAt);
          });

          return {
            mode: 'full',
            syncedCount,
            trashedCount,
            startPageToken,
            syncedAt: syncStartedAt,
          };
        }

        // Incremental sync using Drive Changes API
        let pageToken: string | null = existingToken;
        let newStartPageToken = existingToken;
        let syncedCount = 0;
        let trashedCount = 0;

        while (pageToken) {
          const page = await drive.listChanges(pageToken);
          for (const change of page.changes) {
            if (change.file) {
              assertNotSharedDrive(change.file);
              if (change.file.mimeType === DRIVE_SHORTCUT_MIME) {
                continue;
              }
            }

            if (change.removed || !change.file || change.file.trashed) {
              trashedCount += markSubtreeTrashed(change.fileId, syncStartedAt);
              continue;
            }

            const file = change.file;
            const resolved = await resolveRemotePathUnderRoot(file, rootFolderId, true);
            if (!resolved.insideRoot) {
              // File or folder moved out of root folder, or unrelated file outside root.
              const localExisting = getFileByIdStmt.get(file.id) as VaultFileRow | undefined;
              if (localExisting && localExisting.trashed === 0) {
                trashedCount += markSubtreeTrashed(file.id, syncStartedAt);
              }
              continue;
            }

            const fileKind = classifyFileKind(file.mimeType, file.name.normalize('NFC'));
            const existingLocal = getFileByIdStmt.get(file.id) as VaultFileRow | undefined;

            if (fileKind === 'folder') {
              const wasActive = Boolean(existingLocal && existingLocal.trashed === 0);
              const pathChanged = wasActive && existingLocal?.path !== resolved.path;

              upsertVaultRecord({
                meta: file,
                parentDriveId: resolved.parentDriveId,
                path: resolved.path,
                contentMd: null,
                syncedAt: syncStartedAt,
              });
              syncedCount += 1;

              if (!wasActive) {
                // Folder moved in or newly added: backfill all descendants recursively.
                syncedCount += await crawlSubtree(file.id, resolved.path, syncStartedAt);
              } else if (pathChanged) {
                // Folder renamed or moved within root: recalculate all active descendant paths.
                recalculateDescendantPaths(file.id, resolved.path, syncStartedAt);
              }
            } else {
              const contentMd = fileKind === 'note' ? await fetchNoteContentIfNeeded(file) : null;
              upsertVaultRecord({
                meta: file,
                parentDriveId: resolved.parentDriveId,
                path: resolved.path,
                contentMd,
                syncedAt: syncStartedAt,
              });
              syncedCount += 1;
            }
          }

          if (page.newStartPageToken) {
            newStartPageToken = page.newStartPageToken;
          }
          pageToken = page.nextPageToken;
        }

        db.transaction(() => {
          setSyncState(SYNC_KEY_START_PAGE_TOKEN, newStartPageToken, syncStartedAt);
          setSyncState(SYNC_KEY_LAST_SYNC_AT, syncStartedAt, syncStartedAt);
          setSyncState(SYNC_KEY_LAST_SYNC_MODE, 'incremental', syncStartedAt);
        });

        return {
          mode: 'incremental',
          syncedCount,
          trashedCount,
          startPageToken: newStartPageToken,
          syncedAt: syncStartedAt,
        };
      });
    },

    getTree(): VaultTreeNode[] {
      const rootFolderId = getConfiguredRootFolderId();
      const rows = listActiveFilesStmt.all() as VaultFileRow[];
      const nodeMap = new Map<string, VaultTreeNode>();

      for (const row of rows) {
        const node: VaultTreeNode = {
          driveFileId: row.drive_file_id,
          parentDriveId: row.parent_drive_id,
          name: row.name,
          path: row.path,
          isFolder: row.is_folder === 1,
          fileKind: row.file_kind,
          mimeType: row.mime_type,
          sizeBytes: row.size_bytes,
          modifiedTime: row.modified_time,
          ...(row.is_folder === 1 ? { children: [] } : {}),
        };
        nodeMap.set(row.drive_file_id, node);
      }

      const roots: VaultTreeNode[] = [];
      for (const node of nodeMap.values()) {
        if (
          node.parentDriveId &&
          node.parentDriveId !== rootFolderId &&
          nodeMap.has(node.parentDriveId)
        ) {
          const parent = nodeMap.get(node.parentDriveId);
          if (parent) {
            if (!parent.children) {
              parent.children = [];
            }
            parent.children.push(node);
          }
        } else {
          roots.push(node);
        }
      }

      const sortNodes = (nodes: VaultTreeNode[]): void => {
        nodes.sort((a, b) => {
          if (a.isFolder !== b.isFolder) {
            return a.isFolder ? -1 : 1;
          }
          return a.name.localeCompare(b.name);
        });
        for (const node of nodes) {
          if (node.children) {
            sortNodes(node.children);
          }
        }
      };

      sortNodes(roots);
      return roots;
    },

    listNotes(listOptions: ListNotesOptions = {}): VaultNoteSummary[] {
      const conditions: string[] = ["file_kind = 'note'", 'trashed = 0'];
      const bindings: unknown[] = [];

      if (listOptions.folder !== undefined && listOptions.folder.trim() !== '') {
        const folderPath = normalizeVaultPath(listOptions.folder);
        if (folderPath !== '') {
          conditions.push("path LIKE ? ESCAPE '\\'");
          bindings.push(`${escapeLikePattern(folderPath)}/%`);
        }
      }

      if (listOptions.updatedSince !== undefined && listOptions.updatedSince.trim() !== '') {
        conditions.push('COALESCE(modified_time, synced_at) >= ?');
        bindings.push(listOptions.updatedSince.trim());
      }

      const limit = Math.min(Math.max(1, listOptions.limit ?? DEFAULT_LIST_LIMIT), MAX_LIST_LIMIT);
      bindings.push(limit);

      const sql = `
        SELECT * FROM vault_files
        WHERE ${conditions.join(' AND ')}
        ORDER BY COALESCE(modified_time, synced_at) DESC, path ASC
        LIMIT ?
      `;
      const rows = db.raw.prepare(sql).all(...bindings) as VaultFileRow[];

      return rows.map((row) => ({
        driveFileId: row.drive_file_id,
        path: row.path,
        name: row.name,
        tags: parseJsonSafe<string[]>(row.tags_json, []),
        sizeBytes: row.size_bytes,
        modifiedTime: row.modified_time,
        revision: formatRevision(row.head_revision_id, row.md5_checksum),
      }));
    },

    searchNotes(searchOptions: SearchNotesOptions): VaultNoteSearchResult[] {
      const ftsQuery = buildSafeFtsQuery(searchOptions.query);
      if (ftsQuery === null) {
        return [];
      }
      const conditions: string[] = [
        'vault_notes_fts MATCH ?',
        "vf.file_kind = 'note'",
        'vf.trashed = 0',
      ];
      const bindings: unknown[] = [ftsQuery];

      if (searchOptions.folder !== undefined && searchOptions.folder.trim() !== '') {
        const folderPath = normalizeVaultPath(searchOptions.folder);
        if (folderPath !== '') {
          conditions.push("vf.path LIKE ? ESCAPE '\\'");
          bindings.push(`${escapeLikePattern(folderPath)}/%`);
        }
      }

      if (searchOptions.tag !== undefined && searchOptions.tag.trim() !== '') {
        const normalizedTag = searchOptions.tag.trim().replace(/^#+/, '').normalize('NFC');
        if (normalizedTag !== '') {
          conditions.push(
            "EXISTS (SELECT 1 FROM json_each(COALESCE(vf.tags_json, '[]')) WHERE value = ?)",
          );
          bindings.push(normalizedTag);
        }
      }

      const limit = Math.min(
        Math.max(1, searchOptions.limit ?? DEFAULT_LIST_LIMIT),
        MAX_LIST_LIMIT,
      );
      bindings.push(limit);

      const sql = `
        SELECT
          vf.drive_file_id,
          vf.path,
          vf.name,
          vf.tags_json,
          vf.modified_time,
          vf.head_revision_id,
          vf.md5_checksum,
          bm25(vault_notes_fts) AS score,
          snippet(vault_notes_fts, 3, '[', ']', '...', 24) AS snippet
        FROM vault_notes_fts
        JOIN vault_files vf ON vf.rowid = vault_notes_fts.rowid
        WHERE ${conditions.join(' AND ')}
        ORDER BY score ASC, vf.path ASC
        LIMIT ?
      `;

      const rows = db.raw.prepare(sql).all(...bindings) as SearchNoteRow[];
      return rows.map((row) => ({
        driveFileId: row.drive_file_id,
        path: row.path,
        name: row.name,
        tags: parseJsonSafe<string[]>(row.tags_json, []),
        modifiedTime: row.modified_time,
        revision: formatRevision(row.head_revision_id, row.md5_checksum),
        score: row.score,
        snippet: row.snippet,
      }));
    },

    readNote(input: ReadNoteInput): VaultNoteDetail {
      const row = resolveTargetNoteRow(input);
      return mapNoteDetail(row);
    },

    async getAsset(input: GetAssetInput): Promise<VaultAssetResult> {
      const fileId = input.driveFileId.trim();
      if (fileId === '') {
        throw new AppError('VALIDATION_ERROR', 'driveFileId must not be empty');
      }

      // Verify asset belongs to active vault_files to prevent IDOR.
      const row = getActiveAssetByIdStmt.get(fileId) as VaultFileRow | undefined;
      if (!row) {
        throw new AppError('NOT_FOUND', `Vault asset not found: ${fileId}`);
      }

      if (row.mime_type.startsWith(DRIVE_GOOGLE_APPS_PREFIX)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Google Workspace native files cannot be downloaded as binary assets',
          { details: { driveFileId: row.drive_file_id, mimeType: row.mime_type } },
        );
      }

      const cacheVersionKey = row.md5_checksum ?? row.head_revision_id ?? row.modified_time;
      const cached = await assetCache.getOrFetch({
        fileId: row.drive_file_id,
        md5Checksum: cacheVersionKey,
        fetcher: () => drive.downloadFileBytes(row.drive_file_id),
      });

      const mimeInfo = classifyAssetMime(row.mime_type, row.name);
      const etag = row.md5_checksum
        ? `"${row.md5_checksum}"`
        : `"${row.drive_file_id}-${row.modified_time ?? row.synced_at}"`;

      return {
        driveFileId: row.drive_file_id,
        name: row.name,
        path: row.path,
        mimeType: mimeInfo.mimeType,
        fileKind: row.file_kind,
        sizeBytes: cached.sizeBytes,
        cachePath: cached.filePath,
        etag,
        inlineAllowed: mimeInfo.inlineAllowed,
        cacheHit: cached.cacheHit,
      };
    },

    async createNote(input: CreateNoteInput): Promise<VaultNoteDetail> {
      const rootFolderId = getConfiguredRootFolderId();
      if (!rootFolderId) {
        throw new AppError('VALIDATION_ERROR', 'Drive root folder ID is not configured');
      }
      if (!input.actorId || input.actorId.trim() === '') {
        throw new AppError('VALIDATION_ERROR', 'actorId is required');
      }

      const normalizedPath = normalizeVaultPath(input.path);
      if (normalizedPath === '' || !normalizedPath.toLowerCase().endsWith('.md')) {
        throw new AppError('VALIDATION_ERROR', 'Note path must be a valid .md path', {
          details: { path: input.path },
        });
      }

      return noteMutex.runExclusive(`create:${normalizedPath}`, async () => {
        const existing = getActiveByPathNonFolderStmt.get(normalizedPath) as
          | { drive_file_id: string }
          | undefined;
        if (existing) {
          throw new AppError(
            'CONFLICT',
            `An active file already exists at path: ${normalizedPath}`,
            {
              details: { path: normalizedPath, existingDriveFileId: existing.drive_file_id },
            },
          );
        }

        const segments = normalizedPath.split('/');
        const fileName = segments[segments.length - 1];
        if (!fileName) {
          throw new AppError('VALIDATION_ERROR', 'Invalid note file name');
        }
        const folderSegments = segments.slice(0, -1);
        const syncedAt = new Date().toISOString();

        const parentId = await ensureFolderChain(rootFolderId, folderSegments, syncedAt);
        const createdMeta = await drive.createMarkdownFile({
          name: fileName,
          parentId,
          contentMd: input.contentMd,
        });

        db.transaction(() => {
          upsertVaultRecord({
            meta: createdMeta,
            parentDriveId: parentId,
            path: normalizedPath,
            contentMd: input.contentMd,
            syncedAt,
          });
          db.appendActivityEvent({
            entityType: 'vault_file',
            entityId: createdMeta.id,
            action: 'created',
            actorId: input.actorId.trim(),
            summary: `Created note ${normalizedPath}`,
            createdAt: syncedAt,
          });
        });

        const saved = getActiveNoteByIdStmt.get(createdMeta.id) as VaultFileRow | undefined;
        if (!saved) {
          throw new AppError('INTERNAL_ERROR', 'Failed to load created note');
        }
        return mapNoteDetail(saved);
      });
    },

    async updateNote(input: UpdateNoteInput): Promise<VaultNoteDetail> {
      const rootFolderId = getConfiguredRootFolderId();
      if (!rootFolderId) {
        throw new AppError('VALIDATION_ERROR', 'Drive root folder ID is not configured');
      }
      if (!input.actorId || input.actorId.trim() === '') {
        throw new AppError('VALIDATION_ERROR', 'actorId is required');
      }
      if (!input.expectedRevision || input.expectedRevision.trim() === '') {
        throw new AppError('VALIDATION_ERROR', 'expectedRevision is required');
      }

      const target = resolveTargetNoteRow({
        path: input.path,
        driveFileId: input.driveFileId,
      });

      return noteMutex.runExclusive(target.drive_file_id, async () => {
        const now = new Date().toISOString();

        // Pre-check latest metadata directly from Google Drive before writing.
        const remoteMeta = await drive.getFileMeta(target.drive_file_id);
        if (!remoteMeta || remoteMeta.trashed) {
          markTrashedStmt.run(now, target.drive_file_id);
          throw new AppError('NOT_FOUND', 'Note no longer exists or was trashed in Google Drive');
        }

        assertNotSharedDrive(remoteMeta);

        if (remoteMeta.mimeType.startsWith(DRIVE_GOOGLE_APPS_PREFIX)) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Google Workspace native files cannot be updated as markdown',
          );
        }

        const remoteFileKind = classifyFileKind(
          remoteMeta.mimeType,
          remoteMeta.name.normalize('NFC'),
        );
        if (remoteFileKind !== 'note') {
          throw new AppError('VALIDATION_ERROR', 'Target file is no longer a markdown note', {
            details: {
              driveFileId: remoteMeta.id,
              name: remoteMeta.name,
              mimeType: remoteMeta.mimeType,
            },
          });
        }

        // Re-verify parent chain remotely (do not trust stale local cache).
        const verifiedRemote = await resolveRemotePathUnderRoot(remoteMeta, rootFolderId, false);
        if (!verifiedRemote.insideRoot) {
          markTrashedStmt.run(now, target.drive_file_id);
          throw new AppError('FORBIDDEN', 'Note is outside the configured vault root folder', {
            details: { driveFileId: target.drive_file_id },
          });
        }

        const currentRevision = formatRevision(remoteMeta.headRevisionId, remoteMeta.md5Checksum);
        if (currentRevision !== input.expectedRevision) {
          const latestContentMd = await drive.downloadFileText(remoteMeta.id);
          upsertVaultRecord({
            meta: remoteMeta,
            parentDriveId: verifiedRemote.parentDriveId,
            path: verifiedRemote.path,
            contentMd: latestContentMd,
            syncedAt: now,
          });
          const latestRow = getActiveNoteByIdStmt.get(remoteMeta.id) as VaultFileRow | undefined;
          const latestSnapshot = latestRow ? mapNoteDetail(latestRow) : null;

          throw new AppError('CONFLICT', 'Note revision mismatch detected during pre-check', {
            details: {
              expectedRevision: input.expectedRevision,
              currentRevision,
              latestSnapshot,
            },
          });
        }

        const updatedMeta = await drive.updateMarkdownFile({
          fileId: target.drive_file_id,
          contentMd: input.contentMd,
        });

        const updatedAt = new Date().toISOString();
        db.transaction(() => {
          upsertVaultRecord({
            meta: updatedMeta,
            parentDriveId: verifiedRemote.parentDriveId,
            path: verifiedRemote.path,
            contentMd: input.contentMd,
            syncedAt: updatedAt,
          });
          db.appendActivityEvent({
            entityType: 'vault_file',
            entityId: updatedMeta.id,
            action: 'updated',
            actorId: input.actorId.trim(),
            summary: `Updated note ${verifiedRemote.path}`,
            createdAt: updatedAt,
          });
        });

        const saved = getActiveNoteByIdStmt.get(updatedMeta.id) as VaultFileRow | undefined;
        if (!saved) {
          throw new AppError('INTERNAL_ERROR', 'Failed to load updated note');
        }
        return mapNoteDetail(saved);
      });
    },
  };
}
