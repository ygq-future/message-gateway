import { useEffect, useState } from 'react';
import { Badge, Button, CodeBlock, Drawer, Skeleton, useI18n } from '@mg/ui';
import { categoryLabel, suppressionLabel } from './routing/model';
import {
  formatTimestamp,
  hubApi,
  type AiPipelineStatus,
  type AuditRecord,
  type AuditStatus,
  type MailDedupMatch,
} from '../api';

const AUDIT_STATUS_TONE: Record<AuditStatus, 'success' | 'warning' | 'neutral' | 'danger'> = {
  dispatched: 'success',
  suppressed: 'warning',
  dropped: 'warning',
  dispatch_failed: 'danger',
  unrouted: 'neutral',
  deduplicated: 'neutral',
};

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

/** Explains why a mail event was skipped and which earlier event/account it matched. */
export function AuditDedupSummary({ match }: { match: MailDedupMatch }) {
  const { t } = useI18n();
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
        <dt className="text-fg-muted">{t('hub.audits.dedup.firstAccount')}</dt>
        <dd className="truncate text-right font-mono text-fg">{match.firstAccountId}</dd>
        <dt className="text-fg-muted">{t('hub.audits.dedup.account')}</dt>
        <dd className="truncate text-right font-mono text-fg">{match.accountId}</dd>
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
  const [audit, setAudit] = useState<AuditRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    hubApi
      .getAudit(auditId)
      .then((response) => {
        if (active) setAudit(response.audit);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.audits.detailLoadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [auditId, t]);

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
            <Badge tone={AUDIT_STATUS_TONE[audit.status]} dot>
              {t(`hub.audits.status.${audit.status}`)}
            </Badge>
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

          {audit.routing.dedup ? <AuditDedupSummary match={audit.routing.dedup} /> : null}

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
            <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.stage.normalized')}</h3>
            <CodeBlock
              label={t('hub.dryRun.normalized.event')}
              code={JSON.stringify(audit.normalized.event, null, 2)}
              language="json"
            />
          </section>

          <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-fg">{t('hub.dryRun.stage.redaction')}</h3>
              <Badge tone={audit.redaction.totalHits > 0 ? 'warning' : 'neutral'} mono>
                {t('hub.dryRun.redaction.totalHits', { count: audit.redaction.totalHits })}
              </Badge>
            </div>
            {audit.redaction.hits.length > 0 ? (
              <ul className="flex flex-col gap-1 text-xs">
                {audit.redaction.hits.map((hit, index) => (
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
              <dd className="text-right font-mono text-fg tabular-nums">{audit.ai.latencyMs}ms</dd>
              <dt className="text-fg-muted">{t('hub.dryRun.ai.external')}</dt>
              <dd className="text-right font-mono text-fg">
                {audit.ai.externalRequestMade
                  ? t('hub.dryRun.ai.externalYes')
                  : t('hub.dryRun.ai.externalNo')}
              </dd>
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
      ) : null}
    </Drawer>
  );
}
