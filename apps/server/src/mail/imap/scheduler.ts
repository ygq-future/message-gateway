import { createSilentLogger, type ServiceLogger } from '@mg/shared';
import type { MailMonitoringSnapshot } from '@mg/shared/contracts';
import { eq } from 'drizzle-orm';
import { MAIL_POLLER_DEFAULTS } from '../defaults';
import { parseFoldersJson } from '../accounts';
import { mailAccounts, type MailCollectorDbHandle } from '../db';
import type { MailPoller, PollAccountResult } from './poller';
import { ImapConnectionError, type MailConnection } from './types';

export interface MailPollSchedulerOptions {
  db: MailCollectorDbHandle;
  poller: MailPoller;
  now?: () => number;
  tickIntervalMs?: number;
  logger?: ServiceLogger;
  onMonitoringChange?: (monitoring: Record<string, MailMonitoring>) => void;
  /** Emitted when an account stays unreachable past the reconnect backoff ceiling or the failure alert threshold. */
  onAccountUnreachable?: (info: MailUnreachableInfo) => void;
  /** Emitted when a previously failing account completes a successful poll. */
  onAccountReachable?: (accountId: string) => void;
}

export type MailUnreachableReason = 'backoff_exhausted' | 'polling_timeout';

export interface MailUnreachableInfo {
  accountId: string;
  reason: MailUnreachableReason;
  /** Last observed failure message for the account. */
  error: string | null;
  /** Epoch ms when the current failure streak started. */
  failingSinceMs: number;
}

interface AccountAlertHooks {
  onUnreachable?: (info: MailUnreachableInfo) => void;
  onReachable?: (accountId: string) => void;
}

export type MailMonitoring = MailMonitoringSnapshot;

interface Schedule {
  id: string;
  foldersJson: string;
  pollIntervalSeconds: number;
  proxyMode: string;
}

/** One selected folder per IDLE socket. A full sweep also covers unmonitored folders and missed EXISTS. */
export class AccountWatch {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly listeners = new Map<string, MailConnection>();
  private readonly pending = new Set<string>();
  private readonly closing = new Set<Promise<void>>();
  private readonly folders: string[];
  private readonly intervalMs: number;
  private nextSweep = 0;
  private retryAt = Infinity;
  private lastDisconnect = -Infinity;
  private socketLimit?: number;
  private retryDelay: number = MAIL_POLLER_DEFAULTS.tickIntervalMs;
  private pollingOnly = false;
  private running?: Promise<void>;
  private failingSince: number | null = null;
  private lastFailureError: string | null = null;
  private failureAlerted = false;

  constructor(
    readonly account: Schedule,
    private readonly poller: MailPoller,
    private readonly now: () => number,
    private readonly logger: ServiceLogger,
    private readonly alerts: AccountAlertHooks = {},
  ) {
    this.folders = [...new Set(parseFoldersJson(account.foldersJson))];
    const inbox = this.folders.findIndex((folder) => folder.toUpperCase() === 'INBOX');
    if (inbox > 0) this.folders.unshift(...this.folders.splice(inbox, 1));
    this.intervalMs = account.pollIntervalSeconds * 1000;
  }

  monitoring(): MailMonitoring {
    const folders: string[] = [];
    for (const [folder, connection] of this.listeners) {
      if (connection.idling) folders.push(folder);
    }
    if (folders.length) return { mode: 'idle', folders, total: this.folders.length };
    if (this.retryAt !== Infinity) return { mode: 'reconnecting' };
    if (this.running) return { mode: 'syncing' };
    if (this.listeners.size) return { mode: 'connecting' };
    return { mode: this.pollingOnly ? 'polling' : 'error' };
  }

  get(folder: string): MailConnection | undefined {
    return this.listeners.get(folder);
  }

  /** On a constrained server, use the last socket for overflow folders before parking it in IDLE. */
  async prepare(folders: Set<string>): Promise<void> {
    if (!this.socketLimit) return;
    const reserved = this.folders[this.socketLimit - 1];
    if (!reserved || !this.folders.slice(this.socketLimit).some((folder) => folders.has(folder)))
      return;
    const connection = this.listeners.get(reserved);
    if (connection) {
      this.listeners.delete(reserved);
      await this.close(connection);
    }
    folders.delete(reserved);
    folders.add(reserved);
  }

  retain(folder: string, connection: MailConnection): boolean {
    if (
      this.signal.aborted ||
      this.pollingOnly ||
      this.listeners.size >= MAIL_POLLER_DEFAULTS.maxIdleFolders ||
      !this.folders
        .slice(0, this.socketLimit ?? MAIL_POLLER_DEFAULTS.maxIdleFolders)
        .includes(folder)
    )
      return false;
    const watching = connection.watch?.(
      () => {
        if (this.listeners.get(folder) !== connection) return;
        this.pending.add(folder);
        void this.tick();
      },
      (error) => {
        if (this.listeners.get(folder) !== connection) return;
        this.logger.warn('scheduler', 'IMAP listener ended', {
          accountId: this.account.id,
          folder,
          error,
        });
        if (error.code === 'protocol_error') this.pollingOnly = true;
        void this.discard(folder, connection);
      },
    );
    if (!watching) {
      this.pollingOnly = true;
      return false;
    }
    this.listeners.set(folder, connection);
    return true;
  }

