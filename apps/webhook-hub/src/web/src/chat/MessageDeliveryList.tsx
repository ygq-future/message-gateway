import { Button, Checkbox, EmptyState, Skeleton, useI18n } from '@mg/ui';
import { ChevronRight, Eye, RotateCcw } from 'lucide-react';
import type { DeliveryJob, MessageDeliveryGroup } from './api';
import {
  deliveryGroupTitle as groupTitle,
  retryableDeliveryJobs as retryableJobs,
} from './message-list-model';
import {
  AuditMessageCell,
  DuplicateRow,
  FailedTargets,
  GRID_COLS,
  GRID_COLS_BATCH,
  MessageCell,
  MessageResultBadge,
  SourceCell,
  TimeCell,
  TreeRail,
} from './MessageDeliveryCells';

export { AuditMessageCell, MessageResultBadge };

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
  const gridCols = batchMode ? GRID_COLS_BATCH : GRID_COLS;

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
          <div role="columnheader" className="px-1 py-2">
            <span className="sr-only">{t('gateway.deliveries.col.expand')}</span>
          </div>
          <div role="columnheader" className="px-3 py-2">
            {t('gateway.deliveries.col.time')}
          </div>
          <div role="columnheader" className="px-3 py-2">
            {t('gateway.deliveries.col.message')}
          </div>
          <div role="columnheader" className="px-3 py-2">
            {t('gateway.deliveries.col.source')}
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

                <div
                  role="cell"
                  className="order-3 hidden shrink-0 md:order-0 md:flex md:items-center md:justify-center md:px-1 md:py-1"
                >
                  {expandable ? (
                    expandButton(group.key, title, expanded)
                  ) : (
                    <span className="inline-block size-8" aria-hidden="true" />
                  )}
                </div>

                <div className="relative flex min-w-0 flex-1 flex-col gap-1.5 py-2.5 md:contents">
                  <div role="cell" className="order-2 flex min-w-0 items-center gap-2 md:contents">
                    <div className="shrink-0 whitespace-nowrap md:order-0 md:px-3 md:py-1.5">
                      <TimeCell group={group} />
                    </div>
                    <div className="min-w-0 flex-1 md:order-2 md:px-3 md:py-1.5">
                      <SourceCell group={group} />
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
                            <h4 className="text-[11px] font-medium text-fg-muted md:col-span-5 md:px-3 md:pt-2 md:pb-1">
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
                          <div className="min-w-0 md:col-span-5 md:border-t md:border-border/45 md:px-3 md:py-2.5">
                            <FailedTargets
                              jobs={failed}
                              channelName={channelName}
                              selectedTargetIds={selectedTargetIds}
                              busyTargetId={busyTargetId}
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
