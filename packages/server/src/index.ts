import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '@my-context/shared';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { DriveSyncScheduler } from './jobs/drive-sync-scheduler.js';
import { OAuthTokenStore, createGoogleOAuthClient } from './modules/auth/index.js';
import { openDatabase } from './modules/storage/db.js';
import { createHttpDriveGateway, createVaultService } from './modules/vault/index.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultStaticDir = resolve(currentDir, '../public');

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const dbPath = join(config.DATA_DIR, 'my-context.db');
  const cacheDir = join(config.DATA_DIR, 'cache');
  const db = openDatabase(dbPath);
  const staticDir = process.env.STATIC_DIR ?? defaultStaticDir;

  const googleOAuthClient = createGoogleOAuthClient();
  const oauthTokenStore = new OAuthTokenStore(db, config.TOKEN_ENCRYPTION_KEY);
  const driveGateway = createHttpDriveGateway({
    getAccessToken: async () => {
      if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) {
        throw new AppError(
          'DRIVE_UNAVAILABLE',
          'Google OAuth client credentials are not configured',
        );
      }
      return oauthTokenStore.getValidAccessToken(googleOAuthClient, {
        clientId: config.GOOGLE_CLIENT_ID,
        clientSecret: config.GOOGLE_CLIENT_SECRET,
      });
    },
  });
  const vaultService = createVaultService({
    db,
    drive: driveGateway,
    cacheDir,
    rootFolderId: config.DRIVE_ROOT_FOLDER_ID,
  });

  const app = buildApp({
    db,
    config,
    staticDir,
    googleOAuthClient,
    oauthTokenStore,
    driveGateway,
    vaultService,
    cacheDir,
  });

  const scheduler = new DriveSyncScheduler({
    vault: vaultService,
    oauthTokenStore,
    logger: app.log,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down server');
    let exitCode = 0;
    try {
      await scheduler.stop();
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
    scheduler.start();
  } catch (err) {
    app.log.error(err, 'Failed to start server');
    await scheduler.stop();
    db.close();
    process.exit(1);
  }
}

void main();
