import type { CanonicalEvent } from '@mg/shared';
import type { PlaceholderVault } from './placeholder-vault';
import type { FieldRedactionReport, RedactionDetector, SafeEventField } from './types';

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

export async function buildAiSafeEvent(
  event: CanonicalEvent,
  detector: RedactionDetector,
  vault: PlaceholderVault,
): Promise<AiSafeEventBuildResult> {
  const reports: FieldRedactionReport[] = [];

  const redact = async (field: SafeEventField, value: string): Promise<string> => {
    const spans = await detector.detect(value);
    const protectedValue = vault.protect(value, spans);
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
