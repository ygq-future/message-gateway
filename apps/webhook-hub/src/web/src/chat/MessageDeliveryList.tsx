import { Fragment } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Skeleton,
  useI18n,
  type BadgeTone,
  type TranslateFn,
} from '@mg/ui';
import { ChevronRight, Eye, RotateCcw } from 'lucide-react';
import {
  deliveryStatusTone,
  formatShortTimestamp,
  isRedrivableDelivery,
  type DeliveryJob,
  type MessageDeliveryGroup,
} from './api';
import type { AiPipelineStatus, AuditListItem } from '../api';
import { formatTimestamp } from '../mail/api';
import { PROVIDER_TYPE_KEYS } from '../components/routing/model';
import { auditDedupMailboxLabel, auditMessageDisplay } from '../presentation';
import { isAbnormalAiStatus, messageResultView } from './message-list-model';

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
  const view = messageResultView(group.result, t);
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
  return (
    <Badge tone={view.tone} dot>
      <span>{view.label}</span>
      {partial ? <span className="font-mono tabular-nums opacity-85">{partial}</span> : null}
    </Badge>
  );
}

function groupTitle(group: MessageDeliveryGroup, t: TranslateFn): string {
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

function MessageCell({ group }: { group: MessageDeliveryGroup }) {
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

function sourceLabel(group: MessageDeliveryGroup): string {
  if (group.audit) {
    const audit = group.audit;
    const mailbox = audit.dedupMailbox
      ? auditDedupMailboxLabel(audit.dedupMailbox)
      : audit.sourceMailboxAddress?.trim() || audit.sourceMailbox?.trim() || '';
    if (mailbox) return mailbox;
    return audit.sourceKey || group.sourceKey || '—';
  }
  return group.sourceKey || group.mail?.sourceKey || '—';
}

function TimeCell({ group }: { group: MessageDeliveryGroup }) {
  const { locale } = useI18n();
  const iso = group.receivedAt;
  return (
    <span
      className="font-mono text-xs text-fg-muted tabular-nums"
      title={iso ? formatTimestamp(iso, locale) : undefined}
    >
      {formatShortTimestamp(iso, locale)}
    </span>
  );
}

function SourceCell({ group }: { group: MessageDeliveryGroup }) {
  const label = sourceLabel(group);
  return (
    <span className="block truncate font-mono text-xs text-fg-muted" title={label}>
      {label}
    </span>
  );
}

function retryableJobs(group: MessageDeliveryGroup): DeliveryJob[] {
  return group.deliveries.filter((job) => isRedrivableDelivery(job.status));
}

function TreeBranchCell({ continues }: { continues: boolean }) {
  return (
    <td className="relative px-1 py-1.5 align-middle" aria-hidden="true">
      <span
        className={
          continues
            ? 'pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border-strong/70'
            : 'pointer-events-none absolute top-0 left-1/2 h-1/2 w-px -translate-x-1/2 bg-border-strong/70'
        }
      />
      <span className="pointer-events-none absolute top-1/2 left-1/2 h-px w-2.5 bg-border-strong/70" />
    </td>
  );
}

function DuplicateTableRow({
  child,
  batchMode,
  continues,
  onOpenDetail,
}: {
  child: MessageDeliveryGroup;
  batchMode: boolean;
  continues: boolean;
  onOpenDetail: (group: MessageDeliveryGroup) => void;
}) {
  const { t } = useI18n();
  return (
    <tr
      className={
        continues
          ? 'mg-row-enter border-border/45 bg-subtle/20 transition-colors duration-150 hover:bg-subtle/45'
          : 'mg-row-enter bg-subtle/20 transition-colors duration-150 hover:bg-subtle/45'
      }
    >
      {batchMode ? <td className="px-2 py-1.5 align-middle" aria-hidden="true" /> : null}
      <TreeBranchCell continues={continues} />
      <td className="px-3 py-1.5 align-middle whitespace-nowrap">
        <TimeCell group={child} />
      </td>
      <td className="min-w-0 px-3 py-1.5 align-middle">
        <MessageCell group={child} />
      </td>
      <td className="min-w-0 px-3 py-1.5 align-middle">
        <SourceCell group={child} />
      </td>
      <td className="px-3 py-1.5 align-middle whitespace-nowrap">
        <MessageResultBadge group={child} />
      </td>
      <td className="px-3 py-1.5 align-middle">
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Eye className="size-3.5" />}
            onClick={() => onOpenDetail(child)}
          >
            {t('gateway.deliveries.viewDetail')}
          </Button>
        </div>
      </td>
    </tr>
  );
}

function MobileDuplicateCard({
  child,
  onOpenDetail,
}: {
  child: MessageDeliveryGroup;
  onOpenDetail: (group: MessageDeliveryGroup) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-canvas/50 p-2 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <MessageCell group={child} />
        </div>
        <MessageResultBadge group={child} />
      </div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="shrink-0">
            <TimeCell group={child} />
          </div>
          <div className="min-w-0 flex-1">
            <SourceCell group={child} />
          </div>
        </div>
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
  busyTargetId: string | null;
  onToggleTarget: (id: string, checked: boolean) => void;
  onRedriveTarget: (id: string) => void;
}

function FailedTargets({
  jobs,
  channelName,
  selectedTargetIds,
  busyTargetId,
  onToggleTarget,
  onRedriveTarget,
}: FailedTargetsProps) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="text-xs font-semibold text-fg-muted">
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
            loading={busyTargetId === job.id}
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

interface GroupDetailsProps {
  group: MessageDeliveryGroup;
  batchMode: boolean;
  channelName: (job: DeliveryJob) => string;
  selectedTargetIds: ReadonlySet<string>;
  busyTargetId: string | null;
  onToggleTarget: (id: string, checked: boolean) => void;
  onRedriveTarget: (id: string) => void;
  onOpenDetail: (group: MessageDeliveryGroup) => void;
}

function MobileGroupDetails({
  group,
  batchMode,
  channelName,
  selectedTargetIds,
  busyTargetId,
  onToggleTarget,
  onRedriveTarget,
  onOpenDetail,
}: GroupDetailsProps) {
  const { t } = useI18n();
  const duplicates = group.duplicates ?? [];
  const failed = batchMode ? retryableJobs(group) : [];
  return (
    <div className="flex flex-col gap-2.5">
      {duplicates.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <h4 className="text-[11px] font-medium text-fg-muted">
            {t('gateway.deliveries.duplicates', { count: duplicates.length })}
          </h4>
          <div className="flex flex-col gap-1.5">
            {duplicates.map((child) => (
              <MobileDuplicateCard key={child.key} child={child} onOpenDetail={onOpenDetail} />
            ))}
          </div>
        </section>
      ) : null}
      {failed.length > 0 ? (
        <FailedTargets
          jobs={failed}
          channelName={channelName}
          selectedTargetIds={selectedTargetIds}
          busyTargetId={busyTargetId}
          onToggleTarget={onToggleTarget}
          onRedriveTarget={onRedriveTarget}
        />
      ) : null}
    </div>
  );
}

export interface MessageDeliveryListProps {
  items: ReadonlyArray<MessageDeliveryGroup>;
  loading: boolean;
  expandedKeys: ReadonlySet<string>;
  batchMode: boolean;
  selectedMailIds: ReadonlySet<string>;
  selectedTargetIds: ReadonlySet<string>;
  busyGroupKey: string | null;
  busyTargetId: string | null;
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
  busyTargetId,
  channelName,
  onToggleExpand,
  onToggleMail,
  onToggleTarget,
  onOpenDetail,
  onRetryGroup,
  onRedriveTarget,
}: MessageDeliveryListProps) {
  const { t } = useI18n();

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
          className={`size-4 motion-safe:transition-transform motion-safe:duration-180 motion-safe:ease-[cubic-bezier(0.2,0,0,1)] ${expanded ? 'rotate-90' : ''}`}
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
        loading={busyGroupKey === group.key}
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

  return (
    <>
      {loading ? (
        <div className="flex flex-col gap-2 p-3">
          {[0, 1, 2, 3].map((idx) => (
            <Skeleton key={idx} className="h-8 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={t('gateway.deliveries.emptyTitle')}
          description={t('gateway.deliveries.emptyDesc')}
        />
      ) : (
        <>
          <div className="hidden md:block">
            <table className="w-full min-w-[880px] table-fixed border-collapse text-left text-[13px]">
              <caption className="sr-only">{t('gateway.deliveries.title')}</caption>
              <thead className="sticky top-0 z-10 border-b border-border bg-subtle text-[11px] font-medium tracking-wide text-fg-muted uppercase">
                <tr>
                  {batchMode ? (
                    <th scope="col" className="w-9 px-2 py-2 font-medium">
                      <span className="sr-only">{t('gateway.deliveries.selectMail')}</span>
                    </th>
                  ) : null}
                  <th scope="col" className="w-9 px-1 py-2 font-medium">
                    <span className="sr-only">{t('gateway.deliveries.col.expand')}</span>
                  </th>
                  <th scope="col" className="w-[8.5rem] px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.time')}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.message')}
                  </th>
                  <th scope="col" className="w-[12rem] px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.source')}
                  </th>
                  <th scope="col" className="w-[7.25rem] px-3 py-2 font-medium">
                    {t('gateway.deliveries.col.result')}
                  </th>
                  <th scope="col" className="w-[10rem] px-3 py-2 text-right font-medium">
                    {t('gateway.deliveries.col.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/80">
                {items.map((group) => {
                  const title = groupTitle(group, t);
                  const duplicates = group.duplicates ?? [];
                  const failed = batchMode ? retryableJobs(group) : [];
                  const expandable = duplicates.length > 0 || failed.length > 0;
                  const expanded = expandable && expandedKeys.has(group.key);
                  return (
                    <Fragment key={group.key}>
                      <tr
                        className={
                          expanded
                            ? 'bg-subtle/30 transition-colors duration-150 hover:bg-subtle/45'
                            : 'transition-colors duration-150 hover:bg-subtle/40'
                        }
                      >
                        {batchMode ? (
                          <td className="px-2 py-1.5 align-middle">
                            {selectMailCell(group, title)}
                          </td>
                        ) : null}
                        <td className="relative px-1 py-1 align-middle">
                          {expandable ? (
                            expandButton(group.key, title, expanded)
                          ) : (
                            <span className="inline-block size-8" aria-hidden="true" />
                          )}
                        </td>
                        <td className="px-3 py-1.5 align-middle whitespace-nowrap">
                          <TimeCell group={group} />
                        </td>
                        <td className="min-w-0 px-3 py-1.5 align-middle">
                          <MessageCell group={group} />
                        </td>
                        <td className="min-w-0 px-3 py-1.5 align-middle">
                          <SourceCell group={group} />
                        </td>
                        <td className="px-3 py-1.5 align-middle whitespace-nowrap">
                          <MessageResultBadge group={group} />
                        </td>
                        <td className="px-3 py-1.5 align-middle">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              leadingIcon={<Eye className="size-3.5" />}
                              onClick={() => onOpenDetail(group)}
                            >
                              {t('gateway.deliveries.viewDetail')}
                            </Button>
                            {renderRetry(group)}
                          </div>
                        </td>
                      </tr>
                      {expanded && duplicates.length > 0 ? (
                        <>
                          <tr className="mg-row-enter border-b-0 bg-subtle/20">
                            {batchMode ? <td className="px-2 py-1" aria-hidden="true" /> : null}
                            <td className="relative px-1 py-1" aria-hidden="true">
                              <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border-strong/70" />
                            </td>
                            <td colSpan={5} className="px-3 pt-2 pb-1">
                              <span className="text-[11px] font-medium text-fg-muted">
                                {t('gateway.deliveries.duplicates', { count: duplicates.length })}
                              </span>
                            </td>
                          </tr>
                          {duplicates.map((child, idx) => (
                            <DuplicateTableRow
                              key={child.key}
                              child={child}
                              batchMode={batchMode}
                              continues={idx < duplicates.length - 1 || failed.length > 0}
                              onOpenDetail={onOpenDetail}
                            />
                          ))}
                        </>
                      ) : null}
                      {expanded && failed.length > 0 ? (
                        <tr className="mg-row-enter bg-subtle/20">
                          {batchMode ? <td className="px-2 py-2" aria-hidden="true" /> : null}
                          <TreeBranchCell continues={false} />
                          <td colSpan={5} className="px-3 py-2.5">
                            <FailedTargets
                              jobs={failed}
                              channelName={channelName}
                              selectedTargetIds={selectedTargetIds}
                              busyTargetId={busyTargetId}
                              onToggleTarget={onToggleTarget}
                              onRedriveTarget={onRedriveTarget}
                            />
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
              const title = groupTitle(group, t);
              const expandable =
                (group.duplicates?.length ?? 0) > 0 ||
                (batchMode && retryableJobs(group).length > 0);
              const expanded = expandable && expandedKeys.has(group.key);
              return (
                <article
                  key={group.key}
                  className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface"
                >
                  <div className="flex items-center gap-1 px-2.5">
                    {batchMode ? selectMailCell(group, title) : null}
                    <div className="relative flex min-w-0 flex-1 flex-col gap-1 py-2">
                      <div className="flex min-w-0 items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <MessageCell group={group} />
                        </div>
                        <MessageResultBadge group={group} />
                      </div>
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="shrink-0">
                          <TimeCell group={group} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <SourceCell group={group} />
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        aria-label={`${t('gateway.deliveries.viewDetail')}: ${title}`}
                        className="absolute inset-0 rounded-md p-0 hover:bg-transparent active:bg-subtle/40"
                        onClick={() => onOpenDetail(group)}
                      />
                    </div>
                    <div className="flex shrink-0 flex-col items-center gap-1 empty:hidden">
                      {expandable ? expandButton(group.key, title, expanded) : null}
                      {renderRetry(group)}
                    </div>
                  </div>
                  {expandable ? (
                    <div className="mg-disclosure" inert={!expanded} aria-hidden={!expanded}>
                      <div>
                        <div className="border-t border-border/60 bg-subtle/20 p-2.5">
                          <MobileGroupDetails
                            group={group}
                            batchMode={batchMode}
                            channelName={channelName}
                            selectedTargetIds={selectedTargetIds}
                            busyTargetId={busyTargetId}
                            onToggleTarget={onToggleTarget}
                            onRedriveTarget={onRedriveTarget}
                            onOpenDetail={onOpenDetail}
                          />
                        </div>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
