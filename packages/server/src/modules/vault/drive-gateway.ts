import { createHash, randomUUID } from 'node:crypto';
import { AppError } from '@my-context/shared';

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const DRIVE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
export const DRIVE_GOOGLE_APPS_PREFIX = 'application/vnd.google-apps.';

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  sizeBytes: number;
  md5Checksum: string | null;
  headRevisionId: string | null;
  modifiedTime: string | null;
  driveId: string | null;
}

export interface DriveChangeItem {
  fileId: string;
  removed: boolean;
  file: DriveFileMeta | null;
}

export interface DriveChangesPage {
  changes: DriveChangeItem[];
  nextPageToken: string | null;
  newStartPageToken: string | null;
}

export interface DriveChildrenPage {
  files: DriveFileMeta[];
  nextPageToken: string | null;
}

export interface DriveCreateFolderInput {
  name: string;
  parentId: string;
}

export interface DriveCreateMarkdownFileInput {
  name: string;
  parentId: string;
  contentMd: string;
}

export interface DriveUpdateMarkdownFileInput {
  fileId: string;
  contentMd: string;
}

export interface DriveGateway {
  getStartPageToken(): Promise<string>;
  listChanges(pageToken: string): Promise<DriveChangesPage>;
  listChildren(folderId: string, pageToken?: string): Promise<DriveChildrenPage>;
  getFileMeta(fileId: string): Promise<DriveFileMeta | null>;
  downloadFileText(fileId: string): Promise<string>;
  downloadFileBytes(fileId: string): Promise<Uint8Array>;
  createFolder(input: DriveCreateFolderInput): Promise<DriveFileMeta>;
  createMarkdownFile(input: DriveCreateMarkdownFileInput): Promise<DriveFileMeta>;
  updateMarkdownFile(input: DriveUpdateMarkdownFileInput): Promise<DriveFileMeta>;
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FILE_FIELDS =
  'id,name,mimeType,parents,trashed,size,md5Checksum,headRevisionId,modifiedTime,driveId';

interface RawDriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
  parents?: string[];
  trashed?: boolean;
  size?: string | number;
  md5Checksum?: string;
  headRevisionId?: string;
  modifiedTime?: string;
  driveId?: string;
}

interface RawDriveChange {
  fileId?: string;
  removed?: boolean;
  file?: RawDriveFile;
}

function assertNotSharedDrive(meta: DriveFileMeta): void {
  if (meta.driveId !== null && meta.driveId !== '') {
    throw new AppError('FORBIDDEN', 'Shared Drive is not supported', {
      details: { fileId: meta.id, driveId: meta.driveId },
    });
  }
}

