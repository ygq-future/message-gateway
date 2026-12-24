import {
  formatTimestamp,
  deliveryStatusTone,
  formatTimestamp as formatShortTimestamp,
} from '../../api';
import type {
  AiPipelineStatus,
  AuditListItem,
  DeliveryJob,
  MessageDeliveryGroup,
} from '@mg/shared/contracts';
import { Badge, Button, Checkbox, EmptyState, Skeleton, useI18n, type BadgeTone } from '@mg/ui';
import { ChevronRight, Eye, RotateCcw } from 'lucide-react';
import {
  auditDedupMailboxLabel,
  auditMessageDisplay,
  auditRecipientLabel,
} from '../../shared/presentation';
import { PROVIDER_TYPE_KEYS } from '../routing/model';
import {
  deliveryGroupTitle as groupTitle,
  isAbnormalAiStatus,
  messageResultView,
  retryableDeliveryJobs as retryableJobs,
} from './message-list-model';

export const GRID_COLS = 'md:grid-cols-[8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]';
export const GRID_COLS_EXPANDABLE =
  'md:grid-cols-[2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]';
export const GRID_COLS_BATCH = 'md:grid-cols-[2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]';
export const GRID_COLS_BATCH_EXPANDABLE =
  'md:grid-cols-[2.25rem_2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]';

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

function AiAbnormalHint({ status }: { status: AiPipelineStatus | null | undefined }) {
  const { t } = useI18n();
  if (!isAbnormalAiStatus(status)) return null;
  return (
    <Badge tone={AI_STATUS_TONE[status]} title={t('gateway.deliveries.aiAbnormal')}>
      {t(`hub.audits.aiStatus.${status}`)}
    </Badge>
  );
}

export function AuditMessageCell({ item }: { item: AuditListItem }) {
  const { t } = useI18n();
  const display = auditMessageDisplay(item);
  const subject = display.subject
    ? display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject
    : t('hub.audits.noSubject');
  const sender = display.sender
    ? display.senderIsReference
      ? t('hub.audits.dedup.referenceSenderValue', { sender: display.sender })
      : display.sender
    : '';
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-xs font-medium text-fg" title={subject}>
          {subject}
        </span>
        <AiAbnormalHint status={item.aiStatus} />
      </div>
      {sender ? (
        <span className="truncate text-[11px] text-fg-muted" title={sender}>
          {sender}
        </span>
      ) : null}
      {display.referenceMissing ? (
        <span className="truncate text-[11px] text-fg-muted">
          {t('hub.audits.dedup.referenceUnavailable')}
        </span>
      ) : null}
    </div>
  );
}

export function MessageResultBadge({ group }: { group: MessageDeliveryGroup }) {
  const { t } = useI18n();
  const fastPathMatched = group.audit?.fastPathMatched === true;
  const view = messageResultView(group.result, t, fastPathMatched);
  let partial: string | null = null;
  if (group.result === 'partial') {
    const outcome = group.audit?.deliveryOutcome;
    if (outcome && outcome.totalTargets > 0) {
      partial = `${outcome.deliveredCount}/${outcome.totalTargets}`;
    } else if (group.deliveries.length > 0) {
      const delivered = group.deliveries.filter((job) => job.status === 'delivered').length;
      partial = `${delivered}/${group.deliveries.length}`;
    }
  }
  const fastPathTitle =
    group.result === 'delivered' && fastPathMatched && group.audit?.fastPathLayer
      ? t(
          group.audit.fastPathLayer === 'local'
            ? 'hub.audits.detail.fastPath.layer.local'
            : 'hub.audits.detail.fastPath.layer.systemone',
        )
      : undefined;
  return (
    <Badge tone={view.tone} dot title={fastPathTitle}>
      <span>{view.label}</span>
      {partial ? <span className="font-mono tabular-nums opacity-85">{partial}</span> : null}
    </Badge>
  );
}

export function MessageCell({ group }: { group: MessageDeliveryGroup }) {
  const { t } = useI18n();
  if (group.audit) return <AuditMessageCell item={group.audit} />;
  const subject = groupTitle(group, t);
  const sender = group.mail?.senderAddress?.trim() || '';
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-xs font-medium text-fg" title={subject}>
        {subject}
      </span>
      {sender ? (
        <span className="truncate text-[11px] text-fg-muted" title={sender}>
          {sender}
        </span>
      ) : null}
    </div>
  );
}

