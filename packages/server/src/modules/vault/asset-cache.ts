import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const INLINE_ALLOWED_MIMES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

const INLINE_BLOCKED_EXTENSIONS = new Set<string>([
  '.svg',
  '.svgz',
  '.html',
  '.htm',
  '.xhtml',
  '.js',
  '.mjs',
  '.cjs',
  '.xml',
]);

export interface AssetMimeClassification {
  mimeType: string;
  inlineAllowed: boolean;
}

export function classifyAssetMime(mimeType: string, fileName?: string): AssetMimeClassification {
  const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream';
  const ext = fileName ? extname(fileName).toLowerCase() : '';
  if (ext !== '' && INLINE_BLOCKED_EXTENSIONS.has(ext)) {
    return { mimeType: normalizedMime, inlineAllowed: false };
  }
  return {
    mimeType: normalizedMime,
    inlineAllowed: INLINE_ALLOWED_MIMES.has(normalizedMime),
  };
}

function sanitizeKeyPart(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned === '' ? 'unknown' : cleaned;
}

export interface AssetCacheOptions {
  cacheDir: string;
  maxBytes?: number;
}

export interface AssetCacheGetOrFetchInput {
  fileId: string;
  md5Checksum: string | null;
  fetcher: () => Promise<Uint8Array>;
}

export interface AssetCacheResult {
  cacheKey: string;
  filePath: string;
  sizeBytes: number;
  cacheHit: boolean;
}

const DEFAULT_MAX_CACHE_BYTES = 256 * 1024 * 1024;

export class AssetCache {
  private readonly assetsDir: string;
  private readonly maxBytes: number;
  private readonly inFlight = new Map<string, Promise<AssetCacheResult>>();

  constructor(options: AssetCacheOptions) {
    this.assetsDir = join(options.cacheDir, 'assets');
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_CACHE_BYTES;
  }

  buildCacheKey(fileId: string, md5Checksum: string | null): string {
    const safeFileId = sanitizeKeyPart(fileId);
    const safeMd5 = sanitizeKeyPart(md5Checksum ?? 'no-md5');
    return `${safeFileId}_${safeMd5}`;
  }

  async getOrFetch(input: AssetCacheGetOrFetchInput): Promise<AssetCacheResult> {
    const cacheKey = this.buildCacheKey(input.fileId, input.md5Checksum);
    const targetPath = join(this.assetsDir, cacheKey);

    try {
      const existingStat = await stat(targetPath);
      if (existingStat.isFile()) {
        return {
          cacheKey,
          filePath: targetPath,
          sizeBytes: existingStat.size,
          cacheHit: true,
        };
      }
    } catch {
      // Cache miss; proceed to fetch.
    }

    const existingPromise = this.inFlight.get(cacheKey);
    if (existingPromise) {
      return existingPromise;
    }

    const fetchPromise = this.fetchAndStore(cacheKey, targetPath, input.fetcher).finally(() => {
      if (this.inFlight.get(cacheKey) === fetchPromise) {
        this.inFlight.delete(cacheKey);
      }
    });
    this.inFlight.set(cacheKey, fetchPromise);
    return fetchPromise;
  }

  private async fetchAndStore(
    cacheKey: string,
    targetPath: string,
    fetcher: () => Promise<Uint8Array>,
  ): Promise<AssetCacheResult> {
    await mkdir(this.assetsDir, { recursive: true });
    const bytes = await fetcher();
    const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpPath, bytes);
      await rename(tmpPath, targetPath);
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    }

    await this.evictIfOverLimit(cacheKey);

    return {
      cacheKey,
      filePath: targetPath,
      sizeBytes: bytes.byteLength,
      cacheHit: false,
    };
  }

  private async evictIfOverLimit(protectedKey: string): Promise<void> {
    if (this.maxBytes <= 0) {
      return;
    }

    const entries = await readdir(this.assetsDir, { withFileTypes: true });
    const files: Array<{ name: string; fullPath: string; size: number; mtimeMs: number }> = [];
    let totalSize = 0;

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith('.tmp')) {
        continue;
      }
      const fullPath = join(this.assetsDir, entry.name);
      try {
        const info = await stat(fullPath);
        totalSize += info.size;
        files.push({
          name: entry.name,
          fullPath,
          size: info.size,
          mtimeMs: info.mtimeMs,
        });
      } catch {
        // Ignore files removed concurrently.
      }
    }

    if (totalSize <= this.maxBytes) {
      return;
    }

    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const file of files) {
      if (totalSize <= this.maxBytes) {
        break;
      }
      if (file.name === protectedKey) {
        continue;
      }
      try {
        await unlink(file.fullPath);
        totalSize -= file.size;
      } catch {
        // Ignore files removed concurrently.
      }
    }
  }
}
