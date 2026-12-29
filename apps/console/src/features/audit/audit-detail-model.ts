import {
  extractImapMessageRef,
  type AuditListItem,
  type GatewayDeliveryStatusItem,
  type AuditRecord,
  type ImapMessageRef,
  type MessageDeliveryOutcomeSummary,
  type DeliveryJob,
  type DeliveryJobStatus,
  type MessageDeliveryGroup,
  type MessageDeliveryResult,
  type OutboxEntry,
} from '@mg/shared/contracts';
import type { TranslateFn } from '@mg/ui';
import { auditMessageDisplay } from '../../shared/presentation';

/** Builds a minimal delivery group when opening a message from a poll log row. */
export function buildOutboxDetailGroup(
  entry: OutboxEntry,
  eventId: string,
  audit: AuditListItem | null = null,
): MessageDeliveryGroup {
  const hubStatus = entry.hubStatus;
  const result: MessageDeliveryResult =
    hubStatus === 'dispatched'
      ? 'dispatched'
      : hubStatus === 'partial'
        ? 'partial'
        : hubStatus === 'failed'
          ? 'mail_failed'
          : hubStatus === 'suppressed'
            ? 'suppressed'
            : hubStatus === 'deduplicated'
              ? 'deduplicated'
              : hubStatus === 'unrouted'
                ? 'unrouted'
                : 'unknown';
  return {
    key: `event:${eventId}`,
    eventId,
    mail: entry,
    deliveries: [],
    audit,
    receivedAt: entry.occurredAt ?? entry.createdAt,
    sourceKey: entry.sourceKey,
    sourceName: null,
    jobStatus: null,
    result,
    bucket:
      result === 'unknown' || result === 'partial' || result === 'mail_failed'
        ? 'error'
        : 'processing',
    duplicates: [],
  };
}

export interface AuditDetailResponse {
  ok: true;
  audit: AuditRecord;
  deliveryOutcome?: MessageDeliveryOutcomeSummary;
  deliveries?: GatewayDeliveryStatusItem[];
  gatewayState?: { online: boolean; error?: string };
}

export function messageDetailTitle(group: MessageDeliveryGroup, t: TranslateFn): string {
  if (group.audit) {
    const display = auditMessageDisplay(group.audit);
    if (!display.subject) return t('hub.audits.noSubject');
    return display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject;
  }
  const subject =
    group.mail?.title?.trim() ||
    group.deliveries[0]?.title?.trim() ||
    group.eventId ||
    t('gateway.deliveries.eventFallback');
  return subject;
}

/** Resolves the IMAP source locator from outbox metadata first, then the persisted audit record. */
export function resolveImapReplayRef(
  group: MessageDeliveryGroup,
  audit: AuditRecord | null,
): ImapMessageRef | null {
  if (group.mail?.imapRef) return group.mail.imapRef;
  return extractImapMessageRef(audit?.normalized.event.metadata) ?? null;
}

export interface DetailTarget {
  id: string;
  source: 'job' | 'gateway';
  channelAlias: string;
  providerType: DeliveryJob['providerType'];
  targetType: string;
  targetId: string;
  targetLabel: string | null;
  providerAccountName: string | null;
  status: DeliveryJobStatus;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
  lastErrorCode: string | null;
  nextAttemptAt: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  deliveredAt: string | null;
  dispatchId: string | null;
  providerMessageId: string | null;
  format: string | null;
  chunkCount: number | null;
  usedFallbackFormat: boolean;
  quotaWarning: boolean;
  lastAttemptStartedAt: string | null;
  lastAttemptDurationMs: number | null;
  queueWaitMs: number | null;
  totalDurationMs: number | null;
}

