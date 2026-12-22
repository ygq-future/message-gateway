import type { GuardFetch } from './download';
import { GuardModelError } from './model-store';
import type { GuardModelSource } from './contracts';

export interface GuardDownloadResult {
  readonly installed: boolean;
  readonly error: 'download' | 'verification' | null;
  readonly aborted: boolean;
}

export interface GuardDownloadHost {
  readonly source: GuardModelSource;
  readonly dataDir: string;
  readonly fetchImpl: GuardFetch | undefined;
  onError(error: unknown): void;
  onProgress?(): void;
  onSettled(result: GuardDownloadResult): void;
}

/**
 * Owns one official-source download at a time: AbortController, byte progress and terminal result.
 * The manager keeps the settings/model state; this controller only streams and reports.
 */
export class GuardDownloadController {
  private readonly host: GuardDownloadHost;
  private task: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private received = 0;

  constructor(host: GuardDownloadHost) {
    this.host = host;
  }

  get active(): boolean {
    return this.task !== null;
  }

  get receivedBytes(): number {
    return this.received;
  }

  start(): void {
    if (this.task) return;
    const controller = new AbortController();
    this.controller = controller;
    this.received = 0;
    this.task = this.run(controller).finally(() => {
      this.task = null;
      this.controller = null;
    });
  }

  abort(): void {
    this.controller?.abort();
  }

  wait(): Promise<void> | null {
    return this.task;
  }

  private async run(controller: AbortController): Promise<void> {
    const { source, dataDir } = this.host;
    try {
      await source.download({
        dataDir,
        ...(this.host.fetchImpl ? { fetchImpl: this.host.fetchImpl } : {}),
        signal: controller.signal,
        onProgress: (receivedBytes) => {
          this.received = receivedBytes;
          this.host.onProgress?.();
        },
        onError: (error) => this.host.onError(error),
      });
      const installed = source.isInstalled(dataDir);
      if (installed) {
        this.received = source.totalBytes;
        this.host.onSettled({ installed: true, error: null, aborted: false });
        return;
      }
      this.host.onError(new Error('AstrLink Guard download finished without a verified install'));
      this.host.onSettled({ installed: false, error: 'verification', aborted: false });
    } catch (error) {
      const installed = source.isInstalled(dataDir);
      if (controller.signal.aborted) {
        this.host.onSettled({ installed, error: null, aborted: true });
        return;
      }
      this.received = 0;
      this.host.onError(error);
      this.host.onSettled({
        installed,
        error:
          error instanceof GuardModelError && error.kind === 'verification'
            ? 'verification'
            : 'download',
        aborted: false,
      });
    }
  }
}
