import type { CanonicalEvent } from '@mg/shared';
import type { PlaceholderVault } from './placeholder-vault';
import type { RedactionSpanReport } from '@mg/shared/contracts';
import type {
  DetectedSpan,
  FieldRedactionReport,
  RedactionDetector,
  SafeEventField,
} from './types';
import { compactTextUrls, mapCompactedSpanToOriginal, type CompactedText } from './url-compaction';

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

function protectCompacted(
  vault: PlaceholderVault,
  value: string,
  compacted: CompactedText,
  detected: readonly DetectedSpan[],
): { text: string; spans: RedactionSpanReport[] } {
  const origOffsets = compacted.origOffsets;
  if (!origOffsets) {
    return vault.protect(value, detected);
  }
  const mapped = detected.map((span) => mapCompactedSpanToOriginal(span, value, origOffsets));
  return vault.protect(value, [...mapped, ...compacted.spans]);
}

async function redactFullText(
  detector: RedactionDetector,
  vault: PlaceholderVault,
  value: string,
): Promise<{ text: string; spans: RedactionSpanReport[] }> {
  const compacted = compactTextUrls(value);
  const detected = await detector.detect(compacted.text);
  return protectCompacted(vault, value, compacted, detected);
}

/**
 * Redacts `content` across a head window and a tail window extended by `overlapChars` so secrets
 * straddling either cut boundary stay intact. Verbose URL tails are compacted before windowing
 * and detection so long tracking links neither waste NER passes nor crowd out body text.
 * Returns strictly scanned outbound text while reporting one unified span list indexed against
 * the original full `value`.
 */
async function redactContentWithWindow(
  detector: RedactionDetector,
  vault: PlaceholderVault,
  value: string,
  window: ContentRedactionWindow,
): Promise<{ text: string; spans: RedactionSpanReport[] }> {
  const compacted = compactTextUrls(value);
  const scanText = compacted.text;
  const origOffsets = compacted.origOffsets;

  if (scanText.length <= window.headChars + window.tailChars + window.overlapChars * 2) {
    const detected = await detector.detect(scanText);
    return protectCompacted(vault, value, compacted, detected);
  }

  const headWindowEnd = window.headChars + window.overlapChars;
  const tailWindowStart = scanText.length - window.tailChars - window.overlapChars;
  const [headDetected, tailDetected] = await Promise.all([
    detector.detect(scanText.slice(0, headWindowEnd)),
    detector.detect(scanText.slice(tailWindowStart)),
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
  let tailCut = scanText.length - window.tailChars;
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
    return protectCompacted(vault, value, compacted, merged);
  }

  const origHeadCut = origOffsets ? (origOffsets[headCut] ?? 0) : headCut;
  const origTailCut = origOffsets ? (origOffsets[tailCut] ?? value.length) : tailCut;

  const headSpans = merged
    .filter((span) => span.end <= headCut)
    .map((span) => (origOffsets ? mapCompactedSpanToOriginal(span, value, origOffsets) : span));
  const tailSpans = merged
    .filter((span) => span.start >= tailCut)
    .map((span) => {
      const orig = origOffsets ? mapCompactedSpanToOriginal(span, value, origOffsets) : span;
      return {
        ...orig,
        start: orig.start - origTailCut,
        end: orig.end - origTailCut,
      };
    });

  if (origOffsets) {
    for (let i = 0; i < compacted.spans.length; i += 1) {
      const pos = compacted.compactedPositions[i]!;
      const span = compacted.spans[i]!;
      if (pos < headCut) {
        headSpans.push(span);
      } else if (pos >= tailCut) {
        tailSpans.push({
          ...span,
          start: span.start - origTailCut,
          end: span.end - origTailCut,
        });
      }
    }
  }

  const headProtected = vault.protect(value.slice(0, origHeadCut), headSpans);
  const tailProtected = vault.protect(value.slice(origTailCut), tailSpans);
  const unifiedSpans = [
    ...headProtected.spans,
    ...tailProtected.spans.map((span) => ({
      ...span,
      start: span.start + origTailCut,
      end: span.end + origTailCut,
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
        : await redactFullText(detector, vault, value);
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
