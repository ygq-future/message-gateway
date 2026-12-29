import { deliveryStatusTone, formatTimestamp, isRedrivableDelivery } from '../../api';
import type {
  AiPatch,
  AiPipelineStatus,
  AuditRecord,
  GatewayDeliveryStatusItem,
  MessageDeliveryOutcomeSummary,
  MessageDeliveryGroup,
  OutboxDetail,
  OutboxEntry,
} from '@mg/shared/contracts';
import type { ReactNode } from 'react';
import {
  Badge,
  Button,
  CodeBlock,
  Skeleton,
  useI18n,
  type BadgeTone,
  type TranslateFn,
  type TranslationKey,
} from '@mg/ui';
import { RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import {
  hubStatusLabel,
  hubStatusReasonText,
  hubStatusTone,
  outboxStatusTone,
} from '../../shared/mail-presentation';
import { aiTokenTotal, auditMessageDisplay, formatTokenCount } from '../../shared/presentation';
import {
  FAST_PATH_REASON_LABEL_KEYS,
  SYSTEM_ONE_KIND_LABEL_KEYS,
  formatProbability,
} from '../ai/systemone-model';
import { MessageResultBadge } from '../chat/MessageDeliveryList';
import { AuditDedupSummary, AuditEnvelopeSection, type AuditEnvelopeView } from './AuditEnvelope';
import { AuditTechnicalDetails, DetailField, DetailFold } from './AuditTechnicalDetails';
import { AuditTimeline } from './AuditTimeline';
import { maskAiOutput, maskAuditEvent } from './audit-masking';
import { PROVIDER_TYPE_KEYS, URGENCY_KEYS, categoryLabel } from '../routing/model';

const AI_STATUS_TONE: Record<AiPipelineStatus, BadgeTone> = {
  ok: 'success',
  skipped: 'neutral',
  no_provider: 'warning',
  timeout: 'danger',
  http_error: 'danger',
  request_error: 'danger',
  parse_error: 'danger',
  redaction_error: 'danger',
  provider_error: 'danger',
  corrupted_placeholder: 'danger',
};

const OUTCOME_REASON_KEYS = {
  source_notifications_paused: 'hub.audits.reason.source_notifications_paused',
  ignored_topic: 'hub.audits.reason.ignored_topic',
  ai_should_notify_false: 'hub.audits.reason.ai_should_notify_false',
  ai_urgency_filtered: 'hub.audits.reason.ai_urgency_filtered',
  ai_category_filtered: 'hub.audits.reason.ai_category_filtered',
  ai_unavailable_paused: 'hub.audits.reason.ai_unavailable_paused',
  ai_failure_fallback_drop: 'hub.audits.reason.ai_failure_fallback_drop',
  mail_duplicate: 'hub.audits.reason.mail_duplicate',
  no_active_bindings: 'hub.audits.reason.no_active_bindings',
  gateway_offline: 'hub.audits.reason.gateway_offline',
  gateway_records_missing: 'hub.audits.reason.gateway_records_missing',
} as const satisfies Record<string, TranslationKey>;

function outcomeReasonText(reason: string | null | undefined, t: TranslateFn): string | null {
  if (!reason) return null;
  return Object.prototype.hasOwnProperty.call(OUTCOME_REASON_KEYS, reason)
    ? t(OUTCOME_REASON_KEYS[reason as keyof typeof OUTCOME_REASON_KEYS])
    : reason;
}

import {
  buildDetailTargets,
  detailPayloads,
  type DetailPayload,
  type DetailTarget,
} from './audit-detail-model';

function StageCard({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function MailActionsPanel({
  mail,
  busy,
  onRetry,
  onPurge,
}: {
  mail: OutboxEntry;
  busy: 'retry' | 'purge' | null;
  onRetry: () => void;
  onPurge: () => void;
}) {
  const { t, locale } = useI18n();
  const reason = hubStatusReasonText(t, mail.hubStatusReason);
  const retryLabel =
    mail.retryMode === 'immediate'
      ? t('collector.logs.outbox.retryNow')
      : t('collector.logs.outbox.retry');
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-canvas/40 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={outboxStatusTone(mail.status)} dot>
            {t(`collector.logs.status.${mail.status}`)}
          </Badge>
          {mail.pendingPhase ? (
            <Badge tone={mail.pendingPhase === 'first' ? 'neutral' : 'warning'}>
              {t(`collector.logs.outbox.phase.${mail.pendingPhase}`)}
            </Badge>
          ) : null}
          <Badge tone={hubStatusTone(mail.hubStatus)} dot title={reason ?? undefined}>
            {hubStatusLabel(t, mail.hubStatus, mail.hubStatusReason)}
          </Badge>
          <span className="font-mono text-fg-muted tabular-nums">
            {t('collector.logs.outbox.detailAttempts', {
              count: mail.attemptCount,
              max: mail.maxAttemptCount,
            })}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {mail.retryable && (
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'retry'}
              leadingIcon={<RefreshCw className="size-3.5" aria-hidden="true" />}
              onClick={onRetry}
            >
              {retryLabel}
            </Button>
          )}
          {mail.purgeable && (
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'purge'}
              leadingIcon={<Trash2 className="size-3.5 text-danger" aria-hidden="true" />}
              onClick={onPurge}
            >
              {t('collector.logs.outbox.purge')}
            </Button>
          )}
        </div>
      </div>
      {mail.lastError ? (
        <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 font-mono text-[11px] wrap-break-word text-danger">
          {mail.lastError}
        </p>
      ) : mail.status === 'delivered' && mail.hubStatus === null ? (
        <p className="rounded border border-warning/40 bg-warning-soft px-2 py-1 text-[11px] wrap-break-word text-warning">
          {t('collector.logs.outbox.hubOutcomeMissing')}
        </p>
      ) : null}
      {mail.hubStatusReason && mail.lastError ? (
        <p className="text-[11px] text-fg-muted">
          {t('collector.logs.outbox.detailHubReason', {
            reason: reason ?? mail.hubStatusReason,
          })}
        </p>
      ) : null}
      {mail.status === 'pending' && mail.nextAttemptAt > 0 ? (
        <p className="font-mono text-[11px] text-fg-muted tabular-nums">
          {t('collector.logs.outbox.column.nextAttempt')}:{' '}
          {mail.nextAttemptAt == null
            ? '—'
            : formatTimestamp(new Date(mail.nextAttemptAt).toISOString(), locale)}
        </p>
      ) : null}
    </div>
  );
}

