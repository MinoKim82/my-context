import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './modules/storage/db.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultStaticDir = resolve(currentDir, '../public');

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const dbPath = join(config.DATA_DIR, 'my-context.db');
  const db = openDatabase(dbPath);
  const staticDir = process.env.STATIC_DIR ?? defaultStaticDir;
  const app = buildApp({ db, config, staticDir });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down server');
    let exitCode = 0;
    try {
      await app.close();
    } catch (err) {
      app.log.error(err, 'Error during shutdown');
      exitCode = 1;
    } finally {
      try {
        db.close();
      } catch (err) {
        app.log.error(err, 'Error closing database');
        exitCode = 1;
      }
    }
    process.exit(exitCode);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await app.listen({ port: config.PORT, host: config.HOST });
  } catch (err) {
    app.log.error(err, 'Failed to start server');
    db.close();
    process.exit(1);
  }
}

void main();
