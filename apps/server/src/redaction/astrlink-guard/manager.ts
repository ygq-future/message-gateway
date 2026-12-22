import path from 'node:path';
import { GUARD_RETRY_COOLDOWN_MS, GUARD_TEST_LIMIT } from '@mg/shared/contracts';
import {
  guardEntityByLabel,
  type GuardInstallation,
  type GuardRemoteProbeResult,
  type GuardSettings,
  type GuardStatus,
  type GuardTestResult,
} from '@mg/shared/contracts';
import {
  GuardUnavailableError,
  type AstrLinkGuardDetector,
  type GuardInferenceModule,
  type GuardManagerOptions,
  type GuardModelSource,
  type GuardTimerHandle,
  type GuardTimers,
} from './contracts';
import { defaultGuardModelSource, defaultTimers, importInference } from './defaults';
import type { GuardFetch } from './download';
import { GuardDownloadController, type GuardDownloadResult } from './download-controller';
import type { GuardModel } from './inference';
import { detectRemoteGuard, probeRemoteGuard } from './remote';
import {
  ensureGuardModelDirSync,
  GUARD_MODEL_FILES,
  GuardModelError,
  guardModelDir,
  guardModelFileUrl,
  invalidateGuardModelInstall,
  type GuardModelBuffers,
} from './model-store';
import { PlaceholderVault } from '../placeholder-vault';
import type { DetectedSpan } from '../types';

/** Bounded backoff after ORT load/inference failures to avoid re-reading 39 MB per field. */

/**
 * Owns the optional AstrLink Guard model lifecycle: verification of manually placed weights, lazy
 * load on the first AI-bound detection, idle unload/residency, explicit retry, deletion, and
 * graceful degradation. Nothing is read from disk or imported until a load is actually needed.
 *
 * The installed flag is cached at construction and republished after install/delete, so
 * enable/install checks on the request path never stat the model files; the first detection still
 * reads the verified weights once to load them.
 */
export class GuardManager implements AstrLinkGuardDetector {
  readonly id = 'astrlink-guard';

  private readonly dataDir: string;
  private readonly source: GuardModelSource;
  private readonly remoteFetch: GuardFetch;
  private readonly loadInference: () => Promise<GuardInferenceModule>;
  private readonly fetchImpl?: GuardFetch;
  private readonly timers: GuardTimers;
  private readonly now: () => number;
  private readonly onError: ((error: unknown) => void) | undefined;
  private readonly onStatusChange: ((status: GuardStatus) => void) | undefined;
  private lastProgressEmitMs = 0;

  private settings: GuardSettings;
  private model: GuardModel | null = null;
  private installed: boolean;
  private retryAt: number | null = null;
  private loadTask: Promise<GuardModel | null> | null = null;
  private installTask: Promise<void> | null = null;
  private deleteTask: Promise<void> | null = null;
  private readonly downloadController: GuardDownloadController;

  private idleTimer: GuardTimerHandle | null = null;
  private activeDetections = 0;
  private detectionWaiters: Array<() => void> = [];
  private error: GuardStatus['error'] = null;
  private deleting = false;
  private closed = false;
  constructor(dataDir: string, settings: GuardSettings, options?: GuardManagerOptions) {
    this.dataDir = dataDir;
    this.settings = { ...settings };
    this.source = options?.source ?? defaultGuardModelSource;
    this.remoteFetch = options?.remoteFetchImpl ?? options?.fetchImpl ?? fetch;
    this.fetchImpl = options?.fetchImpl;
    this.loadInference = options?.loadInference ?? importInference;
    this.timers = options?.timers ?? defaultTimers;
    this.now = options?.now ?? Date.now;
    this.onError = options?.onError;
    this.onStatusChange = options?.onStatusChange;
    this.installed = this.source.isInstalled(dataDir);
    this.downloadController = new GuardDownloadController({
      source: this.source,
      dataDir: this.dataDir,
      fetchImpl: options?.fetchImpl,
      onError: (error) => this.reportError(error),
      onProgress: () => this.emitProgress(),
      onSettled: (result) => this.handleDownloadSettled(result),
    });

    // A persisted resident local guard starts loading with the process; finite idle policies stay
    // lazy until the first request needs the model. Remote mode requires no local warmup.
    if (
      this.settings.enabled &&
      !this.hasRemote &&
      this.settings.idleMs === null &&
      this.installed
    ) {
      this.startWarmup();
    }
  }