function mapRawFile(raw: RawDriveFile): DriveFileMeta {
  const sizeNum =
    typeof raw.size === 'number'
      ? raw.size
      : typeof raw.size === 'string' && raw.size !== ''
        ? Number.parseInt(raw.size, 10)
        : 0;

  return {
    id: raw.id ?? '',
    name: raw.name ?? '',
    mimeType: raw.mimeType ?? 'application/octet-stream',
    parents: Array.isArray(raw.parents) ? [...raw.parents] : [],
    trashed: Boolean(raw.trashed),
    sizeBytes: Number.isFinite(sizeNum) ? sizeNum : 0,
    md5Checksum: raw.md5Checksum ?? null,
    headRevisionId: raw.headRevisionId ?? null,
    modifiedTime: raw.modifiedTime ?? null,
    driveId: raw.driveId ?? null,
  };
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export interface HttpDriveGatewayOptions {
  getAccessToken: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

export function createHttpDriveGateway(options: HttpDriveGatewayOptions): DriveGateway {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  async function authedFetch(url: string, init?: RequestInit): Promise<Response> {
    const token = await options.getAccessToken();
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${token}`);
    let response: Response;
    try {
      response = await fetchFn(url, { ...init, headers });
    } catch (err) {
      throw new AppError('DRIVE_UNAVAILABLE', 'Failed to reach Google Drive API', { cause: err });
    }
    return response;
  }

  async function ensureOk(response: Response, action: string): Promise<Response> {
    if (response.ok) {
      return response;
    }
    const text = await response.text().catch(() => '');
    if (response.status === 404) {
      throw new AppError('NOT_FOUND', `Drive resource not found during ${action}`, {
        details: { status: response.status, body: text.slice(0, 300) },
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError(
        'DRIVE_UNAVAILABLE',
        `Google Drive authorization failed during ${action}`,
        {
          details: { status: response.status, body: text.slice(0, 300) },
        },
      );
    }
    throw new AppError('DRIVE_UNAVAILABLE', `Google Drive API error during ${action}`, {
      details: { status: response.status, body: text.slice(0, 300) },
    });
  }

  return {
    async getStartPageToken(): Promise<string> {
      const response = await ensureOk(
        await authedFetch(`${DRIVE_API_BASE}/changes/startPageToken`),
        'getStartPageToken',
      );
      const data = (await response.json()) as { startPageToken?: string };
      if (!data.startPageToken) {
        throw new AppError('DRIVE_UNAVAILABLE', 'Missing startPageToken from Google Drive');
      }
      return data.startPageToken;
    },

    async listChanges(pageToken: string): Promise<DriveChangesPage> {
      const params = new URLSearchParams({
        pageToken,
        pageSize: '100',
        includeRemoved: 'true',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      });
      const response = await ensureOk(
        await authedFetch(`${DRIVE_API_BASE}/changes?${params.toString()}`),
        'listChanges',
      );
      const data = (await response.json()) as {
        nextPageToken?: string;
        newStartPageToken?: string;
        changes?: RawDriveChange[];
      };

      const changes: DriveChangeItem[] = [];
      for (const rawChange of data.changes ?? []) {
        const fileMeta = rawChange.file ? mapRawFile(rawChange.file) : null;
        if (fileMeta) {
          assertNotSharedDrive(fileMeta);
          if (fileMeta.mimeType === DRIVE_SHORTCUT_MIME) {
            continue;
          }
        }
        changes.push({
          fileId: rawChange.fileId ?? fileMeta?.id ?? '',
          removed: Boolean(rawChange.removed),
          file: fileMeta,
        });
      }

      return {
        changes,
        nextPageToken: data.nextPageToken ?? null,
        newStartPageToken: data.newStartPageToken ?? null,
      };
    },

    async listChildren(folderId: string, pageToken?: string): Promise<DriveChildrenPage> {
      const q = `'${escapeDriveQueryLiteral(folderId)}' in parents and trashed = false and mimeType != '${DRIVE_SHORTCUT_MIME}'`;
      const params = new URLSearchParams({
        q,
        pageSize: '100',
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }
      const response = await ensureOk(
        await authedFetch(`${DRIVE_API_BASE}/files?${params.toString()}`),
        'listChildren',
      );
      const data = (await response.json()) as {
        nextPageToken?: string;
        files?: RawDriveFile[];
      };

      const files: DriveFileMeta[] = [];
      for (const rawFile of data.files ?? []) {
        const meta = mapRawFile(rawFile);
        assertNotSharedDrive(meta);
        if (meta.mimeType === DRIVE_SHORTCUT_MIME) {
          continue;
        }
        files.push(meta);
      }

      return {
        files,
        nextPageToken: data.nextPageToken ?? null,
      };
    },

    async getFileMeta(fileId: string): Promise<DriveFileMeta | null> {
      const params = new URLSearchParams({ fields: FILE_FIELDS });
      const response = await authedFetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
      );
      if (response.status === 404) {
        return null;
      }
      await ensureOk(response, 'getFileMeta');
      const raw = (await response.json()) as RawDriveFile;
      const meta = mapRawFile(raw);
      assertNotSharedDrive(meta);
      return meta;
    },

    async downloadFileText(fileId: string): Promise<string> {
      const response = await ensureOk(
        await authedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`),
        'downloadFileText',
      );
      return response.text();
    },

    async downloadFileBytes(fileId: string): Promise<Uint8Array> {
      const response = await ensureOk(
        await authedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`),
        'downloadFileBytes',
      );
      return new Uint8Array(await response.arrayBuffer());
    },

    async createFolder(input: DriveCreateFolderInput): Promise<DriveFileMeta> {
      const params = new URLSearchParams({ fields: FILE_FIELDS });
      const response = await ensureOk(
        await authedFetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=UTF-8' },
          body: JSON.stringify({
            name: input.name,
            mimeType: DRIVE_FOLDER_MIME,
            parents: [input.parentId],
          }),
        }),
        'createFolder',
      );
      const meta = mapRawFile((await response.json()) as RawDriveFile);
      assertNotSharedDrive(meta);
      return meta;
    },

    async createMarkdownFile(input: DriveCreateMarkdownFileInput): Promise<DriveFileMeta> {
      const boundary = `mycontext_${randomUUID().replace(/-/g, '')}`;
      const metadataPart = JSON.stringify({
        name: input.name,
        mimeType: 'text/markdown',
        parents: [input.parentId],
      });
      const body = [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        metadataPart,
        `--${boundary}`,
        'Content-Type: text/markdown; charset=UTF-8',
        '',
        input.contentMd,
        `--${boundary}--`,
      ].join('\r\n');

      const params = new URLSearchParams({
        uploadType: 'multipart',
        fields: FILE_FIELDS,
      });
      const response = await ensureOk(
        await authedFetch(`${DRIVE_UPLOAD_BASE}/files?${params.toString()}`, {
          method: 'POST',
          headers: {
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body,
        }),
        'createMarkdownFile',
      );
      const meta = mapRawFile((await response.json()) as RawDriveFile);
      assertNotSharedDrive(meta);
      return meta;
    },

    async updateMarkdownFile(input: DriveUpdateMarkdownFileInput): Promise<DriveFileMeta> {
      const params = new URLSearchParams({
        uploadType: 'media',
        fields: FILE_FIELDS,
      });
      const response = await ensureOk(
        await authedFetch(
          `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(input.fileId)}?${params.toString()}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'text/markdown; charset=UTF-8' },
            body: input.contentMd,
          },
        ),
        'updateMarkdownFile',
      );
      const meta = mapRawFile((await response.json()) as RawDriveFile);
      assertNotSharedDrive(meta);
      return meta;
    },
  };
}

