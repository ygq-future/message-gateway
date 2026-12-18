import { eq } from 'drizzle-orm';
import type { CanonicalEvent } from '@mg/shared';
import type { WebhookHubDbHandle } from '../db';
import { sourceNotificationStates } from '../db/schema';

export type SourceRefKind = 'mailbox' | 'webhook';

export interface ParsedSourceRef {
  raw: string;
  kind: SourceRefKind;
  key: string;
}

export function makeSourceRef(kind: SourceRefKind, idOrKey: string): string {
  return `${kind}:${idOrKey}`;
}

export function parseSourceRef(sourceRef: string): ParsedSourceRef | null {
  if (sourceRef.startsWith('mailbox:') && sourceRef.length > 'mailbox:'.length) {
    return { raw: sourceRef, kind: 'mailbox', key: sourceRef.slice('mailbox:'.length) };
  }
  if (sourceRef.startsWith('webhook:') && sourceRef.length > 'webhook:'.length) {
    return { raw: sourceRef, kind: 'webhook', key: sourceRef.slice('webhook:'.length) };
  }
  return null;
}

export function sourceRefFromEvent(event: CanonicalEvent, origin: 'hook' | 'internal'): string {
  if (
    origin === 'internal' &&
    typeof event.metadata.accountId === 'string' &&
    event.metadata.accountId.trim()
  ) {
    return makeSourceRef('mailbox', event.metadata.accountId.trim());
  }
  return makeSourceRef('webhook', event.sourceKey);
}

export interface SourcePauseState {
  sourceRef: string;
  paused: boolean;
  pausedAt: string | null;
  updatedAt: string;
}

export function isSourceNotificationPaused(handle: WebhookHubDbHandle, sourceRef: string): boolean {
  const row = handle.db
    .select({ paused: sourceNotificationStates.paused })
    .from(sourceNotificationStates)
    .where(eq(sourceNotificationStates.sourceRef, sourceRef))
    .get();
  return row?.paused === true;
}

export function listPausedSourceStates(handle: WebhookHubDbHandle): SourcePauseState[] {
  return handle.db
    .select()
    .from(sourceNotificationStates)
    .where(eq(sourceNotificationStates.paused, true))
    .all();
}

export function resumeSourceNotification(
  handle: WebhookHubDbHandle,
  sourceRef: string,
  nowMs = Date.now(),
): SourcePauseState {
  if (!parseSourceRef(sourceRef)) {
    throw new Error(`Invalid sourceRef "${sourceRef}"`);
  }
  const nowIso = new Date(nowMs).toISOString();
  handle.db
    .update(sourceNotificationStates)
    .set({ paused: false, pausedAt: null, updatedAt: nowIso })
    .where(eq(sourceNotificationStates.sourceRef, sourceRef))
    .run();
  return { sourceRef, paused: false, pausedAt: null, updatedAt: nowIso };
}
