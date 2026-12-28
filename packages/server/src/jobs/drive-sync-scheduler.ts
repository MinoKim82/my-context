import type { OAuthTokenStore } from '../modules/auth/index.js';
import type { VaultService } from '../modules/vault/index.js';

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

export interface SchedulerLogger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  debug?(obj: unknown, msg?: string): void;
}

export interface DriveSyncSchedulerOptions {
  vault: VaultService;
  oauthTokenStore: OAuthTokenStore;
  intervalMs?: number;
  logger?: SchedulerLogger;
}

export type DriveSyncTickOutcome = 'synced' | 'skipped' | 'busy' | 'error';

export class DriveSyncScheduler {
  private readonly vault: VaultService;
  private readonly oauthTokenStore: OAuthTokenStore;
  private readonly intervalMs: number;
  private readonly logger?: SchedulerLogger;

  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<DriveSyncTickOutcome> | null = null;

  constructor(options: DriveSyncSchedulerOptions) {
    const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new Error('DriveSyncScheduler intervalMs must be a positive finite number');
    }
    this.vault = options.vault;
    this.oauthTokenStore = options.oauthTokenStore;
    this.intervalMs = intervalMs;
    this.logger = options.logger;
  }

  get isRunning(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.intervalMs);
    this.timer.unref?.();
    this.logger?.info({ intervalMs: this.intervalMs }, 'Drive sync scheduler started');
  }

  async stop(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight !== null) {
      await this.inFlight;
    }
    this.logger?.info({}, 'Drive sync scheduler stopped');
  }

  async runOnce(): Promise<DriveSyncTickOutcome> {
    if (this.inFlight !== null) {
      return 'busy';
    }

    const oauthStatus = this.oauthTokenStore.getStatus();
    if (!oauthStatus.connected) {
      return 'skipped';
    }

    const syncStatus = this.vault.getSyncStatus();
    if (!syncStatus.rootFolderId) {
      return 'skipped';
    }

    const run = (async (): Promise<DriveSyncTickOutcome> => {
      try {
        const result = await this.vault.triggerSync({ full: false });
        this.logger?.info(
          {
            mode: result.mode,
            syncedCount: result.syncedCount,
            trashedCount: result.trashedCount,
          },
          'Scheduled Drive sync completed',
        );
        return 'synced';
      } catch (err) {
        this.logger?.error({ err }, 'Scheduled Drive sync failed');
        return 'error';
      }
    })();

    this.inFlight = run;
    try {
      return await run;
    } finally {
      this.inFlight = null;
    }
  }
}