  async discard(folder: string, connection: MailConnection): Promise<void> {
    if (this.listeners.get(folder) !== connection) return;
    this.listeners.delete(folder);
    this.pending.delete(folder);
    if (!this.pollingOnly) {
      if (this.now() - this.lastDisconnect >= MAIL_POLLER_DEFAULTS.maxReconnectDelayMs) {
        this.retryDelay = MAIL_POLLER_DEFAULTS.tickIntervalMs;
      }
      this.lastDisconnect = this.now();
      this.retry();
    }
    const closing = this.close(connection);
    this.closing.add(closing);
    await closing;
    this.closing.delete(closing);
  }

  private retry(): void {
    if (this.retryAt !== Infinity) return;
    this.retryAt = this.now() + this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, MAIL_POLLER_DEFAULTS.maxReconnectDelayMs);
  }

  private checkSustainedFailure(): void {
    if (this.failingSince === null || this.failureAlerted) return;
    // Reconnect backoff is active; wait for the retry at the backoff ceiling to fail instead.
    if (this.retryAt !== Infinity) return;
    if (this.now() - this.failingSince < MAIL_POLLER_DEFAULTS.failureAlertMs) return;
    this.emitUnreachable('polling_timeout');
  }

  private recordFailure(now: number, error: string | null, reconnect: boolean): void {
    if (this.failingSince === null) this.failingSince = now;
    this.lastFailureError = error;
    if (reconnect && this.retryDelay >= MAIL_POLLER_DEFAULTS.maxReconnectDelayMs) {
      this.emitUnreachable('backoff_exhausted');
    } else if (now - this.failingSince >= MAIL_POLLER_DEFAULTS.failureAlertMs) {
      this.emitUnreachable('polling_timeout');
    }
  }

  private emitUnreachable(reason: MailUnreachableReason): void {
    if (this.failureAlerted || this.failingSince === null) return;
    this.failureAlerted = true;
    this.alerts.onUnreachable?.({
      accountId: this.account.id,
      reason,
      error: this.lastFailureError,
      failingSinceMs: this.failingSince,
    });
  }

  private recordSuccess(): void {
    if (this.failingSince === null) return;
    this.failingSince = null;
    this.lastFailureError = null;
    this.failureAlerted = false;
    this.alerts.onReachable?.(this.account.id);
  }

  tick(): Promise<void> {
    if (this.signal.aborted) return Promise.resolve();
    if (this.running) return this.running;
    this.checkSustainedFailure();
    if (!this.pending.size && this.now() < Math.min(this.nextSweep, this.retryAt))
      return Promise.resolve();
    this.running = this.drain().finally(() => {
      this.running = undefined;
      if (this.pending.size) void this.tick();
    });
    return this.running;
  }

  private async drain(): Promise<void> {
    do {
      const now = this.now();
      const periodic = now >= this.nextSweep;
      const reconnect = now >= this.retryAt;
      const full = periodic || reconnect;
      const folders = full ? this.folders : [...this.pending];
      this.pending.clear();
      if (periodic) {
        this.nextSweep = now + this.intervalMs;
        this.pollingOnly = false;
      }
      if (full) this.retryAt = Infinity;
      try {
        const result = await this.poller.pollAccount(this.account.id, {
          folders,
          watch: this,
          trigger: full ? 'poll' : 'idle',
        });
        const failed = result.folders.find((entry) => entry.status === 'error');
        if (failed) {
          this.recordFailure(now, failed.error ?? null, reconnect);
          if (reconnect) this.retry();
        } else {
          this.recordSuccess();
          if (periodic && this.retryAt === Infinity) {
            this.retryDelay = MAIL_POLLER_DEFAULTS.tickIntervalMs;
            this.socketLimit = undefined;
          }
        }
      } catch (error) {
        if (this.signal.aborted) return;
        this.logger.error('scheduler', 'Scheduled mailbox sync failed', {
          accountId: this.account.id,
          error,
        });
        const message = error instanceof Error ? error.message : String(error);
        if (
          error instanceof ImapConnectionError &&
          (error.code === 'connection_failed' ||
            error.code === 'timeout' ||
            error.code === 'proxy_error')
        ) {
          // A failed extra login must not tear down working subscriptions. Share the
          // last available slot on retry, then probe the normal budget at a later sweep.
          if (this.listeners.size && !this.socketLimit) this.socketLimit = this.listeners.size;
          this.recordFailure(now, message, reconnect);
          this.retry();
        } else {
          this.recordFailure(now, message, reconnect);
        }
      }
    } while (!this.signal.aborted && this.pending.size);
  }

  private async close(connection: MailConnection): Promise<void> {
    try {
      await connection.close();
    } catch (error) {
      this.logger.warn('scheduler', 'IMAP listener close failed', {
        accountId: this.account.id,
        error,
      });
    }
  }

  private async releaseListeners(): Promise<void> {
    const connections = [...this.listeners.values()];
    this.listeners.clear();
    this.pending.clear();
    await Promise.all(connections.map((connection) => this.close(connection)));
  }

  async stop(): Promise<void> {
    this.controller.abort();
    await Promise.all([this.releaseListeners(), this.running, ...this.closing]);
  }
}