interface FakeStoredFile {
  meta: DriveFileMeta;
  contentBytes: Uint8Array;
}

export interface FakeSeedFolderInput {
  id?: string;
  name: string;
  parentId?: string | null;
  driveId?: string | null;
  trashed?: boolean;
  recordChange?: boolean;
}

export interface FakeSeedFileInput {
  id?: string;
  name: string;
  parentId: string;
  mimeType?: string;
  contentMd?: string;
  contentBytes?: Uint8Array;
  driveId?: string | null;
  trashed?: boolean;
  md5Checksum?: string | null;
  modifiedTime?: string;
  recordChange?: boolean;
}

export interface FakeExternalUpdateInput {
  contentMd?: string;
  contentBytes?: Uint8Array;
  name?: string;
  parentId?: string;
  parents?: string[];
  trashed?: boolean;
  mimeType?: string;
  md5Checksum?: string | null;
  modifiedTime?: string;
}

export interface FakeDriveGateway extends DriveGateway {
  readonly downloadBytesCalls: number;
  readonly downloadTextCalls: number;
  onBeforeUpdate: ((fileId: string) => Promise<void>) | null;
  seedFolder(input: FakeSeedFolderInput): DriveFileMeta;
  seedFile(input: FakeSeedFileInput): DriveFileMeta;
  externalUpdateFile(fileId: string, input: FakeExternalUpdateInput): DriveFileMeta;
  moveFile(fileId: string, newParentId: string): DriveFileMeta;
  renameFile(fileId: string, newName: string): DriveFileMeta;
  trashFile(fileId: string): DriveFileMeta;
  deleteFile(fileId: string): void;
}

function computeMd5(bytes: Uint8Array): string {
  return createHash('md5').update(bytes).digest('hex');
}