function TargetRow({
  target,
  retrying,
  onRetry,
}: {
  target: DetailTarget;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t, locale } = useI18n();
  const primary = target.targetLabel?.trim() || target.channelAlias;
  const when = target.deliveredAt ?? target.updatedAt ?? target.createdAt;
  return (
    <li className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-canvas/40 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate font-medium text-fg" title={primary}>
            {primary}
          </span>
          {primary !== target.channelAlias ? (
            <Badge tone="accent" mono>
              {target.channelAlias}
            </Badge>
          ) : null}
          <Badge tone="neutral">{t(PROVIDER_TYPE_KEYS[target.providerType])}</Badge>
          <Badge tone={deliveryStatusTone(target.status)} dot>
            {t(`gateway.deliveries.status.${target.status}`)}
          </Badge>
        </div>
        {isRedrivableDelivery(target.status) ? (
          <Button
            size="sm"
            variant="outline"
            loading={retrying}
            leadingIcon={<RotateCcw className="size-3.5" aria-hidden="true" />}
            onClick={onRetry}
          >
            {t('hub.audits.detail.retryDelivery')}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-fg-muted">
        <span className="break-all">
          {target.targetType}:{target.targetId}
        </span>
        <span className="tabular-nums">
          {target.attemptCount}/{target.maxAttempts}
        </span>
        {when ? <span className="tabular-nums">{formatTimestamp(when, locale)}</span> : null}
      </div>
      {target.lastAttemptDurationMs !== null ||
      target.queueWaitMs !== null ||
      target.totalDurationMs !== null ? (
        <div className="flex flex-wrap items-center gap-1">
          {target.lastAttemptDurationMs !== null ? (
            <Badge tone="neutral" mono>
              {t('hub.audits.detail.timelinePushSend', { ms: target.lastAttemptDurationMs })}
            </Badge>
          ) : null}
          {target.queueWaitMs !== null && target.queueWaitMs > 0 ? (
            <Badge tone="neutral" mono>
              {t('hub.audits.detail.timelinePushQueue', { ms: target.queueWaitMs })}
            </Badge>
          ) : null}
          {target.totalDurationMs !== null ? (
            <Badge tone="accent" mono>
              {t('hub.audits.detail.timelinePushTotal', { ms: target.totalDurationMs })}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {target.lastError ? (
        <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 text-[11px] wrap-break-word text-danger">
          {target.lastError}
        </p>
      ) : null}
      <DetailFold title={t('gateway.deliveries.inspect')}>
        <dl className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
          {target.dispatchId ? (
            <DetailField label={t('gateway.deliveries.field.dispatchId')}>
              {target.dispatchId}
            </DetailField>
          ) : null}
          {target.providerAccountName ? (
            <DetailField label={t('gateway.providers.col.account')}>
              {target.providerAccountName}
            </DetailField>
          ) : null}
          {target.format ? (
            <DetailField label={t('hub.audits.detail.format')}>{target.format}</DetailField>
          ) : null}
          {target.chunkCount !== null ? (
            <DetailField label={t('hub.audits.detail.chunks')}>{target.chunkCount}</DetailField>
          ) : null}
          {target.providerMessageId ? (
            <DetailField label={t('gateway.deliveries.field.providerMsgId')}>
              {target.providerMessageId}
            </DetailField>
          ) : null}
          <DetailField label={t('gateway.deliveries.field.targetId')}>
            {target.targetType}:{target.targetId}
          </DetailField>
          {target.lastErrorCode ? (
            <DetailField label={t('collector.logs.outbox.column.error')}>
              {target.lastErrorCode}
            </DetailField>
          ) : null}
          {target.createdAt ? (
            <DetailField label={t('gateway.deliveries.field.createdAt')}>
              {formatTimestamp(target.createdAt, locale)}
            </DetailField>
          ) : null}
          {target.deliveredAt ? (
            <DetailField label={t('gateway.deliveries.field.deliveredAt')}>
              {formatTimestamp(target.deliveredAt, locale)}
            </DetailField>
          ) : null}
          {target.lastAttemptStartedAt ? (
            <DetailField label={t('gateway.deliveries.field.lastAttemptStartedAt')}>
              {formatTimestamp(target.lastAttemptStartedAt, locale)}
            </DetailField>
          ) : null}
          {target.lastAttemptDurationMs !== null ? (
            <DetailField label={t('gateway.deliveries.field.lastAttemptDuration')}>
              {target.lastAttemptDurationMs} ms
            </DetailField>
          ) : null}
          {target.queueWaitMs !== null ? (
            <DetailField label={t('gateway.deliveries.field.queueWait')}>
              {target.queueWaitMs} ms
            </DetailField>
          ) : null}
          {target.totalDurationMs !== null ? (
            <DetailField label={t('gateway.deliveries.field.totalDuration')}>
              {target.totalDurationMs} ms
            </DetailField>
          ) : null}
          {target.nextAttemptAt ? (
            <DetailField label={t('gateway.deliveries.field.nextAttempt')}>
              {target.nextAttemptAt == null
                ? '—'
                : formatTimestamp(new Date(target.nextAttemptAt).toISOString(), locale)}
            </DetailField>
          ) : null}
        </dl>
      </DetailFold>
    </li>
  );
}

function DetailPayloads({ payloads }: { payloads: ReadonlyArray<DetailPayload> }) {
  const { t } = useI18n();
  if (payloads.length === 0) return null;
  return (
    <DetailFold title={t('gateway.deliveries.field.payload')}>
      {payloads.map((payload) => (
        <div key={payload.key} className="flex flex-col gap-1.5">
          {payload.title ? (
            <p className="text-xs font-medium wrap-break-word text-fg">{payload.title}</p>
          ) : null}
          <CodeBlock code={payload.content} />
        </div>
      ))}
    </DetailFold>
  );
}

function AiStage({
  audit,
  fallbackStatus,
  output,
  loading,
}: {
  audit: AuditRecord | null;
  fallbackStatus: AiPipelineStatus | null;
  output?: AiPatch | null;
  loading: boolean;
}) {
  const { t } = useI18n();
  const status = audit?.ai.status ?? fallbackStatus;
  const fastPath = audit?.ai.fastPath;
  if ((!status || status === 'skipped') && !fastPath) return null;
  return (
    <StageCard
      title={t('hub.audits.detail.stage.ai')}
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          {audit?.ai.latencyMs !== undefined &&
          (audit.ai.status !== 'skipped' || audit.ai.aiEnabled) ? (
            <Badge tone="neutral" mono>
              {audit.ai.latencyMs}ms
            </Badge>
          ) : null}
          {status && status !== 'ok' ? (
            <Badge tone={AI_STATUS_TONE[status]}>{t(`hub.audits.aiStatus.${status}`)}</Badge>
          ) : null}
        </div>
      }
    >
      {fastPath ? (
        <div className="flex flex-col gap-1 rounded-md border border-border bg-subtle/40 px-2.5 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral">
              {t(
                fastPath.layer === 'local'
                  ? 'hub.audits.detail.fastPath.layer.local'
                  : 'hub.audits.detail.fastPath.layer.systemone',
              )}
            </Badge>
            <Badge tone={fastPath.matched ? 'success' : fastPath.error ? 'danger' : 'neutral'} dot>
              {t(
                fastPath.matched
                  ? 'hub.audits.detail.fastPath.matched'
                  : 'hub.audits.detail.fastPath.passed',
              )}
            </Badge>
            {fastPath.reason ? (
              <Badge tone="accent">{t(FAST_PATH_REASON_LABEL_KEYS[fastPath.reason])}</Badge>
            ) : null}
            <Badge tone="neutral" mono>
              {fastPath.latencyMs}ms
            </Badge>
            {fastPath.redactionMs !== undefined && fastPath.apiLatencyMs !== undefined ? (
              <Badge tone="neutral" mono>
                {t('hub.ai.fastPath.test.latencyBreakdown', {
                  redactionMs: fastPath.redactionMs,
                  apiLatencyMs: fastPath.apiLatencyMs,
                })}
              </Badge>
            ) : null}
          </div>
          {fastPath.instantVerifyProbability !== undefined && fastPath.kind ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-fg-muted tabular-nums">
              <span>
                {t('hub.audits.detail.fastPath.verifyScore', {
                  score: formatProbability(fastPath.instantVerifyProbability),
                })}
              </span>
              {fastPath.urgentSecurityProbability !== undefined ? (
                <span>
                  {t('hub.audits.detail.fastPath.securityScore', {
                    score: formatProbability(fastPath.urgentSecurityProbability),
                  })}
                </span>
              ) : null}
              <span>
                {t(SYSTEM_ONE_KIND_LABEL_KEYS[fastPath.kind])}
                {fastPath.kindConfidence !== undefined
                  ? ` (${formatProbability(fastPath.kindConfidence)})`
                  : ''}
              </span>
            </div>
          ) : null}
          {fastPath.error ? <p className="wrap-break-word text-danger">{fastPath.error}</p> : null}
        </div>
      ) : null}
      {output ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={output.shouldNotify ? 'success' : 'neutral'}>
            {t(output.shouldNotify ? 'hub.audits.detail.aiNotify' : 'hub.audits.detail.aiSkip')}
          </Badge>
          <Badge tone="neutral">{categoryLabel(output.category, t)}</Badge>
          <Badge tone="neutral">{t(URGENCY_KEYS[output.urgency])}</Badge>
        </div>
      ) : null}
      {audit?.ai.redactionReused ||
      audit?.ai.apiLatencyMs !== undefined ||
      audit?.ai.restoreMs !== undefined ||
      (audit?.ai.providerName && audit.ai.model) ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {audit.ai.redactionReused ? (
            <Badge tone="neutral">{t('hub.audits.detail.aiRedactionReused')}</Badge>
          ) : null}
          {audit.ai.apiLatencyMs !== undefined || audit.ai.restoreMs !== undefined ? (
            <Badge tone="neutral" mono>
              {t('hub.audits.detail.aiBreakdown', {
                redaction: audit.ai.redactionReused ? 0 : (audit.ai.redactionMs ?? 0),
                api: audit.ai.apiLatencyMs ?? 0,
                restore: audit.ai.restoreMs ?? 0,
              })}
            </Badge>
          ) : null}
          {audit.ai.providerName && audit.ai.model ? (
            <Badge tone="accent" mono>
              {t('hub.audits.detail.aiProvider', {
                provider: audit.ai.providerName,
                model: audit.ai.model,
              })}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {audit?.ai.attempts && audit.ai.attempts.length > 1 ? (
        <DetailFold title={t('hub.audits.detail.aiAttempts')}>
          <ul className="flex flex-col gap-1 font-mono text-[11px] text-fg-muted">
            {audit.ai.attempts.map((attempt, index) => (
              <li key={`${attempt.providerId}-${index}`} className="wrap-break-word">
                {t('hub.audits.detail.aiAttemptLine', {
                  provider: attempt.providerName,
                  model: attempt.model,
                  status: t(`hub.audits.aiStatus.${attempt.status}`),
                  ms: attempt.apiLatencyMs,
                })}
              </li>
            ))}
          </ul>
        </DetailFold>
      ) : null}
      {output?.reason && <p className="text-xs wrap-anywhere text-fg-muted">{output.reason}</p>}
      {audit?.ai.error ? (
        <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 text-xs wrap-break-word text-danger">
          {audit.ai.error}
        </p>
      ) : null}
      {!audit && loading ? <Skeleton className="h-5 w-32" /> : null}
    </StageCard>
  );
}

function RoutingStage({ audit }: { audit: AuditRecord }) {
  const { t } = useI18n();
  const { matchedRules, routes } = audit.routing;
  if (!matchedRules.length && !routes.length) return null;
  return (
    <StageCard title={t('hub.audits.detail.stage.routing')}>
      {routes.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs">
          {routes.map((route) => (
            <li
              key={`${route.ruleId}-${route.channelAlias}`}
              className="flex flex-col gap-1 rounded border border-border/70 bg-canvas/40 px-2 py-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-fg-muted">
                  {route.ruleName} · {route.channelAlias}
                </span>
                <Badge
                  tone={
                    route.status === 'dispatched'
                      ? 'success'
                      : route.status === 'failed'
                        ? 'danger'
                        : 'neutral'
                  }
                >
                  {t(`hub.audits.routeStatus.${route.status}`)}
                </Badge>
              </div>
              {route.reason ? (
                <p
                  className={
                    route.status === 'failed'
                      ? 'text-[11px] wrap-break-word text-danger'
                      : 'text-[11px] wrap-break-word text-fg-muted'
                  }
                >
                  {outcomeReasonText(route.reason, t)}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="flex flex-col gap-1 text-xs">
          {matchedRules.map((rule) => (
            <li
              key={rule.id}
              className="flex items-center justify-between gap-2 rounded border border-border/70 bg-canvas/40 px-2 py-1"
            >
              <span className="truncate text-fg">{rule.name}</span>
              <Badge tone="accent" mono>
                {rule.channelAlias}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </StageCard>
  );
}

export interface AuditDetailContentProps {
  group: MessageDeliveryGroup;
  audit: AuditRecord | null;
  outboxDetail?: OutboxDetail | null;
  outboxLoading?: boolean;
  loadingAudit: boolean;
  error: string | null;
  deliveryOutcome: MessageDeliveryOutcomeSummary | null;
  gatewayDeliveries: ReadonlyArray<GatewayDeliveryStatusItem>;
  revealOriginal: boolean;
  onToggleReveal: () => void;
  retryingId?: string | null;
  retryingIds?: ReadonlySet<string>;
  mailBusy: 'retry' | 'purge' | null;
  onRetryTarget: (target: DetailTarget) => void;
  onRetryMail: () => void;
  onPurgeMail: () => void;
}

export function AuditDetailContent({
  group,
  audit,
  outboxDetail,
  outboxLoading,
  loadingAudit,
  error,
  deliveryOutcome,
  gatewayDeliveries,
  revealOriginal,
  onToggleReveal,
  retryingId,
  retryingIds,
  mailBusy,
  onRetryTarget,
  onRetryMail,
  onPurgeMail,
}: AuditDetailContentProps) {
  const { t, locale } = useI18n();
  const sourceKey =
    group.sourceKey || audit?.sourceKey || group.audit?.sourceKey || group.mail?.sourceKey || '';
  const sourceName =
    audit?.sourceName?.trim() || group.audit?.sourceName?.trim() || group.sourceName?.trim() || '';
  const sourceLabel = sourceName || sourceKey;
  const sourceBadgeTitle =
    sourceName && sourceKey && sourceName !== sourceKey
      ? `${sourceName} (${sourceKey})`
      : undefined;
  const receivedAt = group.receivedAt || audit?.receivedAt || group.mail?.occurredAt || '';
  const envelopeAudit: AuditEnvelopeView | null = audit
    ? { ...audit, sourceName: sourceName || audit.sourceName }
    : null;
  const webhookContent =
    audit?.origin === 'hook'
      ? (revealOriginal
          ? audit.normalized.event
          : maskAuditEvent(audit.normalized.event, audit.redaction.hits)
        ).content.trim()
      : '';
  const outboxEvent = outboxDetail?.event ?? null;
  const mailSender = group.audit
    ? ''
    : (group.mail?.senderAddress?.trim() ??
      outboxEvent?.sender.address?.trim() ??
      outboxEvent?.sender.name?.trim() ??
      '');
  const showReceive = Boolean(
    group.mail || envelopeAudit || sourceLabel || receivedAt || mailSender,
  );
  const outcome = deliveryOutcome ?? group.audit?.deliveryOutcome ?? null;
  const reason = outcomeReasonText(outcome?.reason, t);
  const dedup = audit?.routing.dedup;
  const mailTrouble = Boolean(
    group.mail &&
    (group.mail.status === 'failed' ||
      group.mail.hubStatus === 'failed' ||
      group.mail.hubStatus === 'partial' ||
      (group.mail.status === 'delivered' && group.mail.hubStatus === null)),
  );
  const mailActions = group.mail ? (
    <MailActionsPanel
      mail={group.mail}
      busy={mailBusy}
      onRetry={onRetryMail}
      onPurge={onPurgeMail}
    />
  ) : null;
  const showProcess = Boolean(reason || dedup || mailTrouble);
  const targets = buildDetailTargets(group, gatewayDeliveries);
  const subject = group.audit
    ? auditMessageDisplay(group.audit).subject
    : group.mail?.title?.trim() ||
      outboxEvent?.title?.trim() ||
      group.deliveries[0]?.title?.trim() ||
      '';
  const payloads = detailPayloads(group, subject);
  const aiOutput = audit
    ? revealOriginal
      ? audit.ai.output
      : maskAiOutput(audit.ai.output, audit.normalized.event, audit.redaction.hits)
    : undefined;
  const aiOutputHidden = Boolean(audit?.ai.output && aiOutput === null);
  const tokenDisplay = audit?.ai.tokenUsage
    ? formatTokenCount(aiTokenTotal(audit.ai.tokenUsage), locale)
    : null;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {!showReceive && <MessageResultBadge group={group} />}
      {showReceive ? (
        <StageCard title={t('hub.audits.detail.stage.received')}>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <MessageResultBadge group={group} />
            {sourceLabel && !group.mail ? (
              <Badge tone="accent" mono={!sourceName} title={sourceBadgeTitle}>
                {sourceLabel}
              </Badge>
            ) : null}
            {receivedAt ? (
              <span className="font-mono text-fg-muted tabular-nums">
                {formatTimestamp(receivedAt, locale)}
              </span>
            ) : null}
          </div>
          {envelopeAudit ? (
            <AuditEnvelopeSection audit={envelopeAudit} compact hideHeading hideSubject />
          ) : mailSender ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="text-fg-muted">{t('hub.audits.detail.sender')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={mailSender}>
                {mailSender}
              </dd>
            </dl>
          ) : null}
          {webhookContent ? (
            <div className="rounded-md border border-border/70 bg-canvas/40 px-2.5 py-2 text-xs wrap-break-word whitespace-pre-wrap text-fg">
              {webhookContent}
            </div>
          ) : null}
        </StageCard>
      ) : null}

      <AuditTimeline
        group={group}
        audit={audit}
        outboxDetail={outboxDetail ?? null}
        targets={targets}
      />

      {!audit && outboxEvent ? (
        <StageCard title={t('hub.audits.detail.originalMail')}>
          <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
            <DetailField label={t('hub.audits.detail.mailAccount')}>
              {outboxEvent.accountName ||
                outboxEvent.accountAddress ||
                outboxEvent.accountId ||
                '—'}
            </DetailField>
            <DetailField label={t('hub.audits.detail.mailFolder')}>
              {outboxEvent.folder
                ? `${outboxEvent.folder}${outboxEvent.uid !== null ? ` #${outboxEvent.uid}` : ''}${
                    outboxEvent.uidValidity !== null
                      ? ` (UIDVALIDITY ${outboxEvent.uidValidity})`
                      : ''
                  }`
                : '—'}
            </DetailField>
            <DetailField label={t('hub.audits.detail.sender')}>
              {[outboxEvent.sender.name, outboxEvent.sender.address].filter(Boolean).join(' ') ||
                '—'}
            </DetailField>
            <DetailField label={t('hub.audits.detail.mailRecipient')}>
              {[outboxEvent.recipientName, outboxEvent.recipientAddress]
                .filter(Boolean)
                .join(' ') || '—'}
            </DetailField>
          </dl>
          {outboxEvent.attachments.length > 0 ? (
            <div className="flex flex-col gap-1 text-xs">
              <span className="text-fg-muted">
                {t('hub.audits.detail.mailAttachments', {
                  count: outboxEvent.attachments.length,
                })}
              </span>
              <ul className="flex flex-col gap-0.5 font-mono text-[11px] text-fg-muted">
                {outboxEvent.attachments.map((attachment, index) => (
                  <li key={`${attachment.filename}-${index}`} className="truncate">
                    {attachment.filename} · {attachment.contentType}
                    {attachment.size !== null ? ` · ${attachment.size} B` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {outboxEvent.parseError ? (
            <p className="rounded border border-warning/40 bg-warning-soft px-2 py-1 text-[11px] wrap-break-word text-warning">
              {t('hub.audits.detail.mailParseError')}: {outboxEvent.parseError}
            </p>
          ) : null}
          {outboxEvent.truncated ? (
            <p className="rounded border border-warning/40 bg-warning-soft px-2 py-1 text-[11px] text-warning">
              {t('hub.audits.detail.mailTruncated', {
                length: outboxEvent.originalLength ?? 0,
              })}
            </p>
          ) : null}
          <DetailFold title={t('hub.audits.detail.mailBody')}>
            <p className="max-h-96 overflow-auto rounded-md border border-border/70 bg-canvas/40 p-2.5 text-xs wrap-break-word whitespace-pre-wrap text-fg">
              {outboxEvent.content || t('hub.audits.detail.mailBodyEmpty')}
            </p>
          </DetailFold>
        </StageCard>
      ) : !audit && outboxLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : null}

      {showProcess ? (
        <StageCard title={t('hub.audits.detail.stage.processed')}>
          {reason && !dedup ? (
            <p className="rounded-md border border-border bg-subtle/60 px-3 py-2 text-xs text-fg">
              {reason}
            </p>
          ) : null}
          {dedup ? (
            <AuditDedupSummary
              match={dedup}
              reference={audit?.dedupReference}
              mailbox={audit?.dedupMailbox}
              compact
              hideStatus
            />
          ) : null}
          {mailTrouble && mailActions}
        </StageCard>
      ) : null}

      <AiStage
        audit={audit}
        output={aiOutput}
        fallbackStatus={group.audit?.aiStatus ?? null}
        loading={loadingAudit}
      />
      {audit ? <RoutingStage audit={audit} /> : null}

      {targets.length > 0 && (
        <StageCard title={t('hub.audits.detail.targetsTitle')}>
          <ul className="flex flex-col gap-2">
            {targets.map((target) => (
              <TargetRow
                key={target.id}
                target={target}
                retrying={Boolean(retryingIds?.has(target.id) || retryingId === target.id)}
                onRetry={() => onRetryTarget(target)}
              />
            ))}
          </ul>
        </StageCard>
      )}
      <DetailPayloads payloads={payloads} />

      <AuditTechnicalDetails
        group={group}
        audit={audit}
        mailActions={mailTrouble ? null : mailActions}
        aiOutput={aiOutput}
        aiOutputHidden={aiOutputHidden}
        tokenDisplay={tokenDisplay}
        revealOriginal={revealOriginal}
        canReveal={Boolean(
          audit && audit.ai.externalRequestMade && audit.redaction.hits.length > 0,
        )}
        onToggleReveal={onToggleReveal}
      />
    </div>
  );
}