  private get hasRemote(): boolean {
    return Boolean(this.settings.remoteUrl);
  }

  private get available(): boolean {
    return this.installed || this.hasRemote;
  }

  /** Enabled managers backed by either verified local weights or a remote URL expose a detector. */
  get detector(): AstrLinkGuardDetector | undefined {
    if (!this.settings.enabled || !this.available || this.retryBlocked()) return undefined;
    return this;
  }

  /** Absolute pinned revision directory and canonical official links for manual placement. */
  installation(): GuardInstallation {
    let directory: string;
    try {
      directory = path.resolve(ensureGuardModelDirSync(this.dataDir));
    } catch (error) {
      this.reportError(error);
      directory = path.resolve(guardModelDir(this.dataDir));
    }
    return {
      directory,
      files: GUARD_MODEL_FILES.map((file) => ({
        name: file.name,
        size: file.size,
        url: guardModelFileUrl(file.name),
      })),
    };
  }

  configure(settings: GuardSettings): void {
    const previous = this.settings;
    const nextRemote = Boolean(settings.remoteUrl);
    // Enabling without verified local weights or an external URL is refused.
    const enabled = settings.enabled && (this.installed || nextRemote);
    const wasEnabled = previous.enabled;
    const remoteChanged = previous.remoteUrl !== settings.remoteUrl;
    this.settings = { ...settings, enabled };

    if (!enabled) {
      if (wasEnabled || remoteChanged) {
        this.clearRetry();
        if (this.error !== 'delete') this.error = null;
      }
      this.clearIdle();
      this.emitStatus();
      void this.unload();
      return;
    }

    if (nextRemote) {
      if (!wasEnabled || remoteChanged) {
        this.clearRetry();
        if (this.error !== 'delete') this.error = null;
      }
      this.clearIdle();
      this.emitStatus();
      void this.unload();
      return;
    }

    if (!wasEnabled || remoteChanged) {
      this.clearRetry();
      if (this.error !== 'delete') this.error = null;
      this.emitStatus();
      this.startWarmup();
      return;
    }

    if (this.settings.idleMs === null) {
      this.clearIdle();
      if (!this.model) this.startWarmup();
      else this.emitStatus();
      return;
    }
    if (this.model) this.scheduleIdle();
    this.emitStatus();
  }

  status(): GuardStatus {
    const state: GuardStatus['state'] = this.downloadController.active
      ? 'downloading'
      : this.hasRemote
        ? this.error === 'inference' || this.error === 'delete'
          ? 'error'
          : this.settings.enabled
            ? 'ready'
            : 'installed'
        : this.loadTask
          ? 'loading'
          : this.model
            ? 'ready'
            : this.error
              ? 'error'
              : this.installed
                ? 'installed'
                : 'missing';
    return {
      settings: { ...this.settings },
      state,
      installed: this.installed,
      receivedBytes: this.downloadController.active
        ? this.downloadController.receivedBytes
        : this.installed
          ? this.source.totalBytes
          : 0,
      totalBytes: this.source.totalBytes,
      error: this.error,
    };
  }

  /**
   * Verify operator-placed pinned files and publish the manifest. Missing/corrupt weights are
   * reported through `status().error`; this never fetches and never throws so the admin route can
   * always answer with the status the next action depends on. Use `download()` for the official
   * source.
   */
  install(): Promise<void> {
    if (this.closed || this.deleting) return Promise.resolve();
    if (this.downloadController.active) return Promise.resolve();
    if (this.installTask) return this.installTask;
    const task = this.runInstall().finally(() => {
      this.installTask = null;
    });
    this.installTask = task;
    return task;
  }

  private async runInstall(): Promise<void> {
    if (this.deleteTask) await this.deleteTask;
    if (this.closed || this.deleting) return;
    this.clearRetry();
    this.error = null;
    try {
      await this.source.install(this.dataDir);
      this.installed = this.source.isInstalled(this.dataDir);
      if (!this.installed) {
        this.error = 'verification';
        this.reportError(new Error('AstrLink Guard install did not publish a verified manifest'));
        this.emitStatus();
        return;
      }
      this.emitStatus();
      if (this.settings.enabled) this.startWarmup();
    } catch (error) {
      this.installed = this.source.isInstalled(this.dataDir);
      this.error = 'verification';
      this.reportError(error);
      this.emitStatus();
    }
  }

