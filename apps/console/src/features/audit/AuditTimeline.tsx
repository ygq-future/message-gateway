import {
  extractMailSyncTrace,
  type AuditRecord,
  type MessageDeliveryGroup,
  type OutboxDetail,
} from '@mg/shared/contracts';
import { Badge, useI18n } from '@mg/ui';
import { formatTimestamp } from '../../api';
import type { DetailTarget } from './audit-detail-model';

type SegmentTone = 'accent' | 'info' | 'success' | 'warning' | 'neutral';

interface TimelineSegment {
  key: string;
  label: string;
  ms: number;
  tone: SegmentTone;
  detail?: string;
}

export interface AuditTimelineProps {
  group: MessageDeliveryGroup;
  audit: AuditRecord | null;
  outboxDetail: OutboxDetail | null;
  targets: ReadonlyArray<DetailTarget>;
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function pickEarliest(values: ReadonlyArray<number | null>): number | null {
  let result: number | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (result === null || value < result) result = value;
  }
  return result;
}

function pickLatest(values: ReadonlyArray<number | null>): number | null {
  let result: number | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (result === null || value > result) result = value;
  }
  return result;
}

const BAR_TONE_CLASS: Record<SegmentTone, string> = {
  accent: 'bg-accent',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  neutral: 'bg-fg-subtle',
};