function cloneMeta(meta: DriveFileMeta): DriveFileMeta {
  return {
    ...meta,
    parents: [...meta.parents],
  };
}

export function createFakeDriveGateway(): FakeDriveGateway {
  const files = new Map<string, FakeStoredFile>();
  const changes: DriveChangeItem[] = [];
  let idSeq = 1;
  let revSeq = 1;
  let downloadBytesCalls = 0;
  let downloadTextCalls = 0;

  function nextId(prefix: string): string {
    const id = `${prefix}-${idSeq}`;
    idSeq += 1;
    return id;
  }

  function nextRev(): string {
    const rev = `rev-${revSeq}`;
    revSeq += 1;
    return rev;
  }

  function recordChange(item: DriveChangeItem): void {
    changes.push({
      fileId: item.fileId,
      removed: item.removed,
      file: item.file ? cloneMeta(item.file) : null,
    });
  }

  const gateway: FakeDriveGateway = {
    get downloadBytesCalls(): number {
      return downloadBytesCalls;
    },
    get downloadTextCalls(): number {
      return downloadTextCalls;
    },
    onBeforeUpdate: null,

    seedFolder(input: FakeSeedFolderInput): DriveFileMeta {
      const id = input.id ?? nextId('folder');
      const now = new Date().toISOString();
      const meta: DriveFileMeta = {
        id,
        name: input.name,
        mimeType: DRIVE_FOLDER_MIME,
        parents: input.parentId ? [input.parentId] : [],
        trashed: input.trashed ?? false,
        sizeBytes: 0,
        md5Checksum: null,
        headRevisionId: null,
        modifiedTime: now,
        driveId: input.driveId ?? null,
      };
      files.set(id, { meta, contentBytes: new Uint8Array(0) });
      if (input.recordChange) {
        recordChange({ fileId: id, removed: false, file: meta });
      }
      return cloneMeta(meta);
    },

    seedFile(input: FakeSeedFileInput): DriveFileMeta {
      const id = input.id ?? nextId('file');
      const now = input.modifiedTime ?? new Date().toISOString();
      const bytes =
        input.contentBytes !== undefined
          ? new Uint8Array(input.contentBytes)
          : new TextEncoder().encode(input.contentMd ?? '');
      const mimeType =
        input.mimeType ??
        (input.name.toLowerCase().endsWith('.md') ? 'text/markdown' : 'application/octet-stream');
      const md5 =
        input.md5Checksum !== undefined
          ? input.md5Checksum
          : bytes.byteLength === 0
            ? null
            : computeMd5(bytes);

      const meta: DriveFileMeta = {
        id,
        name: input.name,
        mimeType,
        parents: [input.parentId],
        trashed: input.trashed ?? false,
        sizeBytes: bytes.byteLength,
        md5Checksum: md5,
        headRevisionId: nextRev(),
        modifiedTime: now,
        driveId: input.driveId ?? null,
      };
      files.set(id, { meta, contentBytes: bytes });
      if (input.recordChange) {
        recordChange({ fileId: id, removed: false, file: meta });
      }
      return cloneMeta(meta);
    },

    externalUpdateFile(fileId: string, input: FakeExternalUpdateInput): DriveFileMeta {
      const stored = files.get(fileId);
      if (!stored) {
        throw new AppError('NOT_FOUND', `Fake drive file not found: ${fileId}`);
      }
      let contentChanged = false;
      if (input.contentBytes !== undefined) {
        stored.contentBytes = new Uint8Array(input.contentBytes);
        contentChanged = true;
      } else if (input.contentMd !== undefined) {
        stored.contentBytes = new TextEncoder().encode(input.contentMd);
        contentChanged = true;
      }

      if (input.name !== undefined) {
        stored.meta.name = input.name;
      }
      if (input.parents !== undefined) {
        stored.meta.parents = [...input.parents];
      } else if (input.parentId !== undefined) {
        stored.meta.parents = [input.parentId];
      }
      if (input.trashed !== undefined) {
        stored.meta.trashed = input.trashed;
      }
      if (input.mimeType !== undefined) {
        stored.meta.mimeType = input.mimeType;
      }

      if (contentChanged) {
        stored.meta.sizeBytes = stored.contentBytes.byteLength;
        stored.meta.headRevisionId = nextRev();
        stored.meta.md5Checksum =
          input.md5Checksum !== undefined
            ? input.md5Checksum
            : stored.contentBytes.byteLength === 0
              ? null
              : computeMd5(stored.contentBytes);
      } else if (input.md5Checksum !== undefined) {
        stored.meta.md5Checksum = input.md5Checksum;
      }

      stored.meta.modifiedTime = input.modifiedTime ?? new Date().toISOString();
      recordChange({ fileId, removed: false, file: stored.meta });
      return cloneMeta(stored.meta);
    },

    moveFile(fileId: string, newParentId: string): DriveFileMeta {
      return gateway.externalUpdateFile(fileId, { parentId: newParentId });
    },

    renameFile(fileId: string, newName: string): DriveFileMeta {
      return gateway.externalUpdateFile(fileId, { name: newName });
    },

    trashFile(fileId: string): DriveFileMeta {
      return gateway.externalUpdateFile(fileId, { trashed: true });
    },

    deleteFile(fileId: string): void {
      files.delete(fileId);
      recordChange({ fileId, removed: true, file: null });
    },

    async getStartPageToken(): Promise<string> {
      return String(changes.length + 1);
    },

    async listChanges(pageToken: string): Promise<DriveChangesPage> {
      const startIndex = Math.max(0, Number.parseInt(pageToken, 10) - 1);
      const slice = changes.slice(startIndex).map((item) => ({
        fileId: item.fileId,
        removed: item.removed,
        file: item.file ? cloneMeta(item.file) : null,
      }));
      return {
        changes: slice,
        nextPageToken: null,
        newStartPageToken: String(changes.length + 1),
      };
    },

    async listChildren(folderId: string): Promise<DriveChildrenPage> {
      const matched: DriveFileMeta[] = [];
      for (const stored of files.values()) {
        if (!stored.meta.trashed && stored.meta.parents.includes(folderId)) {
          matched.push(cloneMeta(stored.meta));
        }
      }
      return {
        files: matched,
        nextPageToken: null,
      };
    },

    async getFileMeta(fileId: string): Promise<DriveFileMeta | null> {
      const stored = files.get(fileId);
      if (!stored) {
        return null;
      }
      return cloneMeta(stored.meta);
    },

    async downloadFileText(fileId: string): Promise<string> {
      const stored = files.get(fileId);
      if (!stored) {
        throw new AppError('NOT_FOUND', `Drive file not found: ${fileId}`);
      }
      downloadTextCalls += 1;
      return new TextDecoder().decode(stored.contentBytes);
    },

    async downloadFileBytes(fileId: string): Promise<Uint8Array> {
      const stored = files.get(fileId);
      if (!stored) {
        throw new AppError('NOT_FOUND', `Drive file not found: ${fileId}`);
      }
      downloadBytesCalls += 1;
      return new Uint8Array(stored.contentBytes);
    },

    async createFolder(input: DriveCreateFolderInput): Promise<DriveFileMeta> {
      return gateway.seedFolder({
        name: input.name,
        parentId: input.parentId,
        recordChange: true,
      });
    },

    async createMarkdownFile(input: DriveCreateMarkdownFileInput): Promise<DriveFileMeta> {
      return gateway.seedFile({
        name: input.name,
        parentId: input.parentId,
        mimeType: 'text/markdown',
        contentMd: input.contentMd,
        recordChange: true,
      });
    },

    async updateMarkdownFile(input: DriveUpdateMarkdownFileInput): Promise<DriveFileMeta> {
      if (gateway.onBeforeUpdate) {
        await gateway.onBeforeUpdate(input.fileId);
      }
      const stored = files.get(input.fileId);
      if (!stored) {
        throw new AppError('NOT_FOUND', `Drive file not found: ${input.fileId}`);
      }
      return gateway.externalUpdateFile(input.fileId, { contentMd: input.contentMd });
    },
  };

  return gateway;
}
