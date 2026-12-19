import { CodeBlock, useI18n } from '@mg/ui';
import type { AiPatch, AuditRecord } from '../api';
import type { MessageDeliveryGroup } from '../chat/api';
import type { TokenCountDisplay } from '../presentation';
import { AuditEventJson } from './AuditRedaction';
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { AuditMailCallback } from './audit-detail-model';
export function DetailFold({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details
      className={`group rounded-lg border border-border bg-surface ${className ?? ''}`.trim()}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <ChevronDown
          className="size-3.5 shrink-0 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="flex flex-col gap-3 border-t border-border/70 p-3">{children}</div>
    </details>
  );
}

export function DetailField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-fg-subtle">{label}</dt>
      <dd className="font-mono break-all text-fg">{children}</dd>
    </div>
  );
}

export interface AuditTechnicalDetailsProps {
  group: MessageDeliveryGroup;
  audit: AuditRecord | null;
  mailCallback: AuditMailCallback | null;
  mailActions: ReactNode;
  aiOutput: AiPatch | null | undefined;
  aiOutputHidden: boolean;
  tokenDisplay: TokenCountDisplay | null;
  revealOriginal: boolean;
  canReveal: boolean;
  onToggleReveal: () => void;
}

export function AuditTechnicalDetails({
  group,
  audit,
  mailCallback,
  mailActions,
  aiOutput,
  aiOutputHidden,
  tokenDisplay,
  revealOriginal,
  canReveal,
  onToggleReveal,
}: AuditTechnicalDetailsProps) {
  const { t } = useI18n();
  const eventId = group.eventId || audit?.eventId || group.audit?.eventId || '';
  const auditId = audit?.id || group.audit?.id || '';
  const sourceKey = group.sourceKey || audit?.sourceKey || group.audit?.sourceKey || '';
  if (!audit && !eventId && !sourceKey && !group.mail && !group.jobStatus) return null;
  const headers = audit?.ingress.headers ?? {};
  const hasHeaders = Object.keys(headers).length > 0;

  return (
    <div className="flex flex-col gap-2">
      <DetailFold title={t('hub.audits.detail.technical')}>
        {mailActions}
        <dl className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
          {eventId ? (
            <DetailField label={t('gateway.deliveries.field.eventId')}>{eventId}</DetailField>
          ) : null}
          {auditId ? (
            <DetailField label={t('hub.audits.detail.auditId')}>{auditId}</DetailField>
          ) : null}
          {sourceKey ? (
            <DetailField label={t('hub.audits.detail.sourceKey')}>{sourceKey}</DetailField>
          ) : null}
          {group.mail ? (
            <DetailField label={t('hub.audits.detail.mailId')}>{group.mail.id}</DetailField>
          ) : null}
          {group.jobStatus ? (
            <DetailField label={t('hub.audits.detail.jobStatus')}>{group.jobStatus}</DetailField>
          ) : null}
          {audit ? (
            <>
              <DetailField label={t('hub.dryRun.ingress.origin')}>
                {audit.ingress.origin}
              </DetailField>
              <DetailField label={t('hub.dryRun.ingress.contentType')}>
                {audit.ingress.contentType ?? '—'}
              </DetailField>
              <DetailField label={t('hub.dryRun.ingress.bodyBytes')}>
                {audit.ingress.bodyBytes}
              </DetailField>
              <DetailField label={t('hub.dryRun.ingress.rawPayload')}>
                {t(audit.hasRawPayload ? 'hub.audits.rawRetained' : 'hub.audits.rawExpired')}
              </DetailField>
              <DetailField label={t('hub.dryRun.ai.policy')}>{audit.ai.policy}</DetailField>
              <DetailField label={t('hub.dryRun.ai.latency')}>{audit.ai.latencyMs}ms</DetailField>
              <DetailField label={t('hub.dryRun.ai.external')}>
                {t(
                  audit.ai.externalRequestMade
                    ? 'hub.dryRun.ai.externalYes'
                    : 'hub.dryRun.ai.externalNo',
                )}
              </DetailField>
              {tokenDisplay ? (
                <DetailField label={t('hub.audits.detail.tokens')}>
                  <span title={tokenDisplay.exact} aria-label={tokenDisplay.exact}>
                    {tokenDisplay.compact}
                  </span>
                </DetailField>
              ) : null}
            </>
          ) : null}
        </dl>
        {hasHeaders ? (
          <CodeBlock
            label={t('hub.dryRun.ingress.headers')}
            code={JSON.stringify(headers, null, 2)}
            language="json"
          />
        ) : null}
        {mailCallback ? (
          <div className="flex flex-col gap-2">
            <h4 className="text-xs font-semibold text-fg-muted">
              {t('hub.audits.detail.mailCallbackTitle')}
            </h4>
            <dl className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
              <DetailField label={t('hub.audits.detail.mailJob')}>
                {mailCallback.mailJobStatus} / {mailCallback.callbackStatus}
              </DetailField>
              <DetailField label={t('hub.audits.detail.mailCollector')}>
                {mailCallback.mailCollectorOnline
                  ? (mailCallback.outboxStatus ?? '—')
                  : t('hub.overview.module.offline')}
              </DetailField>
              {mailCallback.callbackAttempts > 0 ? (
                <DetailField label={t('gateway.deliveries.field.attempts')}>
                  {mailCallback.callbackAttempts}
                </DetailField>
              ) : null}
            </dl>
            {mailCallback.callbackError || mailCallback.outboxError ? (
              <p className="rounded border border-danger/30 bg-danger-soft px-2 py-1 text-[11px] break-words text-danger">
                {mailCallback.callbackError ?? mailCallback.outboxError}
              </p>
            ) : null}
          </div>
        ) : null}
      </DetailFold>

      {audit ? (
        <DetailFold title={t('hub.audits.detail.normalized')}>
          <AuditEventJson
            event={audit.normalized.event}
            redaction={audit.redaction}
            revealed={revealOriginal}
            canReveal={canReveal}
            onToggle={onToggleReveal}
            hideTitle
          />
        </DetailFold>
      ) : null}

      {audit?.ai.output ? (
        <DetailFold title={t('hub.audits.detail.aiOutputTitle')}>
          {aiOutputHidden ? (
            <p className="text-xs text-fg-muted">{t('hub.audits.detail.aiOutputHidden')}</p>
          ) : aiOutput ? (
            <CodeBlock code={JSON.stringify(aiOutput, null, 2)} language="json" />
          ) : null}
        </DetailFold>
      ) : null}
    </div>
  );
}