export function AuditTimeline({ group, audit, outboxDetail, targets }: AuditTimelineProps) {
  const { t, locale } = useI18n();
  const mailSync =
    extractMailSyncTrace(audit?.normalized.event.metadata) ??
    outboxDetail?.event?.mailSync ??
    group.mail?.mailSync ??
    null;
  const trace = audit?.ingress.trace ?? null;
  const fastPath = audit?.ai.fastPath ?? null;
  const ai = audit?.ai ?? null;
  const segments: TimelineSegment[] = [];

  if (
    mailSync &&
    (mailSync.syncDurationMs > 0 ||
      mailSync.connectMs > 0 ||
      mailSync.openFolderMs > 0 ||
      mailSync.fetchMs > 0 ||
      mailSync.batchParseMs > 0 ||
      mailSync.persistMs > 0)
  ) {
    const breakdown = t('hub.audits.detail.timelineSyncBreakdown', {
      connect: mailSync.connectMs,
      open: mailSync.openFolderMs,
      fetch: mailSync.fetchMs,
      parse: mailSync.batchParseMs,
      persist: mailSync.persistMs,
    });
    segments.push({
      key: 'mailSync',
      label: t('hub.audits.detail.timelineSync'),
      ms: mailSync.syncDurationMs,
      tone: 'accent',
      detail: mailSync.connectionReused
        ? `${breakdown} · ${t('hub.audits.detail.timelineSyncReused')}`
        : breakdown,
    });
  }

  if (trace?.outboxWaitMs !== undefined && trace.outboxWaitMs > 0) {
    segments.push({
      key: 'outboxWait',
      label: t('hub.audits.detail.timelineOutboxWait'),
      ms: trace.outboxWaitMs,
      tone: 'neutral',
    });
  }

  if (fastPath && (fastPath.latencyMs > 0 || fastPath.layer === 'systemone')) {
    const detail =
      fastPath.redactionMs !== undefined && fastPath.apiLatencyMs !== undefined
        ? t('hub.ai.fastPath.test.latencyBreakdown', {
            redactionMs: fastPath.redactionMs,
            apiLatencyMs: fastPath.apiLatencyMs,
          })
        : undefined;
    segments.push({
      key: 'fastPath',
      label: t('hub.audits.detail.timelineFastPath'),
      ms: fastPath.latencyMs,
      tone: 'info',
      ...(detail ? { detail } : {}),
    });
  }

  if (ai && ai.status !== 'skipped' && (ai.latencyMs > 0 || ai.aiEnabled)) {
    const detailParts: string[] = [];
    if (ai.redactionReused) {
      detailParts.push(t('hub.audits.detail.aiRedactionReused'));
    }
    if (ai.apiLatencyMs !== undefined || ai.restoreMs !== undefined) {
      detailParts.push(
        t('hub.audits.detail.aiBreakdown', {
          redaction: ai.redactionReused ? 0 : (ai.redactionMs ?? 0),
          api: ai.apiLatencyMs ?? 0,
          restore: ai.restoreMs ?? 0,
        }),
      );
    }
    if (ai.providerName && ai.model) {
      detailParts.push(
        t('hub.audits.detail.aiProvider', { provider: ai.providerName, model: ai.model }),
      );
    }
    segments.push({
      key: 'chatAi',
      label: t('hub.audits.detail.timelineChatAi'),
      ms: ai.latencyMs,
      tone: ai.status === 'ok' ? 'success' : 'warning',
      ...(detailParts.length > 0 ? { detail: detailParts.join(' · ') } : {}),
    });
  }

  if (trace?.preProcessMs !== undefined && trace.preProcessMs > 0) {
    segments.push({
      key: 'preProcess',
      label: t('hub.audits.detail.timelinePreProcess'),
      ms: trace.preProcessMs,
      tone: 'neutral',
    });
  }
  if (trace?.routingMs !== undefined && trace.routingMs > 0) {
    segments.push({
      key: 'routing',
      label: t('hub.audits.detail.timelineRouting'),
      ms: trace.routingMs,
      tone: 'neutral',
    });
  }
  if (trace?.dispatchMs !== undefined && trace.dispatchMs > 0) {
    segments.push({
      key: 'dispatch',
      label: t('hub.audits.detail.timelineDispatch'),
      ms: trace.dispatchMs,
      tone: 'neutral',
    });
  }

  if (targets.length > 0) {
    const sendMs = Math.max(0, ...targets.map((target) => target.lastAttemptDurationMs ?? 0));
    const queueMs = Math.max(0, ...targets.map((target) => target.queueWaitMs ?? 0));
    const totalMs = Math.max(0, ...targets.map((target) => target.totalDurationMs ?? 0));
    if (totalMs > 0 || sendMs > 0) {
      const parts: string[] = [];
      if (sendMs > 0) parts.push(t('hub.audits.detail.timelinePushSend', { ms: sendMs }));
      if (queueMs > 0) parts.push(t('hub.audits.detail.timelinePushQueue', { ms: queueMs }));
      if (totalMs > 0) parts.push(t('hub.audits.detail.timelinePushTotal', { ms: totalMs }));
      segments.push({
        key: 'push',
        label: t('hub.audits.detail.timelinePush'),
        ms: totalMs > 0 ? totalMs : sendMs,
        tone: 'success',
        ...(parts.length > 0 ? { detail: parts.join(' · ') } : {}),
      });
    }
  }

  const startMs = pickEarliest([
    parseMs(mailSync?.syncStartedAt),
    parseMs(audit?.receivedAt),
    parseMs(group.mail?.createdAt),
    parseMs(group.receivedAt),
  ]);
  const endMs = pickLatest([
    parseMs(mailSync?.syncFinishedAt),
    parseMs(trace?.hubFinishedAt),
    parseMs(group.mail?.deliveredAt),
    ...targets.map((target) => parseMs(target.deliveredAt ?? target.updatedAt)),
  ]);
  const elapsedMs =
    startMs !== null && endMs !== null && endMs >= startMs
      ? endMs - startMs
      : segments.reduce((sum, segment) => sum + Math.max(0, segment.ms), 0);

  if (segments.length === 0 && elapsedMs <= 0) return null;

  const barTotal = segments.reduce((sum, segment) => sum + Math.max(0, segment.ms), 0) || 1;

  return (
    <section className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">{t('hub.audits.detail.timeline')}</h3>
        <Badge tone="accent" mono>
          {t('hub.audits.detail.timelineTotal', { ms: elapsedMs })}
        </Badge>
      </div>
      {startMs !== null && endMs !== null ? (
        <p className="font-mono text-[11px] text-fg-muted tabular-nums">
          {formatTimestamp(new Date(startMs).toISOString(), locale)} →{' '}
          {formatTimestamp(new Date(endMs).toISOString(), locale)}
        </p>
      ) : null}
      {segments.length > 0 ? (
        <div
          className="flex h-2 w-full overflow-hidden rounded-full bg-subtle"
          role="img"
          aria-label={t('hub.audits.detail.timeline')}
        >
          {segments.map((segment) =>
            segment.ms > 0 ? (
              <span
                key={segment.key}
                className={BAR_TONE_CLASS[segment.tone]}
                style={{
                  width: `${(Math.max(0, segment.ms) / barTotal) * 100}%`,
                  minWidth: '2px',
                }}
                title={`${segment.label}: ${segment.ms} ms`}
              />
            ) : null,
          )}
        </div>
      ) : null}
      {segments.length > 0 ? (
        <ul className="flex flex-col gap-1 text-[11px]">
          {segments.map((segment) => (
            <li
              key={segment.key}
              className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-medium text-fg">{segment.label}</span>
                {segment.detail ? (
                  <span className="wrap-break-word text-fg-muted">{segment.detail}</span>
                ) : null}
              </div>
              <span className="shrink-0 font-mono text-fg tabular-nums">{segment.ms} ms</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[11px] text-fg-muted">{t('hub.audits.detail.timelineNoData')}</p>
      )}
    </section>
  );
}