function recipientDisplay(group: MessageDeliveryGroup): {
  label: string;
  title: string;
  mono: boolean;
} {
  if (group.audit) {
    const audit = group.audit;
    const recipient = audit.recipientAddress?.trim() || audit.recipientName?.trim() || '';
    if (recipient) {
      return { label: recipient, title: auditRecipientLabel(audit) || recipient, mono: true };
    }
    const mailbox = audit.dedupMailbox
      ? auditDedupMailboxLabel(audit.dedupMailbox)
      : audit.sourceMailboxAddress?.trim() || audit.sourceMailbox?.trim() || '';
    if (mailbox) return { label: mailbox, title: mailbox, mono: true };
    const sourceKey = audit.sourceKey || group.sourceKey || '';
    const sourceName = audit.sourceName?.trim() || group.sourceName?.trim() || '';
    if (sourceName) {
      return {
        label: sourceName,
        title: sourceKey && sourceKey !== sourceName ? `${sourceName} (${sourceKey})` : sourceName,
        mono: false,
      };
    }
    const fallback = sourceKey || '—';
    return { label: fallback, title: fallback, mono: true };
  }
  const sourceName = group.sourceName?.trim() || '';
  const fallback = group.sourceKey || group.mail?.sourceKey || '—';
  if (sourceName) {
    return {
      label: sourceName,
      title:
        fallback !== '—' && fallback !== sourceName ? `${sourceName} (${fallback})` : sourceName,
      mono: false,
    };
  }
  return { label: fallback, title: fallback, mono: true };
}

export function TimeCell({ group }: { group: MessageDeliveryGroup }) {
  const { locale } = useI18n();
  const iso = group.receivedAt;
  return (
    <span
      className="block font-mono text-xs text-fg-muted tabular-nums"
      title={iso ? formatTimestamp(iso, locale) : undefined}
    >
      {formatShortTimestamp(iso, locale)}
    </span>
  );
}

export function RecipientCell({ group }: { group: MessageDeliveryGroup }) {
  const { label, title, mono } = recipientDisplay(group);
  return (
    <span
      className={
        mono
          ? 'block truncate font-mono text-xs text-fg-muted'
          : 'block truncate text-xs text-fg-muted'
      }
      title={title}
    >
      {label}
    </span>
  );
}

export function TreeRail({ continues, branch }: { continues: boolean; branch?: boolean }) {
  return (
    <div className="relative hidden self-stretch md:block" aria-hidden="true">
      <span
        className={
          continues
            ? 'pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border-strong/70'
            : 'pointer-events-none absolute top-0 left-1/2 h-1/2 w-px -translate-x-1/2 bg-border-strong/70'
        }
      />
      {branch ? (
        <span className="pointer-events-none absolute top-1/2 left-1/2 h-px w-2.5 bg-border-strong/70" />
      ) : null}
    </div>
  );
}

export function DuplicateRow({
  child,
  batchMode,
  gridCols,
  continues,
  onOpenDetail,
}: {
  child: MessageDeliveryGroup;
  batchMode: boolean;
  gridCols: string;
  continues: boolean;
  onOpenDetail: (group: MessageDeliveryGroup) => void;
}) {
  const { t } = useI18n();
  const title = groupTitle(child, t);
  return (
    <div
      role="row"
      className={`relative flex min-w-0 items-center gap-2 overflow-hidden rounded-md border border-border/70 bg-canvas/50 px-2.5 py-2 text-xs md:grid md:items-center md:gap-0 md:rounded-none md:border-x-0 md:border-t md:border-b-0 md:border-border/45 md:bg-transparent md:p-0 md:transition-colors md:duration-150 md:hover:bg-subtle/45 ${gridCols}`}
    >
      {batchMode ? <div className="hidden md:block" aria-hidden="true" /> : null}
      <TreeRail continues={continues} branch />

      <div className="flex min-w-0 flex-1 flex-col gap-1.5 md:contents">
        <div role="cell" className="order-2 flex min-w-0 items-baseline gap-2 md:contents">
          <div className="shrink-0 whitespace-nowrap md:order-1 md:py-1.5 md:pr-3 md:pl-1">
            <TimeCell group={child} />
          </div>
          <div className="min-w-0 flex-1 md:order-3 md:px-3 md:py-1.5">
            <RecipientCell group={child} />
          </div>
        </div>
        <div
          role="cell"
          className="order-1 flex min-w-0 items-start justify-between gap-2 md:contents"
        >
          <div className="min-w-0 flex-1 md:order-2 md:px-3 md:py-1.5">
            <MessageCell group={child} />
          </div>
          <div className="shrink-0 whitespace-nowrap md:order-4 md:px-3 md:py-1.5">
            <MessageResultBadge group={child} />
          </div>
        </div>
      </div>

      <ChevronRight className="size-3.5 shrink-0 text-fg-subtle md:hidden" aria-hidden="true" />
      <Button
        variant="ghost"
        aria-label={`${t('gateway.deliveries.viewDetail')}: ${title}`}
        className="absolute inset-0 rounded-md p-0 hover:bg-subtle/30 active:bg-subtle/50 md:hidden"
        onClick={() => onOpenDetail(child)}
      />

      <div
        role="cell"
        className="hidden md:order-5 md:flex md:items-center md:justify-end md:gap-1 md:px-3 md:py-1.5"
      >
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Eye className="size-3.5" />}
          onClick={() => onOpenDetail(child)}
        >
          {t('gateway.deliveries.viewDetail')}
        </Button>
      </div>
    </div>
  );
}

