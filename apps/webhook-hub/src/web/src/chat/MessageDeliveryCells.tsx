import { Badge, Button, Checkbox, useI18n, type BadgeTone } from '@mg/ui';
import { ChevronRight, Eye, RotateCcw } from 'lucide-react';
import {
  deliveryStatusTone,
  formatShortTimestamp,
  type DeliveryJob,
  type MessageDeliveryGroup,
} from './api';
import { formatTimestamp, type AiPipelineStatus, type AuditListItem } from '../api';
import { PROVIDER_TYPE_KEYS } from '../components/routing/model';
import { auditDedupMailboxLabel, auditMessageDisplay } from '../lib/presentation';
import {
  deliveryGroupTitle as groupTitle,
  isAbnormalAiStatus,
  messageResultView,
} from './message-list-model';

export const GRID_COLS = 'md:grid-cols-[2.25rem_8.5rem_minmax(0,1fr)_12rem_7.25rem_10rem]';
export const GRID_COLS_BATCH =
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

export function TimeCell({ group }: { group: MessageDeliveryGroup }) {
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

export function SourceCell({ group }: { group: MessageDeliveryGroup }) {
  const label = sourceLabel(group);
  return (
    <span className="block truncate font-mono text-xs text-fg-muted" title={label}>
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
        <div role="cell" className="order-2 flex min-w-0 items-center gap-2 md:contents">
          <div className="shrink-0 whitespace-nowrap md:order-1 md:px-3 md:py-1.5">
            <TimeCell group={child} />
          </div>
          <div className="min-w-0 flex-1 md:order-3 md:px-3 md:py-1.5">
            <SourceCell group={child} />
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
  busyTargetId: string | null;
  onToggleTarget: (id: string, checked: boolean) => void;
  onRedriveTarget: (id: string) => void;
}

export function FailedTargets({
  jobs,
  channelName,
  selectedTargetIds,
  busyTargetId,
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