  /**
   * Starts (or joins) a background download and resolves once it is running; progress and the
   * terminal outcome are exposed through `status()`, so the admin route never blocks on 39 MB.
   */
  download(): Promise<void> {
    if (this.closed || this.deleting) return Promise.resolve();
    if (this.installTask || this.downloadController.active) return Promise.resolve();
    this.installed = this.source.isInstalled(this.dataDir);
    if (this.installed) return Promise.resolve();
    this.clearRetry();
    this.error = null;
    this.startDownload();
    return Promise.resolve();
  }

  private startDownload(): void {
    if (this.closed || this.deleting || this.downloadController.active) return;
    this.error = null;
    this.lastProgressEmitMs = 0;
    this.downloadController.start();
    this.emitStatus();
  }

  private handleDownloadSettled(result: GuardDownloadResult): void {
    this.installed = result.installed;
    if (result.aborted) {
      this.emitStatus();
      return;
    }
    if (result.error === 'verification') {
      this.error = 'verification';
      this.invalidateInstall();
      this.emitStatus();
      return;
    }
    if (result.error === 'download') {
      this.error = 'download';
      this.emitStatus();
      return;
    }
    this.error = null;
    this.clearRetry();
    this.emitStatus();
    if (this.settings.enabled) this.startWarmup();
  }

  /**
   * Clear the failure cooldown and warm the installed model again. Resolves once loading has
   * started; progress and the terminal outcome stay observable through `status()`.
   */
  probeRemote(url: string): Promise<GuardRemoteProbeResult> {
    return probeRemoteGuard(url, { fetchImpl: this.remoteFetch, now: this.now });
  }

  async retry(): Promise<void> {
    if (this.closed || this.deleting) return;
    this.clearRetry();
    if (!this.settings.enabled) return;
    if (this.settings.remoteUrl) {
      this.error = null;
      const probe = await this.probeRemote(this.settings.remoteUrl);
      if (!probe.available) {
        this.error = 'inference';
        this.scheduleRetry();
      }
      this.emitStatus();
      return;
    }
    if (!this.installed) return;
    this.error = null;
    this.startWarmup();
  }

  /**
   * Recognition test against the active local or external AstrLink Guard detector. Throws typed
   * refusals so the admin route can map them without exposing paths, raw text or internals.
   */
  async test(text: string): Promise<GuardTestResult> {
    if (text.length > GUARD_TEST_LIMIT) {
      throw new RangeError(`AstrLink Guard test text exceeds ${GUARD_TEST_LIMIT} characters`);
    }
    if (this.closed || this.deleting) {
      throw new GuardUnavailableError('missing', 'AstrLink Guard is shutting down');
    }
    if (!this.settings.enabled) {
      throw new GuardUnavailableError('disabled', 'AstrLink Guard is disabled');
    }
    if (!this.available) {
      throw new GuardUnavailableError('missing', 'AstrLink Guard model is not installed');
    }
    if (this.retryBlocked()) {
      throw new GuardUnavailableError('cooldown', 'AstrLink Guard is cooling down after a failure');
    }

    const spans = await this.runDetection(text);
    if (spans === null) {
      if (this.closed || this.deleting) {
        throw new GuardUnavailableError('missing', 'AstrLink Guard is shutting down');
      }
      if (!this.settings.enabled) {
        throw new GuardUnavailableError('disabled', 'AstrLink Guard was disabled');
      }
      if (!this.available || this.error === 'verification') {
        throw new GuardUnavailableError('verification', 'AstrLink Guard model failed verification');
      }
      throw new Error('AstrLink Guard test failed');
    }

    const vault = new PlaceholderVault();
    try {
      const protectedText = vault.protect(text, spans);
      return { text: protectedText.text, spans: protectedText.spans };
    } finally {
      vault.destroy();
    }
  }

  private filterSkippedSpans(
    spans: DetectedSpan[],
    skipLabels: GuardSettings['skipLabels'],
  ): DetectedSpan[] {
    if (!skipLabels?.length || !spans.length) return spans;
    return spans.filter(
      (span) => !skipLabels.some((label) => guardEntityByLabel[label] === span.type),
    );
  }

