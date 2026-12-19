import { Fragment } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  EmptyState,
  Skeleton,
  useI18n,
  type TranslateFn,
} from '@mg/ui';
import { ChevronDown, ChevronRight, Eye, PlayCircle, RotateCcw, Trash2 } from 'lucide-react';
import {
  DELIVERY_STATUS_ORDER,
  deliveryStatusTone,
  formatShortTimestamp,
  isRedrivableDelivery,
  type DeliveryJob,
  type MessageDeliveryGroup,
} from './api';
import { formatEpochMs, formatTimestamp, type OutboxEntry } from '../mail/api';
import {
  hubStatusLabel,
  hubStatusReasonText,
  hubStatusTone,
  outboxStatusTone,
} from '../mail/presentation';

function messageGroupTitle(t: TranslateFn, group: MessageDeliveryGroup): string {
  return (
    group.mail?.title?.trim() ||
    group.deliveries[0]?.title?.trim() ||
    group.eventId ||
    t('gateway.deliveries.eventFallback')
  );
}

function messageGroupSubtitle(locale: string, group: MessageDeliveryGroup): string {
  if (group.mail) {
    return [
      group.mail.senderAddress,
      formatShortTimestamp(group.mail.occurredAt ?? group.mail.updatedAt, locale),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return [group.eventId, formatShortTimestamp(group.deliveries[0]?.updatedAt, locale)]
    .filter(Boolean)
    .join(' · ');
}

function messageGroupUpdatedAt(group: MessageDeliveryGroup): string | null {
  if (group.mail) return group.mail.updatedAt;
  let latest: string | null = null;
  for (const job of group.deliveries) {
    if (!latest || job.updatedAt > latest) latest = job.updatedAt;
  }
  return latest;
}

export function MailStatusBadges({ mail }: { mail: OutboxEntry | null }) {
  const { t } = useI18n();
  if (!mail) return <Badge tone="neutral">{t('gateway.deliveries.noMailBadge')}</Badge>;
  const reason = hubStatusReasonText(t, mail.hubStatusReason);
  return (
    <div className="flex flex-wrap items-center gap-1">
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
    </div>
  );
}

export function DeliverySummaryBadges({ deliveries }: { deliveries: readonly DeliveryJob[] }) {
  const { t } = useI18n();
  if (deliveries.length === 0) {
    return <span className="text-xs text-fg-muted">{t('gateway.deliveries.noTargets')}</span>;
  }
  const counts = new Map<DeliveryJob['status'], number>();
  for (const job of deliveries) counts.set(job.status, (counts.get(job.status) ?? 0) + 1);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge tone="neutral" mono>
        {deliveries.length}
      </Badge>
      {DELIVERY_STATUS_ORDER.filter((status) => (counts.get(status) ?? 0) > 0).map((status) => (
        <Badge key={status} tone={deliveryStatusTone(status)}>
          {t(`gateway.deliveries.status.${status}`)} {counts.get(status)}
        </Badge>
      ))}
    </div>
  );
}

export interface MailEntryDetailsProps {
  entry: OutboxEntry;
  busy: boolean;
  onRetry: () => void;
  onPurge: () => void;
}

function MailEntryDetails({ entry, busy, onRetry, onPurge }: MailEntryDetailsProps) {
  const { locale, t } = useI18n();
  const hubReason = hubStatusReasonText(t, entry.hubStatusReason);
  const retryLabel =
    entry.retryMode === 'immediate'
      ? t('collector.logs.outbox.retryNow')
      : t('collector.logs.outbox.retry');
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge tone={outboxStatusTone(entry.status)} dot>
            {t(`collector.logs.status.${entry.status}`)}
          </Badge>
          {entry.pendingPhase ? (
            <Badge tone={entry.pendingPhase === 'first' ? 'neutral' : 'warning'}>
              {t(`collector.logs.outbox.phase.${entry.pendingPhase}`)}
            </Badge>
          ) : null}
          <Badge tone={hubStatusTone(entry.hubStatus)} dot title={hubReason ?? undefined}>
            {hubStatusLabel(t, entry.hubStatus, entry.hubStatusReason)}
          </Badge>
          <Badge tone="neutral" mono>
            {t('collector.logs.outbox.detailAttempts', {
              count: entry.attemptCount,
              max: entry.maxAttemptCount,
            })}
          </Badge>
          {entry.lastStatusCode !== null ? (
            <Badge tone="neutral" mono>
              HTTP {entry.lastStatusCode}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            disabled={!entry.retryable}
            loading={busy}
            leadingIcon={<PlayCircle className="size-3.5" aria-hidden="true" />}
            title={retryLabel}
            onClick={onRetry}
          >
            {retryLabel}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!entry.purgeable}
            leadingIcon={<Trash2 className="size-3.5 text-danger" aria-hidden="true" />}
            onClick={onPurge}
          >
            {t('collector.logs.outbox.purge')}
          </Button>
        </div>
      </div>
      {entry.lastError ? (
        <CodeBlock label={t('collector.logs.outbox.column.error')} code={entry.lastError} />
      ) : (
        <p className="text-xs text-fg-muted">{t('collector.logs.outbox.detailNoError')}</p>
      )}
      {entry.hubStatusReason ? (
        <p className="text-xs text-fg-muted">
          {t('collector.logs.outbox.detailHubReason', {
            reason: hubReason ?? entry.hubStatusReason,
          })}
        </p>
      ) : null}
      <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-canvas/50 p-2.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-fg-subtle">{t('collector.logs.outbox.detailEventId')}</dt>
          <dd className="font-mono break-all text-fg">{entry.eventId}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-fg-subtle">{t('collector.logs.outbox.detailIdempotencyKey')}</dt>
          <dd className="font-mono break-all text-fg">{entry.idempotencyKey}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-fg-subtle">{t('collector.logs.outbox.detailUpdatedAt')}</dt>
          <dd className="font-mono text-fg tabular-nums">
            {formatTimestamp(entry.updatedAt, locale)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-fg-subtle">{t('collector.logs.outbox.column.nextAttempt')}</dt>
          <dd className="font-mono text-fg tabular-nums">
            {formatEpochMs(entry.nextAttemptAt, locale)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export interface MessageGroupDetailsProps {
  group: MessageDeliveryGroup;
  channelName: (job: DeliveryJob) => string;
  selectedTargetIds: ReadonlySet<string>;
  redrivingId: string | null;
  retryingMailId: string | null;
  onRetryMail: (entry: OutboxEntry) => void;
  onPurgeMail: (entry: OutboxEntry) => void;
  onToggleTarget: (id: string, checked: boolean) => void;
  onInspect: (job: DeliveryJob) => void;
  onRedriveTarget: (id: string) => void;
}

export function MessageGroupDetails({
  group,
  channelName,
  selectedTargetIds,
  redrivingId,
  retryingMailId,
  onRetryMail,
  onPurgeMail,
  onToggleTarget,
  onInspect,
  onRedriveTarget,
}: MessageGroupDetailsProps) {
  const { locale, t } = useI18n();
  const mail = group.mail;
  return (
    <div className="flex flex-col gap-2.5">
      <section className="rounded-lg border border-border bg-surface p-2.5">
        <h4 className="mb-2 text-xs font-semibold text-fg-muted">
          {t('gateway.deliveries.mailSection')}
        </h4>
        {mail ? (
          <MailEntryDetails
            entry={mail}
            busy={retryingMailId === mail.id}
            onRetry={() => onRetryMail(mail)}
            onPurge={() => onPurgeMail(mail)}
          />
        ) : (
          <p className="text-xs text-fg-muted">{t('gateway.deliveries.noMailDetail')}</p>
        )}
      </section>
      <section className="rounded-lg border border-border bg-surface p-2.5">
        <h4 className="mb-2 text-xs font-semibold text-fg-muted">
          {t('gateway.deliveries.targetSection', { count: group.deliveries.length })}
        </h4>
        {group.deliveries.length === 0 ? (
          <p className="text-xs text-fg-muted">{t('gateway.deliveries.noTargetsDetail')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {group.deliveries.map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border/70 bg-canvas/40 px-2.5 py-2 text-xs"
              >
                {isRedrivableDelivery(job.status) ? (
                  <Checkbox
                    checked={selectedTargetIds.has(job.id)}
                    aria-label={`${t('gateway.deliveries.selectTarget')} ${job.id}`}
                    onCheckedChange={(checked) => onToggleTarget(job.id, checked)}
                  />
                ) : (
                  <span className="inline-block size-4 shrink-0" aria-hidden="true" />
                )}
                <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium text-fg" title={job.channelAlias}>
                      {channelName(job)}
                    </span>
                    <Badge tone="accent">{job.providerType === 'qq_official' ? 'QQ' : 'TG'}</Badge>
                    <Badge tone="neutral" mono>
                      {job.targetType}
                    </Badge>
                  </div>
                  <span
                    className="truncate font-mono text-[11px] text-fg-muted"
                    title={job.targetId}
                  >
                    {job.targetId}
                  </span>
                  {job.lastError ? (
                    <span className="truncate text-danger" title={job.lastError}>
                      {job.lastError}
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Badge tone={deliveryStatusTone(job.status)} dot>
                    {t(`gateway.deliveries.status.${job.status}`)}
                  </Badge>
                  <span className="font-mono text-fg-muted tabular-nums">
                    {job.attemptCount} / {job.maxAttempts}
                  </span>
                  <span className="font-mono text-fg-muted tabular-nums">
                    {formatShortTimestamp(job.deliveredAt ?? job.updatedAt, locale)}
                  </span>
                </div>
                <div className="flex shrink-0 items-center justify-end gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<Eye className="size-3.5" />}
                    onClick={() => onInspect(job)}
                  >
                    {t('gateway.deliveries.inspect')}
                  </Button>
                  {isRedrivableDelivery(job.status) ? (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={redrivingId === job.id}
                      leadingIcon={<RotateCcw className="size-3.5" />}
                      onClick={() => onRedriveTarget(job.id)}
                    >
                      {t('gateway.deliveries.redriveOne')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export interface MessageDeliveryListProps {
  items: ReadonlyArray<MessageDeliveryGroup>;
  loading: boolean;
  expandedKeys: ReadonlySet<string>;
  selectedMailIds: ReadonlySet<string>;
  selectedTargetIds: ReadonlySet<string>;
  redrivingId: string | null;
  retryingMailId: string | null;
  channelName: (job: DeliveryJob) => string;
  onToggleExpand: (key: string) => void;
  onToggleMail: (id: string, checked: boolean) => void;
  onToggleTarget: (id: string, checked: boolean) => void;
  onRetryMail: (entry: OutboxEntry) => void;
  onPurgeMail: (entry: OutboxEntry) => void;
  onInspect: (job: DeliveryJob) => void;
  onRedriveTarget: (id: string) => void;
}

export function MessageDeliveryList({
  items,
  loading,
  expandedKeys,
  selectedMailIds,
  selectedTargetIds,
  redrivingId,
  retryingMailId,
  channelName,
  onToggleExpand,
  onToggleMail,
  onToggleTarget,
  onRetryMail,
  onPurgeMail,
  onInspect,
  onRedriveTarget,
}: MessageDeliveryListProps) {
  const { locale, t } = useI18n();

  const expandButton = (key: string, title: string, expanded: boolean) => {
    const label = expanded ? t('gateway.deliveries.collapse') : t('gateway.deliveries.expand');
    return (
      <Button
        size="icon"
        variant="ghost"
        aria-label={`${label}: ${title}`}
        aria-expanded={expanded}
        title={label}
        onClick={() => onToggleExpand(key)}
      >
        {expanded ? (
          <ChevronDown className="size-4" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4" aria-hidden="true" />
        )}
      </Button>
    );
  };

  const renderDetails = (group: MessageDeliveryGroup) => (
    <MessageGroupDetails
      group={group}
      channelName={channelName}
      selectedTargetIds={selectedTargetIds}
      redrivingId={redrivingId}
      retryingMailId={retryingMailId}
      onRetryMail={onRetryMail}
      onPurgeMail={onPurgeMail}
      onToggleTarget={onToggleTarget}
      onInspect={onInspect}
      onRedriveTarget={onRedriveTarget}
    />
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border bg-surface">
      {loading ? (
        <div className="flex flex-col gap-2 p-3">
          {[0, 1, 2, 3].map((idx) => (
            <Skeleton key={idx} className="h-9 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={t('gateway.deliveries.emptyTitle')}
          description={t('gateway.deliveries.emptyDesc')}
        />
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[820px] table-fixed border-collapse text-left text-[13px]">
              <caption className="sr-only">{t('gateway.deliveries.title')}</caption>
              <thead className="sticky top-0 z-10 border-b border-border bg-subtle text-[11px] font-medium tracking-wide text-fg-muted uppercase">
                <tr>
                  <th scope="col" className="w-10 px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.select')}
                  </th>
                  <th scope="col" className="w-9 px-1 py-2 font-medium">
                    <span className="sr-only">{t('gateway.deliveries.col.expand')}</span>
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.message')}
                  </th>
                  <th scope="col" className="w-[9.5rem] px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.mailStatus')}
                  </th>
                  <th scope="col" className="w-[15rem] px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.deliveries')}
                  </th>
                  <th scope="col" className="w-[8.75rem] px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.updated')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/80">
                {items.map((group) => {
                  const expanded = expandedKeys.has(group.key);
                  const title = messageGroupTitle(t, group);
                  const subtitle = messageGroupSubtitle(locale, group);
                  const mail = group.mail;
                  return (
                    <Fragment key={group.key}>
                      <tr className="transition-colors hover:bg-subtle/40">
                        <td className="px-3 py-2 align-middle">
                          {mail ? (
                            <Checkbox
                              checked={selectedMailIds.has(mail.id)}
                              aria-label={`${t('gateway.deliveries.selectMail')} ${title}`}
                              onCheckedChange={(checked) => onToggleMail(mail.id, checked)}
                            />
                          ) : (
                            <span className="text-fg-subtle">—</span>
                          )}
                        </td>
                        <td className="px-1 py-1.5 align-middle">
                          {expandButton(group.key, title, expanded)}
                        </td>
                        <td className="min-w-0 px-3 py-2 align-middle">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate font-medium text-fg" title={title}>
                              {title}
                            </span>
                            {subtitle ? (
                              <span className="truncate text-xs text-fg-muted" title={subtitle}>
                                {subtitle}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-3 py-2 align-middle">
                          <MailStatusBadges mail={mail} />
                        </td>
                        <td className="px-3 py-2 align-middle">
                          <DeliverySummaryBadges deliveries={group.deliveries} />
                        </td>
                        <td className="px-3 py-2 align-middle font-mono text-xs whitespace-nowrap text-fg-muted tabular-nums">
                          {formatShortTimestamp(messageGroupUpdatedAt(group), locale)}
                        </td>
                      </tr>
                      {expanded ? (
                        <tr className="bg-subtle/20">
                          <td colSpan={6} className="p-3">
                            {renderDetails(group)}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col gap-2 p-2 md:hidden">
            {items.map((group) => {
              const expanded = expandedKeys.has(group.key);
              const title = messageGroupTitle(t, group);
              const subtitle = messageGroupSubtitle(locale, group);
              const mail = group.mail;
              return (
                <article
                  key={group.key}
                  className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface"
                >
                  <div className="flex items-start gap-2 p-2.5">
                    {mail ? (
                      <Checkbox
                        checked={selectedMailIds.has(mail.id)}
                        aria-label={`${t('gateway.deliveries.selectMail')} ${title}`}
                        onCheckedChange={(checked) => onToggleMail(mail.id, checked)}
                      />
                    ) : null}
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate text-[13px] font-medium text-fg" title={title}>
                        {title}
                      </span>
                      {subtitle ? (
                        <span className="truncate text-[11px] text-fg-muted">{subtitle}</span>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <MailStatusBadges mail={mail} />
                        <DeliverySummaryBadges deliveries={group.deliveries} />
                      </div>
                    </div>
                    <div className="shrink-0">{expandButton(group.key, title, expanded)}</div>
                  </div>
                  {expanded ? (
                    <div className="border-t border-border/60 p-2.5">{renderDetails(group)}</div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
