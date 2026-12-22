import type { CanonicalEvent } from '@mg/shared';
import type { PlaceholderVault } from './placeholder-vault';
import type { RedactionSpanReport } from '@mg/shared/contracts';
import type {
  DetectedSpan,
  FieldRedactionReport,
  RedactionDetector,
  SafeEventField,
} from './types';

declare const AiSafeEventBrand: unique symbol;

/**
 * Compile-time privacy boundary: only redaction code can mint this type, and every `AiModule`
 * accepts this instead of a raw `CanonicalEvent`.
 */
export type AiSafeEvent = {
  readonly [AiSafeEventBrand]: true;
  readonly eventId: string;
  readonly sourceType: CanonicalEvent['sourceType'];
  readonly sourceKey: string;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly title: string;
  readonly content: string;
  readonly sender: {
    readonly name?: string;
    readonly address?: string;
    readonly platformId?: string;
  };
};

export interface AiSafeEventBuildResult {
  aiSafeEvent: AiSafeEvent;
  reports: FieldRedactionReport[];
}

/** Shared redaction bundle reused across Layer 1 (System One) and Layer 2 (Chat AI) within one event. */
export interface PreparedAiRedaction extends AiSafeEventBuildResult {
  vault: PlaceholderVault;
  redactionMs: number;
}

export interface ContentRedactionWindow {
  headChars: number;
  tailChars: number;
  /** Extra characters scanned past each cut boundary so cross-boundary secrets stay intact. */
  overlapChars: number;
}

/**
 * Redacts `content` across a head window and a tail window extended by `overlapChars` so secrets
 * straddling either cut boundary stay intact. Returns strictly scanned outbound text while
 * reporting one unified span list indexed against the original full `value`.
 */
async function redactContentWithWindow(
  detector: RedactionDetector,
  vault: PlaceholderVault,
  value: string,
  window: ContentRedactionWindow,
): Promise<{ text: string; spans: RedactionSpanReport[] }> {
  if (value.length <= window.headChars + window.tailChars + window.overlapChars * 2) {
    const spans = await detector.detect(value);
    return vault.protect(value, spans);
  }

  const headWindowEnd = window.headChars + window.overlapChars;
  const tailWindowStart = value.length - window.tailChars - window.overlapChars;
  const [headDetected, tailDetected] = await Promise.all([
    detector.detect(value.slice(0, headWindowEnd)),
    detector.detect(value.slice(tailWindowStart)),
  ]);
  const shiftedTail = tailDetected.map((span) => ({
    ...span,
    start: span.start + tailWindowStart,
    end: span.end + tailWindowStart,
  }));

  const seen = new Set<string>();
  const merged: DetectedSpan[] = [];
  for (const span of [...headDetected, ...shiftedTail]) {
    const key = `${span.start}:${span.end}:${span.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(span);
  }

  let headCut = window.headChars;
  let tailCut = value.length - window.tailChars;
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const span of merged) {
      if (span.start < headCut && span.end > headCut) {
        const nextHead = Math.min(span.end, tailCut);
        if (nextHead !== headCut) {
          headCut = nextHead;
          expanded = true;
        }
      }
      if (span.start < tailCut && span.end > tailCut) {
        const nextTail = Math.max(span.start, headCut);
        if (nextTail !== tailCut) {
          tailCut = nextTail;
          expanded = true;
        }
      }
    }
  }

  // If boundary expansion closed the gap completely, protect the whole scanned string once.
  if (headCut >= tailCut) {
    return vault.protect(value, merged);
  }

  const headSpans = merged.filter((span) => span.end <= headCut);
  const tailSpans = merged
    .filter((span) => span.start >= tailCut)
    .map((span) => ({
      ...span,
      start: span.start - tailCut,
      end: span.end - tailCut,
    }));
  const headProtected = vault.protect(value.slice(0, headCut), headSpans);
  const tailProtected = vault.protect(value.slice(tailCut), tailSpans);
  const unifiedSpans = [
    ...headProtected.spans,
    ...tailProtected.spans.map((span) => ({
      ...span,
      start: span.start + tailCut,
      end: span.end + tailCut,
    })),
  ];
  return {
    text: headProtected.text + tailProtected.text,
    spans: unifiedSpans,
  };
}

export async function buildAiSafeEvent(
  event: CanonicalEvent,
  detector: RedactionDetector,
  vault: PlaceholderVault,
  contentWindow?: ContentRedactionWindow,
): Promise<AiSafeEventBuildResult> {
  const reports: FieldRedactionReport[] = [];

  const redact = async (field: SafeEventField, value: string): Promise<string> => {
    const protectedValue =
      field === 'content' && contentWindow
        ? await redactContentWithWindow(detector, vault, value, contentWindow)
        : vault.protect(value, await detector.detect(value));
    if (protectedValue.spans.length > 0) {
      reports.push({ field, spans: protectedValue.spans });
    }
    return protectedValue.text;
  };

  const sender: { name?: string; address?: string; platformId?: string } = {};
  if (event.sender.name !== undefined) {
    sender.name = await redact('sender.name', event.sender.name);
  }
  if (event.sender.address !== undefined) {
    sender.address = await redact('sender.address', event.sender.address);
  }
  if (event.sender.platformId !== undefined) {
    sender.platformId = await redact('sender.platformId', event.sender.platformId);
  }

  const aiSafeEvent = {
    eventId: event.eventId,
    sourceType: event.sourceType,
    sourceKey: event.sourceKey,
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    title: await redact('title', event.title),
    content: await redact('content', event.content),
    sender,
  } as unknown as AiSafeEvent;

  return { aiSafeEvent, reports };
}
