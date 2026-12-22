import type { BadgeTone, TranslateFn } from '@mg/ui';
import type { AiPipelineStatus, AuditStatus, MessageOutcome, OutboxStatus } from '../../api';
import { auditMessageDisplay, auditStatusBadge } from '../../shared/presentation';
import {
  isRedrivableDelivery,
  type DeliveryJob,
  type DeliveryJobStatus,
  type MessageDeliveryBucket,
  type MessageDeliveryGroup,
  type MessageDeliveryResult,
  type MessageDeliverySummary,
} from '../../api/chat';

export function deliveryGroupTitle(group: MessageDeliveryGroup, t: TranslateFn): string {
  if (group.audit) {
    const display = auditMessageDisplay(group.audit);
    if (!display.subject) return t('hub.audits.noSubject');
    return display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject;
  }
  return (
    group.mail?.title?.trim() ||
    group.deliveries[0]?.title?.trim() ||
    t('gateway.deliveries.eventFallback')
  );
}

export function retryableDeliveryJobs(group: MessageDeliveryGroup): DeliveryJob[] {
  return group.deliveries.filter((job) => isRedrivableDelivery(job.status));
}

export const ALL_FILTER = '__all__';

export const EMPTY_SUMMARY: MessageDeliverySummary = {
  all: 0,
  delivered: 0,
  skipped: 0,
  processing: 0,
  error: 0,
};

export const TIME_RANGE_MS = {
  all: 0,
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
} as const;
export type TimeRange = keyof typeof TIME_RANGE_MS;

type BucketLabelKey =
  | 'gateway.deliveries.bucket.all'
  | 'gateway.deliveries.bucket.delivered'
  | 'gateway.deliveries.bucket.skipped'
  | 'gateway.deliveries.bucket.processing'
  | 'gateway.deliveries.bucket.error';

export const QUICK_BUCKETS: ReadonlyArray<{
  value: MessageDeliveryBucket | null;
  labelKey: BucketLabelKey;
  countKey: keyof MessageDeliverySummary;
}> = [
  { value: null, labelKey: 'gateway.deliveries.bucket.all', countKey: 'all' },
  { value: 'delivered', labelKey: 'gateway.deliveries.bucket.delivered', countKey: 'delivered' },
  { value: 'skipped', labelKey: 'gateway.deliveries.bucket.skipped', countKey: 'skipped' },
  { value: 'processing', labelKey: 'gateway.deliveries.bucket.processing', countKey: 'processing' },
  { value: 'error', labelKey: 'gateway.deliveries.bucket.error', countKey: 'error' },
];

export const OUTBOX_STATUSES: ReadonlyArray<OutboxStatus> = [
  'pending',
  'processing',
  'delivered',
  'failed',
];

export const AI_STATUSES: ReadonlyArray<AiPipelineStatus> = [
  'ok',
  'skipped',
  'no_provider',
  'timeout',
  'http_error',
  'request_error',
  'parse_error',
  'redaction_error',
  'provider_error',
  'corrupted_placeholder',
];

export const OUTCOMES: ReadonlyArray<MessageOutcome> = [
  'collected_only',
  'ignored',
  'dispatched',
  'delivered',
  'partial_delivered',
  'retrying',
  'failed',
  'result_unavailable',
];

export interface MessageFilters {
  q: string;
  bucket: MessageDeliveryBucket | null;
  sourceKey: string;
  timeRange: TimeRange;
  auditStatus: AuditStatus | '';
  aiStatus: AiPipelineStatus | '';
  outcome: MessageOutcome | '';
  channelAlias: string;
  status: DeliveryJobStatus | '';
  mailStatus: OutboxStatus | '';
}

export const DEFAULT_FILTERS: MessageFilters = {
  q: '',
  bucket: null,
  sourceKey: '',
  timeRange: 'all',
  auditStatus: '',
  aiStatus: '',
  outcome: '',
  channelAlias: ALL_FILTER,
  status: '',
  mailStatus: '',
};

export function isAbnormalAiStatus(
  status: AiPipelineStatus | null | undefined,
): status is AiPipelineStatus {
  return status != null && status !== 'ok' && status !== 'skipped';
}

export function messageResultView(
  result: MessageDeliveryResult,
  t: TranslateFn,
  fastPathMatched?: boolean,
): { label: string; tone: BadgeTone } {
  switch (result) {
    case 'pending':
      return { label: t('gateway.deliveries.status.pending'), tone: 'neutral' };
    case 'processing':
      return { label: t('gateway.deliveries.bucket.processing'), tone: 'info' };
    case 'retrying':
      return { label: t('gateway.deliveries.status.retrying'), tone: 'warning' };
    case 'delivered':
      return {
        label: t(
          fastPathMatched ? 'hub.audits.outcome.deliveredFastPath' : 'hub.audits.outcome.delivered',
        ),
        tone: 'success',
      };
    case 'partial':
      return { label: t('hub.audits.outcome.partial_delivered'), tone: 'warning' };
    case 'dead_letter':
      return { label: t('gateway.deliveries.status.dead_letter'), tone: 'danger' };
    case 'mail_failed':
      return { label: t('gateway.deliveries.result.mail_failed'), tone: 'danger' };
    case 'unknown':
      return { label: t('gateway.deliveries.result.unknown'), tone: 'neutral' };
    default: {
      return auditStatusBadge(result, undefined, t);
    }
  }
}
