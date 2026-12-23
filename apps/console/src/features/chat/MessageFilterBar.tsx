import {
  DELIVERY_STATUS_ORDER,
  type ChannelAlias,
  type DeliveryJobStatus,
  type MessageDeliverySummary,
} from '@mg/shared/contracts';
import { formatDeliveryChannelOption } from '../../api';
import { useId, useState } from 'react';
import {
  AnimatedNotice,
  SlidingHighlight,
  Button,
  Input,
  Select,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { ChevronDown, RefreshCw, Search } from 'lucide-react';
import { AUDIT_STATUSES } from '@mg/shared/contracts';
import {
  AI_STATUSES,
  ALL_FILTER,
  OUTCOMES,
  OUTBOX_STATUSES,
  QUICK_BUCKETS,
  TIME_RANGE_MS,
  type MessageFilters,
  type TimeRange,
} from './message-list-model';

type TimeLabelKey =
  | 'gateway.deliveries.timeAll'
  | 'gateway.deliveries.time1h'
  | 'gateway.deliveries.time24h'
  | 'gateway.deliveries.time7d'
  | 'gateway.deliveries.time30d';

const TIME_LABEL_KEYS: Record<TimeRange, TimeLabelKey> = {
  all: 'gateway.deliveries.timeAll',
  '1h': 'gateway.deliveries.time1h',
  '24h': 'gateway.deliveries.time24h',
  '7d': 'gateway.deliveries.time7d',
  '30d': 'gateway.deliveries.time30d',
};

export interface MessageFilterBarProps {
  filters: MessageFilters;
  summary: MessageDeliverySummary;
  channels: ReadonlyArray<ChannelAlias>;
  loading: boolean;
  batchMode: boolean;
  onFiltersChange: (patch: Partial<MessageFilters>) => void;
  onReset: () => void;
  onToggleBatchMode: () => void;
  onRefresh: () => void;
}

export function MessageFilterBar({
  filters,
  summary,
  channels,
  loading,
  batchMode,
  onFiltersChange,
  onReset,
  onToggleBatchMode,
  onRefresh,
}: MessageFilterBarProps) {
  const { t } = useI18n();
  const [showMore, setShowMore] = useState(false);
  const highlightId = useId();
  const activeFilters = [
    filters.sourceKey,
    filters.timeRange !== 'all',
    filters.auditStatus,
    filters.aiStatus,
    filters.channelAlias !== ALL_FILTER,
    filters.status,
    filters.mailStatus,
    filters.outcome,
  ].filter(Boolean).length;

  const channelOptions: SelectOption[] = [
    { value: ALL_FILTER, label: t('gateway.deliveries.filterAllAliases') },
    ...channels.map((ch) => ({ value: ch.alias, label: formatDeliveryChannelOption(ch) })),
  ];
  const statusOptions: SelectOption[] = [
    { value: ALL_FILTER, label: t('gateway.deliveries.filterAllStatuses') },
    ...DELIVERY_STATUS_ORDER.map((status) => ({
      value: status,
      label: t(`gateway.deliveries.status.${status}`),
    })),
  ];
  const mailStatusOptions: SelectOption[] = [
    { value: ALL_FILTER, label: t('gateway.deliveries.filterAllMailStatuses') },
    ...OUTBOX_STATUSES.map((status) => ({
      value: status,
      label: t(`collector.logs.status.${status}`),
    })),
  ];
  const auditStatusOptions: SelectOption[] = [
    { value: ALL_FILTER, label: t('gateway.deliveries.filterAllAuditStatuses') },
    ...AUDIT_STATUSES.map((status) => ({
      value: status,
      label: t(`hub.audits.status.${status}`),
    })),
  ];
  const aiStatusOptions: SelectOption[] = [
    { value: ALL_FILTER, label: t('gateway.deliveries.filterAllAiStatuses') },
    ...AI_STATUSES.map((status) => ({
      value: status,
      label: t(`hub.audits.aiStatus.${status}`),
    })),
  ];
  const outcomeOptions: SelectOption[] = [
    { value: ALL_FILTER, label: t('hub.audits.outcomeFilter.all') },
    ...OUTCOMES.map((outcome) => ({
      value: outcome,
      label: t(`hub.audits.outcome.${outcome}`),
    })),
  ];
  const timeOptions: SelectOption[] = (Object.keys(TIME_RANGE_MS) as TimeRange[]).map((value) => ({
    value,
    label: t(TIME_LABEL_KEYS[value]),
  }));

  const selectField = (
    label: string,
    value: string,
    options: SelectOption[],
    onChange: (value: string) => void,
  ) => (
    <div className="flex min-w-28 flex-1 flex-col gap-1 sm:w-36 sm:flex-none">
      <span className="text-[11px] font-medium text-fg-muted">{label}</span>
      <Select
        aria-label={label}
        value={value}
        options={options}
        onValueChange={(next) => {
          if (next !== value) onChange(next);
        }}
      />
    </div>
  );

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="min-w-48 grow basis-56">
          <Input
            type="search"
            value={filters.q}
            onChange={(event) => onFiltersChange({ q: event.target.value })}
            placeholder={t('gateway.deliveries.searchPlaceholder')}
            aria-label={t('gateway.deliveries.searchLabel')}
            leadingIcon={<Search className="size-3.5" />}
            className="h-8"
          />
        </div>
        <div className="grid w-full grid-cols-5 gap-0.5 rounded-lg bg-subtle p-0.5 sm:flex sm:w-auto sm:max-w-full sm:flex-wrap">
          {QUICK_BUCKETS.map((option) => (
            <Button
              key={option.value ?? 'all'}
              size="sm"
              variant="ghost"
              aria-pressed={filters.bucket === option.value}
              className="relative isolate min-w-0 flex-col gap-0 px-0 py-1 text-fg-muted aria-pressed:text-fg sm:h-7 sm:flex-row sm:gap-1 sm:px-2"
              onClick={() => {
                if (filters.bucket !== option.value) onFiltersChange({ bucket: option.value });
              }}
            >
              {filters.bucket === option.value && <SlidingHighlight id={highlightId} />}
              <span>{t(option.labelKey)}</span>
              <span
                className={
                  option.value === 'error' && summary.error
                    ? 'min-w-[2ch] font-semibold text-danger tabular-nums'
                    : 'min-w-[2ch] tabular-nums opacity-75'
                }
              >
                {summary[option.countKey]}
              </span>
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={showMore}
          leadingIcon={
            <ChevronDown
              className={
                showMore
                  ? 'size-3.5 rotate-180 transition-transform'
                  : 'size-3.5 transition-transform'
              }
            />
          }
          onClick={() => setShowMore((value) => !value)}
        >
          {showMore ? t('gateway.deliveries.hideFilters') : t('gateway.deliveries.moreFilters')}
          {activeFilters > 0 && <span className="text-accent tabular-nums">{activeFilters}</span>}
        </Button>
        <Button
          size="sm"
          variant={batchMode ? 'primary' : 'outline'}
          aria-pressed={batchMode}
          onClick={onToggleBatchMode}
        >
          {batchMode ? t('gateway.deliveries.batchModeExit') : t('gateway.deliveries.batchMode')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          className="size-8 p-0"
          title={t('common.action.refresh')}
          aria-label={t('common.action.refresh')}
          onClick={onRefresh}
        >
          <RefreshCw
            className={loading ? 'mg-motion-spin size-3.5' : 'size-3.5'}
            aria-hidden="true"
          />
        </Button>
      </div>

      <div inert={!showMore}>
        <AnimatedNotice>
          {showMore ? (
            <div className="pt-2">
              <section
                aria-label={t('gateway.deliveries.moreFilters')}
                className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-surface p-2"
              >
                <div className="flex min-w-32 flex-1 flex-col gap-1 sm:w-40 sm:flex-none">
                  <span className="text-[11px] font-medium text-fg-muted">
                    {t('gateway.deliveries.filterSource')}
                  </span>
                  <Input
                    value={filters.sourceKey}
                    onChange={(event) => onFiltersChange({ sourceKey: event.target.value })}
                    placeholder={t('gateway.deliveries.filterSource')}
                    className="h-8 font-mono text-xs"
                    aria-label={t('gateway.deliveries.filterSource')}
                  />
                </div>
                {selectField(
                  t('gateway.deliveries.filterTime'),
                  filters.timeRange,
                  timeOptions,
                  (value) => onFiltersChange({ timeRange: value as TimeRange }),
                )}
                {selectField(
                  t('gateway.deliveries.filterAuditStatus'),
                  filters.auditStatus || ALL_FILTER,
                  auditStatusOptions,
                  (value) =>
                    onFiltersChange({
                      auditStatus:
                        value === ALL_FILTER ? '' : (value as MessageFilters['auditStatus']),
                    }),
                )}
                {selectField(
                  t('gateway.deliveries.filterAiStatus'),
                  filters.aiStatus || ALL_FILTER,
                  aiStatusOptions,
                  (value) =>
                    onFiltersChange({
                      aiStatus: value === ALL_FILTER ? '' : (value as MessageFilters['aiStatus']),
                    }),
                )}
                {selectField(
                  t('gateway.deliveries.filterAlias'),
                  filters.channelAlias,
                  channelOptions,
                  (value) => onFiltersChange({ channelAlias: value }),
                )}
                {selectField(
                  t('gateway.deliveries.filterStatus'),
                  filters.status || ALL_FILTER,
                  statusOptions,
                  (value) =>
                    onFiltersChange({
                      status: value === ALL_FILTER ? '' : (value as DeliveryJobStatus),
                    }),
                )}
                {selectField(
                  t('gateway.deliveries.filterMailStatus'),
                  filters.mailStatus || ALL_FILTER,
                  mailStatusOptions,
                  (value) =>
                    onFiltersChange({
                      mailStatus:
                        value === ALL_FILTER ? '' : (value as MessageFilters['mailStatus']),
                    }),
                )}
                {selectField(
                  t('hub.audits.filters.outcome'),
                  filters.outcome || ALL_FILTER,
                  outcomeOptions,
                  (value) =>
                    onFiltersChange({
                      outcome: value === ALL_FILTER ? '' : (value as MessageFilters['outcome']),
                    }),
                )}
                <Button size="sm" variant="ghost" className="self-end" onClick={onReset}>
                  {t('gateway.deliveries.resetFilters')}
                </Button>
              </section>
            </div>
          ) : null}
        </AnimatedNotice>
      </div>
    </div>
  );
}