  /**
   * Shared detection operation for the pipeline and the admin test: handles both remote HTTP
   * detection and local ONNX lease management. Returns null on any failure without masking it.
   */
  private async runDetection(text: string): Promise<DetectedSpan[] | null> {
    if (
      this.closed ||
      this.deleting ||
      !this.settings.enabled ||
      !this.available ||
      this.retryBlocked()
    ) {
      return null;
    }

    const remoteUrl = this.settings.remoteUrl;
    if (remoteUrl) {
      const { threshold, skipLabels } = this.settings;
      try {
        const spans = await detectRemoteGuard(remoteUrl, text, threshold, {
          fetchImpl: this.remoteFetch,
        });
        if (this.closed || this.deleting || !this.settings.enabled) return null;
        if (this.error === 'load' || this.error === 'inference') {
          this.error = null;
          this.emitStatus();
        }
        this.clearRetry();
        return this.filterSkippedSpans(spans, skipLabels);
      } catch (error) {
        this.error = 'inference';
        this.scheduleRetry();
        this.reportError(error);
        this.emitStatus();
        return null;
      }
    }

    // Hold the lease before the first await so an idle/disable unload cannot release the model
    // between `ensureLoaded` and `model.detect`.
    this.clearIdle();
    this.activeDetections += 1;
    let failed = false;
    let stage: 'load' | 'inference' = 'load';
    try {
      const model = await this.ensureLoaded();
      if (!model || this.closed || this.deleting || !this.settings.enabled || !this.installed) {
        return null;
      }
      stage = 'inference';
      const { threshold, skipLabels } = this.settings;
      const spans = await model.detect(text, threshold);
      if (this.error === 'load' || this.error === 'inference') {
        this.error = null;
        this.emitStatus();
      }
      this.clearRetry();
      return this.filterSkippedSpans(spans, skipLabels);
    } catch (error) {
      failed = true;
      if (stage === 'load') {
        this.failOrtLoad(error);
      } else {
        this.error = 'inference';
        this.scheduleRetry();
        this.reportError(error);
        this.emitStatus();
      }
      return null;
    } finally {
      this.activeDetections -= 1;
      if (this.activeDetections === 0) {
        for (const resolve of this.detectionWaiters.splice(0)) resolve();
      }
      if (failed) {
        void this.unload();
      } else {
        this.scheduleIdle();
      }
    }
  }