function fromJob(job: DeliveryJob): DetailTarget {
  return {
    id: job.id,
    source: 'job',
    channelAlias: job.channelAlias,
    providerType: job.providerType,
    targetType: job.targetType,
    targetId: job.targetId,
    targetLabel: null,
    providerAccountName: null,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    lastError: job.lastError,
    lastErrorCode: job.lastErrorCode,
    nextAttemptAt: job.nextAttemptAt > 0 ? job.nextAttemptAt : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    deliveredAt: job.deliveredAt,
    dispatchId: job.dispatchId,
    providerMessageId: job.providerMessageId,
    format: job.format,
    chunkCount: job.chunkCount,
    usedFallbackFormat: job.usedFallbackFormat,
    quotaWarning: job.quotaWarning,
    lastAttemptStartedAt: job.lastAttemptStartedAt ?? null,
    lastAttemptDurationMs: job.lastAttemptDurationMs ?? null,
    queueWaitMs: job.queueWaitMs ?? null,
    totalDurationMs: job.totalDurationMs ?? null,
  };
}

/** Merges full gateway jobs with audit lookups so target rows keep payload and receipt fields. */
export function buildDetailTargets(
  group: MessageDeliveryGroup,
  gatewayDeliveries: ReadonlyArray<GatewayDeliveryStatusItem>,
): DetailTarget[] {
  const byId = new Map<string, DetailTarget>();
  for (const job of group.deliveries) byId.set(job.id, fromJob(job));
  for (const item of gatewayDeliveries) {
    const existing = byId.get(item.id);
    if (existing) {
      existing.targetLabel ??= item.targetLabel ?? null;
      existing.providerAccountName ??= item.providerAccountName ?? null;
      existing.dispatchId ??= item.dispatchId;
      existing.status = item.status;
      existing.attemptCount = item.attemptCount;
      existing.nextAttemptAt = item.nextAttemptAt;
      existing.updatedAt = item.updatedAt;
      existing.deliveredAt = item.deliveredAt;
      existing.lastError = item.lastError;
      existing.lastErrorCode = item.lastErrorCode;
      existing.lastAttemptStartedAt ??= item.lastAttemptStartedAt ?? null;
      existing.lastAttemptDurationMs ??= item.lastAttemptDurationMs ?? null;
      existing.queueWaitMs ??= item.queueWaitMs ?? null;
      existing.totalDurationMs ??= item.totalDurationMs ?? null;
      continue;
    }
    byId.set(item.id, {
      id: item.id,
      source: 'gateway',
      channelAlias: item.channelAlias,
      providerType: item.providerType,
      targetType: item.targetType,
      targetId: item.targetId,
      targetLabel: item.targetLabel ?? null,
      providerAccountName: item.providerAccountName ?? null,
      status: item.status,
      attemptCount: item.attemptCount,
      maxAttempts: item.maxAttempts,
      lastError: item.lastError,
      lastErrorCode: item.lastErrorCode,
      nextAttemptAt: item.nextAttemptAt > 0 ? item.nextAttemptAt : null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      deliveredAt: item.deliveredAt,
      dispatchId: item.dispatchId,
      providerMessageId: null,
      format: null,
      chunkCount: null,
      usedFallbackFormat: false,
      quotaWarning: false,
      lastAttemptStartedAt: item.lastAttemptStartedAt ?? null,
      lastAttemptDurationMs: item.lastAttemptDurationMs ?? null,
      queueWaitMs: item.queueWaitMs ?? null,
      totalDurationMs: item.totalDurationMs ?? null,
    });
  }
  return Array.from(byId.values());
}

export interface DetailPayload {
  key: string;
  title: string | null;
  content: string;
}

/** Unique actual push bodies; titles equal to the message subject are not repeated. */
export function detailPayloads(group: MessageDeliveryGroup, subject: string): DetailPayload[] {
  const byContent = new Map<string, DetailPayload>();
  const trimmedSubject = subject.trim();
  for (const job of group.deliveries) {
    const content = job.content;
    if (!content.trim()) continue;
    const title = job.title?.trim();
    const existing = byContent.get(content);
    if (existing) {
      if (!existing.title && title && title !== trimmedSubject) existing.title = title;
      continue;
    }
    byContent.set(content, {
      key: content,
      title: title && title !== trimmedSubject ? title : null,
      content,
    });
  }
  return Array.from(byContent.values());
}
