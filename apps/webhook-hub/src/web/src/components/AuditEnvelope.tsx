import { Badge, useI18n } from '@mg/ui';
import type { AuditDedupMailbox, AuditDedupReference, MailDedupMatch } from '../api';
import {
  auditDedupMailboxLabel,
  auditDedupReferenceSender,
  auditDedupReferenceSubject,
  auditMessageDisplay,
  auditSourceDetail,
  type AuditMessageDisplayInput,
} from '../presentation';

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