  /** Cancels local model work, releases the local model, and removes local weight files. */
  delete(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.hasRemote) {
      this.settings = { ...this.settings, enabled: false };
    }
    this.clearRetry();
    this.clearIdle();
    this.downloadController.abort();
    if (this.deleteTask) return this.deleteTask;
    const task = this.runDelete().finally(() => {
      this.deleteTask = null;
    });
    this.deleteTask = task;
    return task;
  }

  private async runDelete(): Promise<void> {
    this.deleting = true;
    try {
      if (this.installTask) await this.installTask;
      const download = this.downloadController.wait();
      if (download) await download;
      if (this.loadTask) await this.loadTask;
      await this.unload();
      try {
        await this.source.remove(this.dataDir);
        this.installed = false;
        this.error = null;
      } catch (error) {
        this.installed = this.source.isInstalled(this.dataDir);
        this.error = 'delete';
        this.reportError(error);
      }
    } finally {
      this.deleting = false;
      this.emitStatus();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearIdle();
    this.downloadController.abort();
    if (this.installTask) await this.installTask;
    const download = this.downloadController.wait();
    if (download) await download;
    if (this.loadTask) await this.loadTask;
    if (this.deleteTask) await this.deleteTask;
    await this.unload();
  }

  /**
   * Async detection used by the pipeline. Never throws: load/inference failures surface through
   * `status().error` and resolve to `[]`, letting regex redaction continue.
   */
  async detect(text: string): Promise<DetectedSpan[]> {
    return (await this.runDetection(text)) ?? [];
  }

  /** Starts (or joins) a background load, resolving once it finishes. */
  private ensureLoaded(): Promise<GuardModel | null> {
    if (this.model) return Promise.resolve(this.model);
    if (this.loadTask) return this.loadTask;
    const task = this.load().finally(() => {
      this.loadTask = null;
      this.emitStatus();
    });
    this.loadTask = task;
    this.emitStatus();
    return task;
  }

  private async load(): Promise<GuardModel | null> {
    let inference: GuardInferenceModule;
    try {
      inference = await this.loadInference();
    } catch (error) {
      if (this.closed || this.deleting || !this.settings.enabled) return null;
      this.failOrtLoad(error);
      return null;
    }

    let files: GuardModelBuffers;
    try {
      files = await this.source.read(this.dataDir);
    } catch (error) {
      if (this.closed || this.deleting || !this.settings.enabled) return null;
      if (error instanceof GuardModelError && error.kind === 'verification') {
        this.failVerification(error);
      } else {
        // The cached flag may be stale if files vanished or became unreadable; re-check the disk
        // before deciding whether a cooldown retry is worthwhile.
        this.installed = this.source.isInstalled(this.dataDir);
        this.error = 'load';
        if (this.installed) {
          this.scheduleRetry();
        } else {
          this.clearRetry();
        }
        this.reportError(error);
      }
      return null;
    }

    if (this.closed || this.deleting || !this.settings.enabled || !this.installed) {
      return null;
    }

    let model: GuardModel;
    try {
      model = await inference.loadModel(files, {
        dataDir: this.dataDir,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      });
    } catch (error) {
      if (this.closed || this.deleting || !this.settings.enabled) return null;
      this.failOrtLoad(error);
      return null;
    }

    if (this.closed || this.deleting || !this.settings.enabled || !this.installed) {
      await this.release(model);
      return null;
    }
    this.model = model;
    if (this.error === 'load' || this.error === 'inference') this.error = null;
    this.clearRetry();
    this.emitStatus();
    return model;
  }

  /** Start a background load for enabling transitions/residency and explicit retry. */
  private startWarmup(): void {
    if (
      this.closed ||
      this.deleting ||
      !this.settings.enabled ||
      !this.installed ||
      this.retryBlocked()
    ) {
      return;
    }
    void this.ensureLoaded()
      .then((model) => {
        if (model && this.settings.idleMs !== null) this.scheduleIdle();
      })
      .catch((error) => this.reportError(error));
  }

  /** ORT/module failure: valid files stay installed, but retries are bounded by the cooldown. */
  private failOrtLoad(error: unknown): void {
    this.error = 'load';
    this.scheduleRetry();
    this.reportError(error);
    this.emitStatus();
  }

  private failVerification(error: unknown): void {
    this.error = 'verification';
    this.installed = false;
    this.clearRetry();
    this.invalidateInstall();
    this.reportError(error);
    this.emitStatus();
  }

  private retryBlocked(): boolean {
    if (this.retryAt === null) return false;
    if (this.now() < this.retryAt) return true;
    this.retryAt = null;
    return false;
  }

  private scheduleRetry(): void {
    this.retryAt = this.now() + GUARD_RETRY_COOLDOWN_MS;
  }

  private clearRetry(): void {
    this.retryAt = null;
  }

  private async unload(): Promise<void> {
    this.clearIdle();
    if (this.activeDetections > 0) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.detectionWaiters.push(resolve);
      await promise;
    }
    const model = this.model;
    this.model = null;
    if (!model) return;
    await this.release(model);
    this.emitStatus();
  }

  private async release(model: GuardModel): Promise<void> {
    try {
      await model.release();
    } catch (error) {
      this.reportError(error);
    }
  }

  private invalidateInstall(): void {
    try {
      invalidateGuardModelInstall(this.dataDir);
    } catch (error) {
      this.reportError(error);
    }
  }

  private reportError(error: unknown): void {
    this.onError?.(error);
  }

  private emitStatus(): void {
    if (!this.onStatusChange) return;
    this.onStatusChange(this.status());
  }

  private emitProgress(): void {
    if (!this.onStatusChange) return;
    const nowMs = this.now();
    if (nowMs - this.lastProgressEmitMs < 250) return;
    this.lastProgressEmitMs = nowMs;
    this.onStatusChange(this.status());
  }

  private scheduleIdle(): void {
    this.clearIdle();
    const idleMs = this.settings.idleMs;
    if (idleMs === null) return;
    if (!this.model || this.activeDetections > 0 || this.closed || !this.settings.enabled) return;
    const handle = this.timers.setTimeout(() => {
      this.idleTimer = null;
      void this.idleUnload();
    }, idleMs);
    handle.unref?.();
    this.idleTimer = handle;
  }

  private async idleUnload(): Promise<void> {
    if (this.activeDetections > 0 || this.closed) return;
    await this.unload();
  }

  private clearIdle(): void {
    if (!this.idleTimer) return;
    this.timers.clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
