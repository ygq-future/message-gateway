import type { GuardStatus } from '@mg/shared/contracts';
import type { DetectedSpan, RedactionDetector } from '../types';
import type { GuardDownloadOptions, GuardFetch } from './download';
import type { GuardModel } from './inference';
import type { GuardModelBuffers } from './model-store';

export interface GuardLoadOptions {
  dataDir?: string;
  fetchImpl?: GuardFetch;
  wasmDir?: string;
  numThreads?: number;
}

export interface GuardInferenceModule {
  loadModel(files: GuardModelBuffers, options?: GuardLoadOptions): Promise<GuardModel>;
}

/** Storage seam so lifecycle tests can run without 39 MB fixtures. */
export interface GuardModelSource {
  readonly totalBytes: number;
  isInstalled(dataDir: string): boolean;
  read(dataDir: string): Promise<GuardModelBuffers>;
  /** Verify the three files already placed by the operator and publish the install manifest. */
  install(dataDir: string): Promise<void>;
  /** Fetch missing/corrupt files from the official pinned source, reusing valid files. */
  download(options: GuardDownloadOptions): Promise<void>;
  remove(dataDir: string): Promise<void>;
}

export interface GuardTimerHandle {
  unref?: () => void;
}

export interface GuardTimers {
  setTimeout(callback: () => void, ms: number): GuardTimerHandle;
  clearTimeout(handle: GuardTimerHandle): void;
}

export interface GuardManagerOptions {
  fetchImpl?: GuardFetch;
  /** Direct fetch for custom external AstrLink Guard URLs (bypasses outbound internet proxy). */
  remoteFetchImpl?: GuardFetch;
  /** Lazy import seam; defaults to `import('./inference')` on first model load. */
  loadInference?: () => Promise<GuardInferenceModule>;
  source?: GuardModelSource;
  timers?: GuardTimers;
  /** Clock for the retry cooldown; tests inject a fake clock. */
  now?: () => number;
  /** Receives best-effort failures (release, cleanup, install anomalies) that status cannot carry. */
  onError?: (error: unknown) => void;
  /** Emitted whenever the observable GuardStatus changes (download progress is throttled). */
  onStatusChange?: (status: GuardStatus) => void;
}

export type GuardUnavailableCode = 'missing' | 'verification' | 'cooldown' | 'disabled';

/** Expected local-test refusal; callers map this to a non-2xx without exposing raw model state. */
export class GuardUnavailableError extends Error {
  readonly code: GuardUnavailableCode;

  constructor(code: GuardUnavailableCode, message: string) {
    super(message);
    this.name = 'GuardUnavailableError';
    this.code = code;
  }
}

/**
 * Precise plugin contract: an enabled + installed manager is an async `RedactionDetector` with a
 * stable id, so pipelines can depend on AstrLink Guard without knowing the lifecycle internals.
 */
export interface AstrLinkGuardDetector extends RedactionDetector {
  readonly id: 'astrlink-guard';
  detect(text: string): Promise<DetectedSpan[]>;
}