/** Account work is serialized per mailbox and independent of the admin request lifecycle. */
export class MailPollScheduler {
  private readonly watches = new Map<string, AccountWatch>();
  private readonly closing = new Set<Promise<void>>();
  private readonly manualSyncing = new Set<string>();
  private readonly logger: ServiceLogger;
  private lastMonitoringSnapshot = '{}';
  private readonly now: () => number;
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly options: MailPollSchedulerOptions) {
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createSilentLogger('mail-collector');
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(
      () => void this.tick(),
      this.options.tickIntervalMs ?? MAIL_POLLER_DEFAULTS.tickIntervalMs,
    );
    void this.tick();
  }

  monitoring(): Record<string, MailMonitoring> {
    const snapshot: Record<string, MailMonitoring> = {};
    for (const [id, watch] of this.watches) {
      snapshot[id] = this.manualSyncing.has(id) ? { mode: 'syncing' } : watch.monitoring();
    }
    for (const id of this.manualSyncing) {
      if (!snapshot[id]) snapshot[id] = { mode: 'syncing' };
    }
    return snapshot;
  }

  private notifyMonitoringChange(): void {
    const monitoring = this.monitoring();
    const snapshot = JSON.stringify(monitoring);
    if (snapshot === this.lastMonitoringSnapshot) return;
    this.lastMonitoringSnapshot = snapshot;
    this.options.onMonitoringChange?.(monitoring);
  }

  refresh(accountId?: string): void {
    for (const [id, watch] of this.watches) {
      if (accountId ? id === accountId : watch.account.proxyMode === 'inherit')
        this.retire(id, watch);
    }
    if (this.timer) queueMicrotask(() => void this.tick());
    this.notifyMonitoringChange();
  }

  refreshAll(): void {
    for (const [id, watch] of this.watches) {
      this.retire(id, watch);
    }
    if (this.timer) queueMicrotask(() => void this.tick());
    this.notifyMonitoringChange();
  }

  async syncNow(accountId: string, folder?: string): Promise<PollAccountResult> {
    const watch = this.watches.get(accountId);
    this.manualSyncing.add(accountId);
    this.notifyMonitoringChange();
    try {
      return await this.options.poller.pollAccount(accountId, {
        folders: folder ? [folder] : undefined,
        watch,
        trigger: 'manual',
      });
    } catch (error) {
      if (watch?.signal.aborted)
        throw new ImapConnectionError('Mailbox session changed during sync', 'connection_failed');
      throw error;
    } finally {
      this.manualSyncing.delete(accountId);
      this.notifyMonitoringChange();
    }
  }

  private retire(id: string, watch: AccountWatch): void {
    this.watches.delete(id);
    const closing = watch.stop().finally(() => this.closing.delete(closing));
    this.closing.add(closing);
  }

  async tick(): Promise<void> {
    if (this.stopped) return;
    try {
      const accounts = this.options.db.db
        .select({
          id: mailAccounts.id,
          foldersJson: mailAccounts.foldersJson,
          pollIntervalSeconds: mailAccounts.pollIntervalSeconds,
          proxyMode: mailAccounts.proxyMode,
        })
        .from(mailAccounts)
        .where(eq(mailAccounts.enabled, true))
        .all();
      const enabled = new Set(accounts.map((account) => account.id));
      for (const [id, watch] of this.watches) {
        if (!enabled.has(id)) this.retire(id, watch);
      }
      await Promise.all(
        accounts.map((account) => {
          let watch = this.watches.get(account.id);
          if (!watch) {
            watch = new AccountWatch(account, this.options.poller, this.now, this.logger, {
              ...(this.options.onAccountUnreachable
                ? { onUnreachable: this.options.onAccountUnreachable }
                : {}),
              ...(this.options.onAccountReachable
                ? { onReachable: this.options.onAccountReachable }
                : {}),
            });
            this.watches.set(account.id, watch);
          }
          return watch.tick();
        }),
      );
      this.notifyMonitoringChange();
    } catch (error) {
      this.logger.error('scheduler', 'Mail scheduler tick failed', { error });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const [id, watch] of this.watches) this.retire(id, watch);
    await Promise.all(this.closing);
  }
}
