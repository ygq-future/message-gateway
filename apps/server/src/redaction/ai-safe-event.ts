import type { CanonicalEvent } from '@mg/shared';
import { REDACTION_LIMITS, type RedactionSpanReport } from '@mg/shared/contracts';
import type { PlaceholderVault } from './placeholder-vault';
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

type MetadataField = Exclude<SafeEventField, 'content'>;

interface MetadataFieldInput {
  readonly field: MetadataField;
  readonly value: string;
  readonly compacted: CompactedText;
}

interface ContentDetectionPlan {
  readonly value: string;
  readonly compacted: CompactedText;
  readonly detected: readonly DetectedSpan[];
  readonly cut?: { readonly headCut: number; readonly tailCut: number };
}

const METADATA_PACK_SEPARATOR = '\n\n';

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

async function detectPackedMetadata(
  entries: readonly MetadataFieldInput[],
  detector: RedactionDetector,
): Promise<Map<MetadataField, DetectedSpan[]>> {
  const results = new Map<MetadataField, DetectedSpan[]>();
  if (entries.length === 0) return results;
  if (entries.length === 1) {
    const only = entries[0]!;
    results.set(only.field, await detector.detect(only.compacted.text));
    return results;
  }

  const segments: Array<{
    readonly entry: MetadataFieldInput;
    readonly start: number;
    readonly end: number;
  }> = [];
  const parts: string[] = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (i > 0) {
      parts.push(METADATA_PACK_SEPARATOR);
      offset += METADATA_PACK_SEPARATOR.length;
    }
    const start = offset;
    const text = entry.compacted.text;
    parts.push(text);
    offset += text.length;
    segments.push({ entry, start, end: offset });
    results.set(entry.field, []);
  }

  const packedSpans = await detector.detect(parts.join(''));
  for (const span of packedSpans) {
    for (const seg of segments) {
      if (span.end <= seg.start || span.start >= seg.end) continue;
      const localStart = Math.max(span.start, seg.start) - seg.start;
      const localEnd = Math.min(span.end, seg.end) - seg.start;
      if (localEnd <= localStart) continue;
      results.get(seg.entry.field)!.push({
        ...span,
        start: localStart,
        end: localEnd,
        value: seg.entry.compacted.text.slice(localStart, localEnd),
      });
    }
  }
  return results;
}

async function detectMetadataFields(
  entries: readonly MetadataFieldInput[],
  detector: RedactionDetector,
): Promise<Map<MetadataField, DetectedSpan[]>> {
  const packable: MetadataFieldInput[] = [];
  const overflow: MetadataFieldInput[] = [];
  let packedLen = 0;

  for (const entry of entries) {
    const len = entry.compacted.text.length;
    if (len === 0) continue;
    const addition = packable.length > 0 ? METADATA_PACK_SEPARATOR.length + len : len;
    if (packedLen + addition <= REDACTION_LIMITS.metadataPackMaxChars) {
      packable.push(entry);
      packedLen += addition;
    } else {
      overflow.push(entry);
    }
  }

  const [packedMap, overflowList] = await Promise.all([
    detectPackedMetadata(packable, detector),
    Promise.all(
      overflow.map(async (entry) => ({
        field: entry.field,
        spans: await detector.detect(entry.compacted.text),
      })),
    ),
  ]);

  for (const item of overflowList) {
    packedMap.set(item.field, item.spans);
  }
  return packedMap;
}

/**
 * Detects spans for `content`, optionally scanning only a head window and a tail window extended
 * by `overlapChars` so cross-boundary secrets stay intact. Verbose URL tails are compacted before
 * windowing and detection so long tracking links neither waste NER passes nor crowd out body text.
 */
async function detectContent(
  detector: RedactionDetector,
  value: string,
  window?: ContentRedactionWindow,
): Promise<ContentDetectionPlan> {
  if (value.length === 0) {
    return {
      value,
      compacted: { text: value, spans: [], compactedPositions: [], origOffsets: undefined },
      detected: [],
    };
  }

  const compacted = compactTextUrls(value);
  const scanText = compacted.text;

  if (!window || scanText.length <= window.headChars + window.tailChars + window.overlapChars * 2) {
    const detected = await detector.detect(scanText);
    return { value, compacted, detected };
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
    return { value, compacted, detected: merged };
  }
  return { value, compacted, detected: merged, cut: { headCut, tailCut } };
}

function protectContentPlan(
  vault: PlaceholderVault,
  plan: ContentDetectionPlan,
): { text: string; spans: RedactionSpanReport[] } {
  const { value, compacted, detected, cut } = plan;
  if (!cut) {
    return protectCompacted(vault, value, compacted, detected);
  }

  const origOffsets = compacted.origOffsets;
  const origHeadCut = origOffsets ? (origOffsets[cut.headCut] ?? 0) : cut.headCut;
  const origTailCut = origOffsets ? (origOffsets[cut.tailCut] ?? value.length) : cut.tailCut;

  const headSpans = detected
    .filter((span) => span.end <= cut.headCut)
    .map((span) => (origOffsets ? mapCompactedSpanToOriginal(span, value, origOffsets) : span));
  const tailSpans = detected
    .filter((span) => span.start >= cut.tailCut)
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
      if (pos < cut.headCut) {
        headSpans.push(span);
      } else if (pos >= cut.tailCut) {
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
  const metadataInputs: MetadataFieldInput[] = [];
  const addMetadata = (field: MetadataField, value: string | undefined): void => {
    if (value === undefined) return;
    metadataInputs.push({ field, value, compacted: compactTextUrls(value) });
  };

  addMetadata('sender.name', event.sender.name);
  addMetadata('sender.address', event.sender.address);
  addMetadata('sender.platformId', event.sender.platformId);
  addMetadata('title', event.title);

  const [metadataSpans, contentPlan] = await Promise.all([
    detectMetadataFields(metadataInputs, detector),
    detectContent(detector, event.content, contentWindow),
  ]);

  const reports: FieldRedactionReport[] = [];
  const sender: { name?: string; address?: string; platformId?: string } = {};
  let title = event.title;

  for (const entry of metadataInputs) {
    const protectedValue = protectCompacted(
      vault,
      entry.value,
      entry.compacted,
      metadataSpans.get(entry.field) ?? [],
    );
    if (protectedValue.spans.length > 0) {
      reports.push({ field: entry.field, spans: protectedValue.spans });
    }
    if (entry.field === 'sender.name') sender.name = protectedValue.text;
    else if (entry.field === 'sender.address') sender.address = protectedValue.text;
    else if (entry.field === 'sender.platformId') sender.platformId = protectedValue.text;
    else title = protectedValue.text;
  }

  const protectedContent = protectContentPlan(vault, contentPlan);
  if (protectedContent.spans.length > 0) {
    reports.push({ field: 'content', spans: protectedContent.spans });
  }

  const aiSafeEvent = {
    eventId: event.eventId,
    sourceType: event.sourceType,
    sourceKey: event.sourceKey,
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    title,
    content: protectedContent.text,
    sender,
  } as unknown as AiSafeEvent;

  return { aiSafeEvent, reports };
}
