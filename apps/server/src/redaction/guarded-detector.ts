import type { DetectedSpan, RedactionDetector, SyncRedactionDetector } from './types';

export interface GuardedDetectorOptions {
  /** Deterministic rule detector; always answers synchronously and never fails soft. */
  regex: SyncRedactionDetector;
  /** Resolved per call so enable/install/idle-unload changes apply without rebuilding the chain. */
  guard: () => RedactionDetector | undefined;
  /** Observes model failures so operators see degraded status instead of silent drift. */
  onGuardError?: (error: unknown) => void;
}

/**
 * Regex-first detector with an optional local model layer.
 *
 * Without an installed/enabled model it returns the regex spans synchronously, so the default
 * path keeps its original latency. With a model it unions both span sets and degrades to
 * regex-only whenever inference throws, so delivery never blocks on the detector.
 */
export class GuardedRedactionDetector implements RedactionDetector {
  readonly id = 'guarded';
  private readonly options: GuardedDetectorOptions;

  constructor(options: GuardedDetectorOptions) {
    this.options = options;
  }

  detect(text: string): DetectedSpan[] | Promise<DetectedSpan[]> {
    const regexSpans = this.options.regex.detect(text);
    if (text.length === 0) return regexSpans;
    const guard = this.options.guard();
    if (!guard) return regexSpans;
    return this.detectWithGuard(guard, text, regexSpans);
  }

  private async detectWithGuard(
    guard: RedactionDetector,
    text: string,
    regexSpans: DetectedSpan[],
  ): Promise<DetectedSpan[]> {
    try {
      const guardSpans = await guard.detect(text);
      return guardSpans.length === 0 ? regexSpans : [...regexSpans, ...guardSpans];
    } catch (error) {
      this.options.onGuardError?.(error);
      return regexSpans;
    }
  }
}
