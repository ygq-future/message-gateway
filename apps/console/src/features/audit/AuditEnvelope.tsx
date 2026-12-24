import type { AuditDedupMailbox, AuditDedupReference, MailDedupMatch } from '@mg/shared/contracts';
import { Badge, useI18n } from '@mg/ui';
import {
  auditDedupMailboxLabel,
  auditDedupReferenceSender,
  auditDedupReferenceSubject,
  auditMessageDisplay,
  auditSourceDetail,
  type AuditMessageDisplayInput,
} from '../../shared/presentation';

export function AuditDedupSummary({
  match,
  reference,
  mailbox,
  compact = false,
  hideStatus = false,
}: {
  match: MailDedupMatch;
  reference?: AuditDedupReference;
  mailbox?: AuditDedupMailbox;
  compact?: boolean;
  hideStatus?: boolean;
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
    <section
      className={
        compact
          ? 'flex flex-col gap-1.5 rounded-md border border-border/70 bg-canvas/40 p-2.5'
          : 'flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-3'
      }
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          className={
            compact ? 'text-xs font-semibold text-fg-muted' : 'text-sm font-semibold text-fg'
          }
        >
          {t('hub.audits.dedup.title')}
        </h3>
        {hideStatus ? null : (
          <Badge tone="neutral" dot>
            {t('hub.audits.status.deduplicated')}
          </Badge>
        )}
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

export type AuditEnvelopeView = AuditMessageDisplayInput & {
  status: string;
  origin?: 'hook' | 'internal';
  sourceKey?: string;
  sourceName?: string | null;
};

export function AuditEnvelopeSection({
  audit,
  compact = false,
  hideHeading = false,
  hideSubject = false,
}: {
  audit: AuditEnvelopeView;
  compact?: boolean;
  hideHeading?: boolean;
  hideSubject?: boolean;
}) {
  const { t } = useI18n();
  const display = auditMessageDisplay(audit);
  const isHook = audit.origin === 'hook';
  const subject = display.subject
    ? display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject
    : t('hub.audits.noSubject');
  const sender = display.sender
    ? display.senderIsReference
      ? t('hub.audits.dedup.referenceSenderValue', { sender: display.sender })
      : display.sender
    : isHook
      ? ''
      : t('hub.audits.unknownSender');
  const sourceName = isHook ? (audit.sourceName?.trim() ?? '') : '';
  const sourceKey = isHook ? (audit.sourceKey?.trim() ?? '') : '';
  const sourceTitle =
    sourceName && sourceKey && sourceName !== sourceKey
      ? `${sourceName} (${sourceKey})`
      : sourceName || sourceKey;
  const mailbox = auditSourceDetail({ ...audit, sourceFolder: null });
  const address = audit.recipientAddress?.trim().toLowerCase();
  const sameMailbox =
    address &&
    [audit.sourceMailboxAddress, audit.sourceMailbox, audit.dedupMailbox?.address].some(
      (value) => value?.trim().toLowerCase() === address,
    );
  const recipient = sameMailbox ? '' : display.recipient;
  const hasRows = Boolean(
    !hideSubject || sourceTitle || sender || recipient || mailbox || audit.sourceFolder,
  );
  if (!hasRows && !display.referenceMissing) return null;
  return (
    <section
      className={
        compact
          ? 'flex flex-col gap-1.5'
          : 'flex flex-col gap-2 rounded-lg border border-border bg-surface p-3'
      }
    >
      {hideHeading ? null : (
        <h3
          className={
            compact ? 'text-xs font-semibold text-fg-muted' : 'text-sm font-semibold text-fg'
          }
        >
          {t('hub.audits.detail.envelopeTitle')}
        </h3>
      )}
      {hasRows ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          {hideSubject ? null : (
            <>
              <dt className="text-fg-muted">{t('hub.audits.detail.subject')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={subject}>
                {subject}
              </dd>
            </>
          )}
          {sourceTitle ? (
            <>
              <dt className="text-fg-muted">{t('hub.audits.detail.sourceKey')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={sourceTitle}>
                {sourceName ? (
                  <>
                    <span>{sourceName}</span>
                    {sourceKey && sourceKey !== sourceName ? (
                      <span className="ml-1 font-mono text-[11px] text-fg-muted">
                        ({sourceKey})
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span className="font-mono">{sourceKey}</span>
                )}
              </dd>
            </>
          ) : null}
          {sender ? (
            <>
              <dt className="text-fg-muted">{t('hub.audits.detail.sender')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={sender}>
                {sender}
              </dd>
            </>
          ) : null}
          {recipient && (
            <>
              <dt className="text-fg-muted">{t('hub.audits.detail.recipient')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={recipient}>
                {recipient}
              </dd>
            </>
          )}
          {mailbox && (
            <>
              <dt className="text-fg-muted">{t('hub.audits.detail.mailbox')}</dt>
              <dd className="min-w-0 truncate text-right text-fg" title={mailbox}>
                {mailbox}
              </dd>
            </>
          )}
          {audit.sourceFolder && (
            <>
              <dt className="text-fg-muted">{t('hub.audits.detail.folder')}</dt>
              <dd className="min-w-0 truncate text-right font-mono text-fg">
                {audit.sourceFolder}
              </dd>
            </>
          )}
        </dl>
      ) : null}
      {display.referenceMissing ? (
        <p className="text-[11px] text-fg-muted">{t('hub.audits.dedup.referenceUnavailable')}</p>
      ) : null}
    </section>
  );
}