interface FailedTargetsProps {
  jobs: DeliveryJob[];
  channelName: (job: DeliveryJob) => string;
  selectedTargetIds: ReadonlySet<string>;
  busyTargetId?: string | null;
  busyTargetIds?: ReadonlySet<string>;
  onToggleTarget: (id: string, checked: boolean) => void;
  onRedriveTarget: (id: string) => void;
}

export function FailedTargets({
  jobs,
  channelName,
  selectedTargetIds,
  busyTargetId,
  busyTargetIds,
  onToggleTarget,
  onRedriveTarget,
}: FailedTargetsProps) {
  const { t } = useI18n();
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-[11px] font-medium text-fg-muted">
        {t('gateway.deliveries.failedTargets', { count: jobs.length })}
      </h4>
      {jobs.map((job) => (
        <div
          key={job.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border/70 bg-canvas/40 px-2.5 py-1.5 text-xs"
        >
          <Checkbox
            checked={selectedTargetIds.has(job.id)}
            aria-label={`${t('gateway.deliveries.selectTarget')} ${job.id}`}
            onCheckedChange={(checked) => onToggleTarget(job.id, checked)}
          />
          <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium text-fg" title={job.channelAlias}>
                {channelName(job)}
              </span>
              <Badge tone="accent">{t(PROVIDER_TYPE_KEYS[job.providerType])}</Badge>
              <Badge tone="neutral" mono>
                {job.targetType}
              </Badge>
            </div>
            <span className="truncate font-mono text-[11px] text-fg-muted" title={job.targetId}>
              {job.targetId}
            </span>
            {job.lastError ? (
              <span className="truncate text-danger" title={job.lastError}>
                {job.lastError}
              </span>
            ) : null}
          </div>
          <Badge tone={deliveryStatusTone(job.status)} dot>
            {t(`gateway.deliveries.status.${job.status}`)}
          </Badge>
          <span className="font-mono text-fg-muted tabular-nums">
            {job.attemptCount} / {job.maxAttempts}
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={Boolean(busyTargetIds?.has(job.id) || busyTargetId === job.id)}
            leadingIcon={<RotateCcw className="size-3.5" />}
            onClick={() => onRedriveTarget(job.id)}
          >
            {t('gateway.deliveries.redriveOne')}
          </Button>
        </div>
      ))}
    </section>
  );
}

export interface MessageDeliveryListProps {
  items: ReadonlyArray<MessageDeliveryGroup>;
  loading: boolean;
  expandedKeys: ReadonlySet<string>;
  batchMode: boolean;
  selectedMailIds: ReadonlySet<string>;
  selectedTargetIds: ReadonlySet<string>;
  busyGroupKey?: string | null;
  busyGroupKeys?: ReadonlySet<string>;
  busyTargetId?: string | null;
  busyTargetIds?: ReadonlySet<string>;
  channelName: (job: DeliveryJob) => string;
  onToggleExpand: (key: string) => void;
  onToggleMail: (id: string, checked: boolean) => void;
  onToggleTarget: (id: string, checked: boolean) => void;
  onOpenDetail: (group: MessageDeliveryGroup) => void;
  onRetryGroup: (group: MessageDeliveryGroup) => void;
  onRedriveTarget: (id: string) => void;
}

