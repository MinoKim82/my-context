import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../modules/storage/db.js';

export interface RunBackupOptions {
  dbPath?: string;
  destPath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

export interface RunBackupResult {
  dbPath: string;
  destPath: string;
}

function formatBackupTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

export function parseBackupCliArgs(argv: readonly string[]): {
  dbPath?: string;
  destPath?: string;
} {
  let dbPath: string | undefined;
  let destPath: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) {
      continue;
    }
    if (arg === '--db') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --db option');
      }
      dbPath = value;
      i += 1;
    } else if (arg === '--out') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --out option');
      }
      destPath = value;
      i += 1;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unsupported option: ${arg}`);
    } else if (destPath === undefined) {
      destPath = arg;
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return { dbPath, destPath };
}

export async function runBackup(options: RunBackupOptions = {}): Promise<RunBackupResult> {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const dataDir = env.DATA_DIR && env.DATA_DIR.trim() !== '' ? env.DATA_DIR.trim() : './data';
  const defaultDbPath =
    env.DB_PATH && env.DB_PATH.trim() !== '' ? env.DB_PATH.trim() : join(dataDir, 'my-context.db');

  const dbPath = resolve(options.dbPath ?? defaultDbPath);
  const destPath = resolve(
    options.destPath ??
      join(dirname(dbPath), 'backups', `my-context-${formatBackupTimestamp(now())}.db`),
  );

  if (!existsSync(dbPath)) {
    throw new Error(`Source SQLite database does not exist: ${dbPath}`);
  }
  if (dbPath === destPath) {
    throw new Error('Backup destination path must differ from source database path');
  }

  const db = openDatabase(dbPath);
  try {
    await db.backup(destPath);
  } finally {
    db.close();
  }

  return { dbPath, destPath };
}

async function main(): Promise<void> {
  const args = parseBackupCliArgs(process.argv.slice(2));
  const result = await runBackup({
    dbPath: args.dbPath,
    destPath: args.destPath,
  });
  process.stdout.write(`SQLite backup created: ${result.destPath}\n`);
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  void main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`SQLite backup failed: ${message}\n`);
    process.exit(1);
  });
}
