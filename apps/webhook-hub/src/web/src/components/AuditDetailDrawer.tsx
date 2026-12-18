import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  CodeBlock,
  Drawer,
  Skeleton,
  useI18n,
  useToast,
  type TranslationKey,
} from '@mg/ui';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { categoryLabel, PROVIDER_TYPE_KEYS, suppressionLabel } from './routing/model';
import {
  formatTimestamp,
  hubApi,
  type AiPipelineStatus,
  type AuditDedupMailbox,
  type AuditDedupReference,
  type AuditRecord,
  type GatewayDeliveryStatusItem,
  type MailDedupMatch,
  type MessageDeliveryOutcomeSummary,
} from '../api';
import {
  OUTCOME_TONE,
  aiTokenTotal,
  auditDedupMailboxLabel,
  auditDedupReferenceSender,
  auditDedupReferenceSubject,
  auditMessageDisplay,
  auditSourceDetail,
  formatTokenCount,
  type AuditMessageDisplayInput,
} from '../presentation';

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

function isKnownOutcomeReason(reason: string): reason is keyof typeof OUTCOME_REASON_KEYS {
  return Object.prototype.hasOwnProperty.call(OUTCOME_REASON_KEYS, reason);
}

const AI_STATUS_TONE: Record<AiPipelineStatus, 'success' | 'warning' | 'neutral' | 'danger'> = {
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

export function AiRequestRedaction({
  requested,
  redaction,
}: {
  requested: boolean;
  redaction: AuditRecord['redaction'];
}) {
  const { t } = useI18n();
  if (!requested) return null;
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.stage.redaction')}</h3>
        <Badge tone={redaction.totalHits > 0 ? 'warning' : 'neutral'} mono>
          {t('hub.dryRun.redaction.totalHits', { count: redaction.totalHits })}
        </Badge>
      </div>
      {redaction.hits.length > 0 ? (
        <ul className="flex flex-col gap-1 text-xs">
          {redaction.hits.map((hit, index) => (
            <li
              key={`${hit.ruleKey}-${index}`}
              className="flex items-center justify-between gap-2 rounded border border-border/70 bg-canvas/40 px-2 py-1"
            >
              <span className="truncate text-fg-muted">{hit.field}</span>
              <Badge tone="warning" mono>
                {hit.placeholder}
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-fg-muted">{t('hub.dryRun.redaction.noHits')}</p>
      )}
    </section>
  );
}
export function AuditDedupSummary({
  match,
  reference,
  mailbox,
}: {
  match: MailDedupMatch;
  reference?: AuditDedupReference;
  mailbox?: AuditDedupMailbox;
}) {
  const { t } = useI18n();
  const referenceSubject = auditDedupReferenceSubject(reference);
  const referenceSender = auditDedupReferenceSender(reference);
  const collectingMailbox = auditDedupMailboxLabel(mailbox);
  const collectingValue =
    collectingMailbox && collectingMailbox !== match.accountId
      ? `${collectingMailbox} (${match.accountId})`
      : match.accountId;
  return (
    <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">{t('hub.audits.dedup.title')}</h3>
        <Badge tone="neutral" dot>
          {t('hub.audits.status.deduplicated')}
        </Badge>
      </div>
      <p className="text-xs text-fg-muted">{t('hub.audits.dedup.description')}</p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-fg-muted">{t('hub.audits.dedup.originalEventId')}</dt>
        <dd className="truncate text-right font-mono text-fg">{match.firstEventId}</dd>
        {reference ? (
          reference.available ? (
            <>
              <dt className="text-fg-muted">{t('hub.audits.dedup.referenceSubject')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={referenceSubject}>
                {referenceSubject || t('hub.audits.noSubject')}
              </dd>
              <dt className="text-fg-muted">{t('hub.audits.dedup.referenceSender')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={referenceSender}>
                {referenceSender || t('hub.audits.unknownSender')}
              </dd>
            </>
          ) : (
            <>
              <dt className="text-fg-muted">{t('hub.audits.dedup.referenceTitle')}</dt>
              <dd className="text-right text-fg-muted">
                {t('hub.audits.dedup.referenceUnavailable')}
              </dd>
            </>
          )
        ) : null}
        <dt className="text-fg-muted">{t('hub.audits.dedup.firstAccount')}</dt>
        <dd className="truncate text-right text-fg" title={match.firstAccountId}>
          {auditDedupMailboxLabel(reference?.mailbox) || match.firstAccountId}
        </dd>
        <dt className="text-fg-muted">{t('hub.audits.dedup.account')}</dt>
        <dd className="min-w-0 truncate text-right font-mono text-fg" title={collectingValue}>
          {collectingValue}
        </dd>
        {match.groupName ? (
          <>
            <dt className="text-fg-muted">{t('hub.audits.dedup.group')}</dt>
            <dd className="truncate text-right text-fg">{match.groupName}</dd>
          </>
        ) : null}
        <dt className="text-fg-muted">{t('hub.audits.dedup.rule')}</dt>
        <dd className="text-right text-fg">
          {t('hub.audits.dedup.ruleValue', {
            mode: t(`hub.audits.dedup.mode.${match.mode}`),
            scope: t(`hub.audits.dedup.scope.${match.scope}`),
            minutes: match.windowMinutes,
          })}
        </dd>
        <dt className="text-fg-muted">{t('hub.audits.dedup.stripForwardHeaders')}</dt>
        <dd className="text-right text-fg">
          {match.stripForwardHeaders
            ? t('hub.audits.dedup.stripForwardHeadersOn')
            : t('hub.audits.dedup.stripForwardHeadersOff')}
        </dd>
      </dl>
    </section>
  );
}

export type AuditEnvelopeView = AuditMessageDisplayInput & { status: string };

export function AuditEnvelopeSection({ audit }: { audit: AuditEnvelopeView }) {
  const { t } = useI18n();
  const display = auditMessageDisplay(audit);
  const subject = display.subject
    ? display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject
    : t('hub.audits.noSubject');
  const sender = display.sender
    ? display.senderIsReference
      ? t('hub.audits.dedup.referenceSenderValue', { sender: display.sender })
      : display.sender
    : t('hub.audits.unknownSender');
  const recipient =
    display.recipient || (audit.status === 'deduplicated' ? '—' : t('hub.audits.unknownRecipient'));
  const mailbox = auditSourceDetail({ ...audit, sourceFolder: null });
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
      <h3 className="text-sm font-semibold text-fg">{t('hub.audits.detail.envelopeTitle')}</h3>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-fg-muted">{t('hub.audits.detail.subject')}</dt>
        <dd className="min-w-0 truncate text-right text-fg" title={subject}>
          {subject}
        </dd>
        <dt className="text-fg-muted">{t('hub.audits.detail.sender')}</dt>
        <dd className="min-w-0 truncate text-right text-fg" title={sender}>
          {sender}
        </dd>
        {(display.recipient || audit.status !== 'deduplicated') && (
          <>
            {' '}
            <dt className="text-fg-muted">{t('hub.audits.detail.recipient')}</dt>
            <dd className="min-w-0 truncate text-right text-fg" title={recipient}>
              {recipient}
            </dd>
          </>
        )}
        <dt className="text-fg-muted">{t('hub.audits.detail.mailbox')}</dt>
        <dd className="min-w-0 truncate text-right text-fg" title={mailbox}>
          {mailbox || '—'}
        </dd>
        <dt className="text-fg-muted">{t('hub.audits.detail.folder')}</dt>
        <dd className="min-w-0 truncate text-right font-mono text-fg">
          {audit.sourceFolder ?? '—'}
        </dd>
      </dl>
      {display.referenceMissing ? (
        <p className="text-[11px] text-fg-muted">{t('hub.audits.dedup.referenceUnavailable')}</p>
      ) : null}
    </section>
  );
}

export interface AuditDetailDrawerProps {
  open: boolean;
  auditId: string;
  onOpenChange: (open: boolean) => void;
  onImport: (audit: AuditRecord) => void;
}

export function AuditDetailDrawer({
  open,
  auditId,
  onOpenChange,
  onImport,
}: AuditDetailDrawerProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [audit, setAudit] = useState<AuditRecord | null>(null);
  const [deliveryOutcome, setDeliveryOutcome] = useState<MessageDeliveryOutcomeSummary | null>(
    null,
  );
  const [deliveries, setDeliveries] = useState<GatewayDeliveryStatusItem[]>([]);
  const [mailCallback, setMailCallback] = useState<{
    mailJobStatus: string;
    callbackStatus: string;
    callbackAttempts: number;
    callbackError: string | null;
    mailCollectorOnline: boolean;
    outboxStatus: string | null;
    outboxError: string | null;
  } | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDetail = useCallback(() => {
    setLoading(true);
    hubApi
      .getAudit(auditId)
      .then((response) => {
        setAudit(response.audit);
        setDeliveryOutcome(response.deliveryOutcome ?? null);
        setDeliveries(response.deliveries ?? []);
        setMailCallback(response.mailCallback ?? null);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(
          t('hub.audits.detailLoadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      })
      .finally(() => {
        setLoading(false);
      });
  }, [auditId, t]);

  useEffect(() => {
    let active = true;
    hubApi
      .getAudit(auditId)
      .then((response) => {
        if (!active) return;
        setAudit(response.audit);
        setDeliveryOutcome(response.deliveryOutcome ?? null);
        setDeliveries(response.deliveries ?? []);
        setMailCallback(response.mailCallback ?? null);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          t('hub.audits.detailLoadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [auditId, t]);

  const handleRetryDelivery = async (deliveryId: string) => {
    if (!audit) return;
    setRetryingId(deliveryId);
    try {
      const res = await hubApi.retryAuditDelivery(audit.id, deliveryId);
      if (res.ok) {
        toast.notify({ tone: 'success', title: t('hub.audits.detail.retrySuccess') });
        loadDetail();
      } else {
        toast.notify({ tone: 'error', title: res.error ?? 'Retry failed' });
      }
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setRetryingId(null);
    }
  };

  const tokenDisplay =
    audit?.ai.tokenUsage !== undefined
      ? formatTokenCount(aiTokenTotal(audit.ai.tokenUsage), locale)
      : null;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('hub.audits.detailTitle')}
      description={audit ? audit.eventId : undefined}
      footer={
        audit && audit.status !== 'deduplicated' ? (
          <Button variant="primary" onClick={() => onImport(audit)}>
            {t('hub.audits.importToDryRun')}
          </Button>
        ) : undefined
      }
    >
      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {audit ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {deliveryOutcome ? (
              <Badge tone={OUTCOME_TONE[deliveryOutcome.outcome]} dot>
                {audit.status === 'deduplicated'
                  ? t('hub.audits.status.deduplicated')
                  : t(`hub.audits.outcome.${deliveryOutcome.outcome}`)}
              </Badge>
            ) : (
              <Badge tone="neutral" dot>
                {t(`hub.audits.status.${audit.status}`)}
              </Badge>
            )}
            <Badge tone={AI_STATUS_TONE[audit.aiStatus]}>
              {t(`hub.audits.aiStatus.${audit.aiStatus}`)}
            </Badge>
            <Badge tone="neutral" mono>
              {audit.receivedAt.slice(0, 19).replace('T', ' ')}
            </Badge>
            <Badge tone="accent" mono>
              {audit.sourceKey}
            </Badge>
            {audit.hasRawPayload ? (
              <Badge tone="info">{t('hub.audits.rawRetained')}</Badge>
            ) : (
              <Badge tone="neutral">{t('hub.audits.rawExpired')}</Badge>
            )}
          </div>

          <AuditEnvelopeSection audit={audit} />

          {deliveryOutcome?.reason ? (
            <p className="rounded-md border border-border bg-subtle/60 px-3 py-2 text-xs text-fg">
              {isKnownOutcomeReason(deliveryOutcome.reason)
                ? t(OUTCOME_REASON_KEYS[deliveryOutcome.reason])
                : deliveryOutcome.reason}
            </p>
          ) : null}

          <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
            <h3 className="text-sm font-semibold text-fg">{t('hub.audits.detail.targetsTitle')}</h3>
            {deliveries.length === 0 ? (
              <p className="text-xs text-fg-muted">{t('hub.audits.detail.targetsEmpty')}</p>
            ) : (
              <ul className="flex flex-col gap-2 text-xs">
                {deliveries.map((item) => {
                  const statusTone =
                    item.status === 'delivered'
                      ? 'success'
                      : item.status === 'dead_letter'
                        ? 'danger'
                        : item.status === 'retrying'
                          ? 'warning'
                          : 'info';
                  return (
                    <li
                      key={item.id}
                      className="flex flex-col gap-1 rounded border border-border/70 bg-canvas/40 p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="font-medium text-fg">
                            {item.targetLabel ?? `${item.targetType}:${item.targetId}`}
                          </span>
                          <Badge tone="neutral">{t(PROVIDER_TYPE_KEYS[item.providerType])}</Badge>
                          <Badge tone={statusTone} dot>
                            {item.status}
                          </Badge>
                        </div>
                        {item.status === 'dead_letter' ? (
                          <Button
                            size="sm"
                            variant="outline"
                            leadingIcon={<RefreshCw className="size-3" />}
                            loading={retryingId === item.id}
                            onClick={() => {
                              void handleRetryDelivery(item.id);
                            }}
                          >
                            {t('hub.audits.detail.retryDelivery')}
                          </Button>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-muted">
                        <span className="font-mono">{item.channelAlias}</span>
                        <span>
                          attempts {item.attemptCount}/{item.maxAttempts}
                          {item.deliveredAt
                            ? ` · ${formatTimestamp(item.deliveredAt, locale)}`
                            : ''}
                        </span>
                      </div>
                      {item.lastError ? (
                        <p className="text-[11px] text-danger">{item.lastError}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {mailCallback ? (
            <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3 text-xs">
              <h3 className="text-sm font-semibold text-fg">
                {t('hub.audits.detail.mailCallbackTitle')}
              </h3>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                <dt className="text-fg-muted">Hub Job</dt>
                <dd className="text-right font-mono text-fg">
                  {mailCallback.mailJobStatus} / {mailCallback.callbackStatus}
                </dd>
                <dt className="text-fg-muted">Mail Collector</dt>
                <dd className="text-right font-mono text-fg">
                  {mailCallback.mailCollectorOnline
                    ? (mailCallback.outboxStatus ?? '—')
                    : t('hub.overview.module.offline')}
                </dd>
              </dl>
              {mailCallback.callbackError || mailCallback.outboxError ? (
                <p className="text-[11px] text-danger">
                  {mailCallback.callbackError ?? mailCallback.outboxError}
                </p>
              ) : null}
            </section>
          ) : null}

          {audit.routing.dedup ? (
            <AuditDedupSummary
              match={audit.routing.dedup}
              reference={audit.dedupReference}
              mailbox={audit.dedupMailbox}
            />
          ) : null}

          <details className="group flex flex-col gap-2 rounded-lg border border-border bg-subtle/40 p-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
              <span>{t('hub.audits.detail.expandStage')}</span>
              <ChevronDown
                className="size-3.5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
                aria-hidden="true"
              />
            </summary>
            <div className="mt-3 flex flex-col gap-3">
              <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3">
                <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.stage.ingress')}</h3>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <dt className="text-fg-muted">{t('hub.dryRun.ingress.origin')}</dt>
                  <dd className="text-right font-mono text-fg">{audit.ingress.origin}</dd>
                  <dt className="text-fg-muted">{t('hub.dryRun.ingress.contentType')}</dt>
                  <dd className="truncate text-right font-mono text-fg">
                    {audit.ingress.contentType ?? '—'}
                  </dd>
                  <dt className="text-fg-muted">{t('hub.dryRun.ingress.bodyBytes')}</dt>
                  <dd className="text-right font-mono text-fg tabular-nums">
                    {audit.ingress.bodyBytes}
                  </dd>
                  <dt className="text-fg-muted">{t('hub.dryRun.ingress.receivedAt')}</dt>
                  <dd className="text-right font-mono text-fg">
                    {formatTimestamp(audit.ingress.receivedAt, locale)}
                  </dd>
                </dl>
                <CodeBlock
                  label={t('hub.dryRun.ingress.headers')}
                  code={JSON.stringify(audit.ingress.headers, null, 2)}
                  language="json"
                />
              </section>

              <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
                <h3 className="text-sm font-semibold text-fg">
                  {t('hub.dryRun.stage.normalized')}
                </h3>
                <CodeBlock
                  label={t('hub.dryRun.normalized.event')}
                  code={JSON.stringify(audit.normalized.event, null, 2)}
                  language="json"
                />
              </section>

              <AiRequestRedaction
                requested={audit.ai.externalRequestMade}
                redaction={audit.redaction}
              />

              <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.stage.ai')}</h3>
                  <Badge tone={AI_STATUS_TONE[audit.ai.status]}>
                    {t(`hub.audits.aiStatus.${audit.ai.status}`)}
                  </Badge>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <dt className="text-fg-muted">{t('hub.dryRun.ai.policy')}</dt>
                  <dd className="text-right font-mono text-fg">{audit.ai.policy}</dd>
                  <dt className="text-fg-muted">{t('hub.dryRun.ai.latency')}</dt>
                  <dd className="text-right font-mono text-fg tabular-nums">
                    {audit.ai.latencyMs}ms
                  </dd>
                  <dt className="text-fg-muted">{t('hub.dryRun.ai.external')}</dt>
                  <dd className="text-right font-mono text-fg">
                    {audit.ai.externalRequestMade
                      ? t('hub.dryRun.ai.externalYes')
                      : t('hub.dryRun.ai.externalNo')}
                  </dd>
                  {tokenDisplay ? (
                    <>
                      <dt className="text-fg-muted">{t('hub.audits.detail.tokens')}</dt>
                      <dd
                        className="text-right font-mono text-fg tabular-nums"
                        title={tokenDisplay.exact}
                        aria-label={tokenDisplay.exact}
                      >
                        {tokenDisplay.compact}
                      </dd>
                    </>
                  ) : null}
                </dl>
                {audit.ai.output ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-fg-muted">{t('hub.dryRun.ai.category')}</span>
                    <Badge tone="neutral">{categoryLabel(audit.ai.output.category, t)}</Badge>
                  </div>
                ) : null}
                {audit.ai.error ? (
                  <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 text-xs text-danger">
                    {audit.ai.error}
                  </p>
                ) : null}
                {audit.ai.output ? (
                  <CodeBlock
                    label={t('hub.dryRun.ai.output')}
                    code={JSON.stringify(audit.ai.output, null, 2)}
                    language="json"
                  />
                ) : null}
              </section>

              <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.stage.routing')}</h3>
                  {audit.routing.suppressed ? (
                    <Badge tone="warning" dot>
                      {suppressionLabel(audit.routing.suppressionReason, t)}
                    </Badge>
                  ) : null}
                </div>
                {audit.routing.matchedRules.length > 0 ? (
                  <ul className="flex flex-col gap-1 text-xs">
                    {audit.routing.matchedRules.map((rule) => (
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
                ) : (
                  <p className="text-xs text-fg-muted">{t('hub.dryRun.routing.noPreview')}</p>
                )}
                {audit.routing.routes.length > 0 ? (
                  <ul className="flex flex-col gap-1 text-xs">
                    {audit.routing.routes.map((route) => (
                      <li
                        key={`${route.ruleId}-${route.channelAlias}`}
                        className="flex items-center justify-between gap-2 rounded border border-border/70 bg-canvas/40 px-2 py-1"
                      >
                        <span className="truncate text-fg-muted">{route.channelAlias}</span>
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
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            </div>
          </details>
        </div>
      ) : null}
    </Drawer>
  );
}