export function MessageDeliveryList({
  items,
  loading,
  expandedKeys,
  batchMode,
  selectedMailIds,
  selectedTargetIds,
  busyGroupKey,
  busyGroupKeys,
  busyTargetId,
  busyTargetIds,
  channelName,
  onToggleExpand,
  onToggleMail,
  onToggleTarget,
  onOpenDetail,
  onRetryGroup,
  onRedriveTarget,
}: MessageDeliveryListProps) {
  const { t } = useI18n();
  const hasExpandable = items.some(
    (group) =>
      (group.duplicates?.length ?? 0) > 0 || (batchMode && retryableJobs(group).length > 0),
  );
  const gridCols = batchMode
    ? hasExpandable
      ? GRID_COLS_BATCH_EXPANDABLE
      : GRID_COLS_BATCH
    : hasExpandable
      ? GRID_COLS_EXPANDABLE
      : GRID_COLS;
  const timeHeaderPadding = hasExpandable ? 'py-2 pr-3 pl-1' : 'px-3 py-2';
  const timeCellPadding = hasExpandable ? 'md:py-1.5 md:pr-3 md:pl-1' : 'md:px-3 md:py-1.5';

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
        <ChevronRight
          className={`size-4 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${expanded ? 'rotate-90' : ''}`}
          aria-hidden="true"
        />
      </Button>
    );
  };

  const renderRetry = (group: MessageDeliveryGroup) =>
    group.bucket === 'error' &&
    (group.deliveries.some((job) => job.status === 'dead_letter') ||
      (!group.deliveries.length && group.mail?.retryable)) ? (
      <Button
        size="sm"
        variant="outline"
        loading={Boolean(busyGroupKeys?.has(group.key) || busyGroupKey === group.key)}
        leadingIcon={<RotateCcw className="size-3.5" />}
        onClick={() => onRetryGroup(group)}
      >
        {t('gateway.deliveries.retry')}
      </Button>
    ) : null;

  const selectMailCell = (group: MessageDeliveryGroup, title: string) => {
    const mail = group.mail;
    if (!mail) return <span className="text-fg-subtle">—</span>;
    return (
      <Checkbox
        checked={selectedMailIds.has(mail.id)}
        aria-label={`${t('gateway.deliveries.selectMail')} ${title}`}
        onCheckedChange={(checked) => onToggleMail(mail.id, checked)}
      />
    );
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
        {[0, 1, 2, 3].map((idx) => (
          <Skeleton key={idx} className="h-8 w-full" />
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title={t('gateway.deliveries.emptyTitle')}
        description={t('gateway.deliveries.emptyDesc')}
      />
    );
  }

  return (
    <div
      role="table"
      aria-label={t('gateway.deliveries.title')}
      className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto md:overflow-x-auto md:rounded-lg md:border md:border-border md:bg-surface"
    >
      <div
        role="rowgroup"
        className="hidden md:sticky md:top-0 md:z-10 md:block md:min-w-220 md:border-b md:border-border md:bg-subtle"
      >
        <div
          role="row"
          className={`grid items-center text-left text-[11px] font-medium tracking-wide text-fg-muted uppercase ${gridCols}`}
        >
          {batchMode ? (
            <div role="columnheader" className="px-2 py-2">
              <span className="sr-only">{t('gateway.deliveries.selectMail')}</span>
            </div>
          ) : null}
          {hasExpandable ? (
            <div role="columnheader" className="px-0.5 py-2">
              <span className="sr-only">{t('gateway.deliveries.col.expand')}</span>
            </div>
          ) : null}
          <div role="columnheader" className={timeHeaderPadding}>
            {t('gateway.deliveries.col.time')}
          </div>
          <div role="columnheader" className="px-3 py-2">
            {t('gateway.deliveries.col.message')}
          </div>
          <div role="columnheader" className="px-3 py-2">
            {t('gateway.deliveries.col.recipient')}
          </div>
          <div role="columnheader" className="px-3 py-2">
            {t('gateway.deliveries.col.result')}
          </div>
          <div role="columnheader" className="px-3 py-2 text-right">
            {t('gateway.deliveries.col.actions')}
          </div>
        </div>
      </div>

      <div
        role="rowgroup"
        className="flex min-w-0 flex-col gap-2 pb-1 md:min-w-220 md:gap-0 md:pb-0"
      >
        {items.map((group) => {
          const title = groupTitle(group, t);
          const duplicates = group.duplicates ?? [];
          const failed = batchMode ? retryableJobs(group) : [];
          const expandable = duplicates.length > 0 || failed.length > 0;
          const expanded = expandable && expandedKeys.has(group.key);
          const retryAction = renderRetry(group);
          return (
            <article
              key={group.key}
              className="flex min-w-0 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface md:rounded-none md:border-x-0 md:border-t-0 md:border-b md:border-border/80 md:bg-transparent md:last:border-b-0"
            >
              <div
                role="row"
                className={`flex min-w-0 items-center gap-1.5 px-3 transition-colors duration-150 md:grid md:gap-0 md:px-0 ${
                  expanded ? 'md:bg-subtle/30 md:hover:bg-subtle/45' : 'md:hover:bg-subtle/40'
                } ${gridCols}`}
              >
                {batchMode ? (
                  <div role="cell" className="shrink-0 md:flex md:items-center md:px-2 md:py-1.5">
                    {selectMailCell(group, title)}
                  </div>
                ) : null}

                {hasExpandable ? (
                  <div
                    role="cell"
                    className="order-3 hidden shrink-0 md:order-0 md:flex md:items-center md:justify-center md:px-0.5 md:py-1"
                  >
                    {expandable ? (
                      expandButton(group.key, title, expanded)
                    ) : (
                      <span className="inline-block size-8" aria-hidden="true" />
                    )}
                  </div>
                ) : null}

                <div className="relative flex min-w-0 flex-1 flex-col gap-1.5 py-2.5 md:contents">
                  <div
                    role="cell"
                    className="order-2 flex min-w-0 items-baseline gap-2 md:contents"
                  >
                    <div className={`shrink-0 whitespace-nowrap md:order-0 ${timeCellPadding}`}>
                      <TimeCell group={group} />
                    </div>
                    <div className="min-w-0 flex-1 md:order-2 md:px-3 md:py-1.5">
                      <RecipientCell group={group} />
                    </div>
                  </div>
                  <div
                    role="cell"
                    className="order-1 flex min-w-0 items-start justify-between gap-2 md:contents"
                  >
                    <div className="min-w-0 flex-1 md:order-1 md:px-3 md:py-1.5">
                      <MessageCell group={group} />
                    </div>
                    <div className="shrink-0 whitespace-nowrap md:order-3 md:px-3 md:py-1.5">
                      <MessageResultBadge group={group} />
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    aria-label={`${t('gateway.deliveries.viewDetail')}: ${title}`}
                    className="absolute inset-0 rounded-md p-0 hover:bg-transparent active:bg-subtle/40 md:hidden"
                    onClick={() => onOpenDetail(group)}
                  />
                </div>

                {expandable || retryAction ? (
                  <div className="flex shrink-0 flex-col items-center gap-1 md:hidden">
                    {expandable ? expandButton(group.key, title, expanded) : null}
                    {retryAction}
                  </div>
                ) : null}

                <div
                  role="cell"
                  className="hidden md:order-4 md:flex md:items-center md:justify-end md:gap-1 md:px-3 md:py-1.5"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<Eye className="size-3.5" />}
                    onClick={() => onOpenDetail(group)}
                  >
                    {t('gateway.deliveries.viewDetail')}
                  </Button>
                  {retryAction}
                </div>
              </div>

              {expandable ? (
                <div className="mg-disclosure" inert={!expanded} aria-hidden={!expanded}>
                  <div>
                    <div className="flex min-w-0 flex-col gap-2.5 border-t border-border/60 bg-subtle/20 p-2.5 md:gap-0 md:border-border/45 md:p-0">
                      {duplicates.length > 0 ? (
                        <section className="flex min-w-0 flex-col gap-1.5 md:gap-0">
                          <div className={`md:grid md:items-center ${gridCols}`}>
                            {batchMode ? (
                              <div className="hidden md:block" aria-hidden="true" />
                            ) : null}
                            <TreeRail continues />
                            <h4 className="text-[11px] font-medium text-fg-muted md:col-span-5 md:pt-2 md:pr-3 md:pb-1 md:pl-1">
                              {t('gateway.deliveries.duplicates', { count: duplicates.length })}
                            </h4>
                          </div>
                          <div className="flex min-w-0 flex-col gap-1.5 md:gap-0">
                            {duplicates.map((child, idx) => (
                              <DuplicateRow
                                key={child.key}
                                child={child}
                                batchMode={batchMode}
                                gridCols={gridCols}
                                continues={idx < duplicates.length - 1 || failed.length > 0}
                                onOpenDetail={onOpenDetail}
                              />
                            ))}
                          </div>
                        </section>
                      ) : null}
                      {failed.length > 0 ? (
                        <div className={`min-w-0 md:grid md:items-stretch ${gridCols}`}>
                          {batchMode ? (
                            <div className="hidden md:block" aria-hidden="true" />
                          ) : null}
                          <TreeRail continues={false} branch />
                          <div className="min-w-0 md:col-span-5 md:border-t md:border-border/45 md:py-2.5 md:pr-3 md:pl-1">
                            <FailedTargets
                              jobs={failed}
                              channelName={channelName}
                              selectedTargetIds={selectedTargetIds}
                              busyTargetId={busyTargetId}
                              busyTargetIds={busyTargetIds}
                              onToggleTarget={onToggleTarget}
                              onRedriveTarget={onRedriveTarget}
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}
