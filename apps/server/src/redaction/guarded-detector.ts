import type { DetectedSpan, RedactionDetector, SyncRedactionDetector } from './types';

export interface GuardedDetectorOptions {
  /** Deterministic rule detector; always answers synchronously and never fails soft. */
  regex: SyncRedactionDetector;
  /** Resolved per call so enable/install/idle-unload changes apply without rebuilding the chain. */
  guard: () => RedactionDetector | undefined;
  /** Observes model failures so operators see degraded status instead of silent drift. */
  onGuardError?: (error: unknown) => void;
}

function isWhitespaceOnly(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    if (code < 128) return false;
    if (!/\s/.test(text[i]!)) return false;
  }
  return true;
}

/** True when deterministic regex spans already cover every non-whitespace character in `text`. */
function isFullyCoveredBySpans(text: string, spans: readonly DetectedSpan[]): boolean {
  if (spans.length === 0) return isWhitespaceOnly(text, 0, text.length);
  const ordered =
    spans.length === 1 ? spans : [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  let cursor = 0;
  for (const span of ordered) {
    if (span.start > cursor && !isWhitespaceOnly(text, cursor, span.start)) {
      return false;
    }
    if (span.end > cursor) cursor = span.end;
  }
  return isWhitespaceOnly(text, cursor, text.length);
}

/**
 * Regex-first detector with an optional local model layer.
 *
 * Without an installed/enabled model — or when deterministic rules already cover the entire
 * non-whitespace input — it returns the regex spans synchronously. With a model it unions both
 * span sets and degrades to regex-only whenever inference throws, so delivery never blocks on
 * the detector.
 */
export class GuardedRedactionDetector implements RedactionDetector {
  readonly id = 'guarded';
  private readonly options: GuardedDetectorOptions;

  constructor(options: GuardedDetectorOptions) {
    this.options = options;
  }

  detect(text: string): DetectedSpan[] | Promise<DetectedSpan[]> {
    const regexSpans = this.options.regex.detect(text);
    if (text.length === 0 || isFullyCoveredBySpans(text, regexSpans)) return regexSpans;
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
