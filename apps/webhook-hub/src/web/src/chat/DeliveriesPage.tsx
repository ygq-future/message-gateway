import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  PageHeader,
  Select,
  useI18n,
  useToast,
  type SelectOption,
} from '@mg/ui';
import { PlayCircle, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import {
  DELIVERY_STATUS_ORDER,
  deliveryChannelNames,
  deliveryStatusTone,
  formatDeliveryChannelOption,
  gatewayApi,
  isRedrivableDelivery,
  type ChannelAlias,
  type DeliveryDetailResponse,
  type DeliveryJob,
  type DeliveryJobStatus,
  type MessageDeliveryListResponse,
} from './api';
import { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '../../../defaults';
import { DeliveryDetailDrawer } from './components/DeliveryDetailDrawer';
import { Pager } from '../components/Pager';
import { MessageDeliveryList } from './MessageDeliveryList';
import { collectorApi, type OutboxEntry, type OutboxStatus } from '../mail/api';
import { normalizeListOffset } from '../pagination';

const ALL = '__all__';
const OUTBOX_STATUSES: ReadonlyArray<OutboxStatus> = [
  'pending',
  'processing',
  'delivered',
  'failed',
];

export interface DeliveriesPageProps {
  onDeadLetterCountChange?: (count: number) => void;
  embedded?: boolean;
}

type ErrorTitleKey =
  | 'gateway.error.loadFailed'
  | 'gateway.error.requestFailed'
  | 'collector.logs.outbox.retryFailed'
  | 'collector.logs.outbox.purgeFailed';

export function DeliveriesPage({ onDeadLetterCountChange, embedded = false }: DeliveriesPageProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [channelFilter, setChannelFilter] = useState<string>(ALL);
  const [statusFilter, setStatusFilter] = useState<string>(ALL);
  const [mailStatusFilter, setMailStatusFilter] = useState<string>(ALL);
  const [channels, setChannels] = useState<ChannelAlias[]>([]);
  const [data, setData] = useState<MessageDeliveryListResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const [loading, setLoading] = useState(true);

  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [selectedMailIds, setSelectedMailIds] = useState<Set<string>>(() => new Set());
  const [selectedTargetIds, setSelectedTargetIds] = useState<Set<string>>(() => new Set());

  const [redrivingId, setRedrivingId] = useState<string | null>(null);
  const [retryingMailId, setRetryingMailId] = useState<string | null>(null);
  const [batchRedriving, setBatchRedriving] = useState(false);
  const [batchMailRetrying, setBatchMailRetrying] = useState(false);
  const [purgingMail, setPurgingMail] = useState(false);
  const [confirmRedriveAll, setConfirmRedriveAll] = useState(false);
  const [purgeMailIds, setPurgeMailIds] = useState<string[] | null>(null);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<DeliveryDetailResponse | null>(null);
  const channelName = useMemo(() => deliveryChannelNames(channels), [channels]);

  const notifyError = useCallback(
    (key: ErrorTitleKey, err: unknown) => {
      toast.notify({
        tone: 'error',
        title: t(key, { message: err instanceof Error ? err.message : String(err) }),
      });
    },
    [t, toast],
  );

  useEffect(() => {
    let active = true;
    gatewayApi
      .listChannels()
      .then((res) => {
        if (active) setChannels(res.channels);
      })
      .catch((err: unknown) => {
        if (active) notifyError('gateway.error.loadFailed', err);
      });
    return () => {
      active = false;
    };
  }, [refreshToken, notifyError]);

  useEffect(() => {
    let active = true;
    let clamped = false;
    gatewayApi
      .listMessageDeliveries({
        channelAlias: channelFilter === ALL ? undefined : channelFilter,
        status: statusFilter === ALL ? undefined : (statusFilter as DeliveryJobStatus),
        mailStatus: mailStatusFilter === ALL ? undefined : (mailStatusFilter as OutboxStatus),
        limit: PAGE_SIZE,
        offset,
      })
      .then((res) => {
        if (!active) return;
        onDeadLetterCountChange?.(res.summary.deadLetter);
        setSelectedMailIds(new Set());
        setSelectedTargetIds(new Set());
        const normalized = normalizeListOffset(offset, res.total, PAGE_SIZE);
        if (normalized !== offset) {
          clamped = true;
          setLoading(true);
          setOffset(normalized);
          return;
        }
        setData(res);
      })
      .catch((err: unknown) => {
        if (active) notifyError('gateway.error.loadFailed', err);
      })
      .finally(() => {
        if (active && !clamped) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    channelFilter,
    statusFilter,
    mailStatusFilter,
    offset,
    refreshToken,
    onDeadLetterCountChange,
    notifyError,
  ]);

  const resetView = (nextOffset: number) => {
    setData(null);
    setSelectedMailIds(new Set());
    setSelectedTargetIds(new Set());
    setExpandedKeys(new Set());
    setLoading(true);
    setOffset(nextOffset);
  };

  const refreshDeliveries = () => {
    setLoading(true);
    setRefreshToken((value) => value + 1);
  };

  const openDetail = async (job: DeliveryJob) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetail({ ok: true, delivery: job, diagnostic: null });
    try {
      setDetail(await gatewayApi.getDeliveryDetail(job.id));
    } catch (err) {
      notifyError('gateway.error.loadFailed', err);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleRedriveSingle = async (id: string) => {
    setRedrivingId(id);
    try {
      await gatewayApi.redriveDelivery(id);
      toast.notify({ tone: 'success', title: t('gateway.deliveries.redriveSingleToast') });
      refreshDeliveries();
      if (detail?.delivery.id === id) setDetail(await gatewayApi.getDeliveryDetail(id));
    } catch (err) {
      notifyError('gateway.error.requestFailed', err);
    } finally {
      setRedrivingId(null);
    }
  };

  const handleRedriveSelectedTargets = async () => {
    if (selectedTargetIds.size === 0) return;
    setBatchRedriving(true);
    try {
      const res = await gatewayApi.redriveDeliveriesBatch({ ids: Array.from(selectedTargetIds) });
      toast.notify({
        tone: 'success',
        title: t('gateway.deliveries.redrivenToast', { count: res.redrivenCount }),
      });
      refreshDeliveries();
    } catch (err) {
      notifyError('gateway.error.requestFailed', err);
    } finally {
      setBatchRedriving(false);
    }
  };

  const handleRedriveAllDlq = async () => {
    setBatchRedriving(true);
    try {
      const res = await gatewayApi.redriveDeliveriesBatch({
        status: 'dead_letter',
        channelAlias: channelFilter === ALL ? undefined : channelFilter,
      });
      setConfirmRedriveAll(false);
      toast.notify({
        tone: 'success',
        title: t('gateway.deliveries.redrivenToast', { count: res.redrivenCount }),
      });
      refreshDeliveries();
    } catch (err) {
      notifyError('gateway.error.requestFailed', err);
    } finally {
      setBatchRedriving(false);
    }
  };

  const handleRetryMailOne = async (entry: OutboxEntry) => {
    if (!entry.retryable) return;
    setRetryingMailId(entry.id);
    try {
      await collectorApi.retryOutboxEntry(entry.id);
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.retried', { count: 1 }),
      });
      refreshDeliveries();
    } catch (err) {
      notifyError('collector.logs.outbox.retryFailed', err);
    } finally {
      setRetryingMailId(null);
    }
  };

  const handleRetrySelectedMail = async () => {
    const ids = retryableMailIds;
    if (ids.length === 0) {
      toast.notify({ tone: 'warning', title: t('collector.logs.outbox.retryNotAllowed') });
      return;
    }
    setBatchMailRetrying(true);
    try {
      const result = await collectorApi.retryOutbox({ ids });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.retried', { count: result.retriedCount }),
      });
      setSelectedMailIds(new Set());
      refreshDeliveries();
    } catch (err) {
      notifyError('collector.logs.outbox.retryFailed', err);
    } finally {
      setBatchMailRetrying(false);
    }
  };

  const handlePurgeMail = async () => {
    if (!purgeMailIds) return;
    setPurgingMail(true);
    try {
      const result = await collectorApi.purgeOutbox({ ids: purgeMailIds });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.purged', { count: result.purgedCount }),
      });
      setPurgeMailIds(null);
      refreshDeliveries();
    } catch (err) {
      notifyError('collector.logs.outbox.purgeFailed', err);
    } finally {
      setPurgingMail(false);
    }
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleTargetSelect = (id: string, checked: boolean) => {
    setSelectedTargetIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleMailSelect = (id: string, checked: boolean) => {
    setSelectedMailIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const items = data?.items ?? [];
  const mailEntries = items
    .map((group) => group.mail)
    .filter((entry): entry is OutboxEntry => entry !== null);
  const retryableMailIds = mailEntries
    .filter((entry) => selectedMailIds.has(entry.id) && entry.retryable)
    .map((entry) => entry.id);
  const purgeableMailIds = mailEntries
    .filter((entry) => selectedMailIds.has(entry.id) && entry.purgeable)
    .map((entry) => entry.id);
  const allMailSelected =
    mailEntries.length > 0 && mailEntries.every((entry) => selectedMailIds.has(entry.id));
  // Batch DLQ redrive only knows status + channelAlias on the server, so hide it when
  // target/mail filters narrow the visible scope to avoid acting outside the filter.
  const canRedriveAllDlq =
    mailStatusFilter === ALL && (statusFilter === ALL || statusFilter === 'dead_letter');

  const channelOptions: SelectOption[] = [
    { value: ALL, label: t('gateway.deliveries.filterAllAliases') },
    ...channels.map((ch) => ({ value: ch.alias, label: formatDeliveryChannelOption(ch) })),
  ];
  const statusOptions: SelectOption[] = [
    { value: ALL, label: t('gateway.deliveries.filterAllStatuses') },
    ...DELIVERY_STATUS_ORDER.map((status) => ({
      value: status,
      label: t(`gateway.deliveries.status.${status}`),
    })),
  ];
  const mailStatusOptions: SelectOption[] = [
    { value: ALL, label: t('gateway.deliveries.filterAllMailStatuses') },
    ...OUTBOX_STATUSES.map((status) => ({
      value: status,
      label: t(`collector.logs.status.${status}`),
    })),
  ];

  const metaNode = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="hidden sm:inline-flex">
        <Badge tone="neutral" mono>
          {t('common.table.rowsCount', { count: data?.total ?? 0 })}
        </Badge>
      </span>
      <div className="min-w-36 flex-1 sm:w-44 sm:flex-none">
        <Select
          aria-label={t('gateway.deliveries.filterAlias')}
          value={channelFilter}
          onValueChange={(value) => {
            if (value === channelFilter) return;
            setChannelFilter(value);
            resetView(0);
          }}
          options={channelOptions}
        />
      </div>
      <div className="min-w-28 flex-1 sm:w-36 sm:flex-none">
        <Select
          aria-label={t('gateway.deliveries.filterStatus')}
          value={statusFilter}
          onValueChange={(value) => {
            if (value === statusFilter) return;
            setStatusFilter(value);
            resetView(0);
          }}
          options={statusOptions}
        />
      </div>
      <div className="min-w-28 flex-1 sm:w-36 sm:flex-none">
        <Select
          aria-label={t('gateway.deliveries.filterMailStatus')}
          value={mailStatusFilter}
          onValueChange={(value) => {
            if (value === mailStatusFilter) return;
            setMailStatusFilter(value);
            resetView(0);
          }}
          options={mailStatusOptions}
        />
      </div>
    </div>
  );

  const actionsNode = (
    <div className="flex flex-wrap items-center justify-start gap-2">
      {mailEntries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/70 bg-subtle/30 px-2 py-1">
          <Checkbox
            checked={allMailSelected}
            indeterminate={selectedMailIds.size > 0 && !allMailSelected}
            label={t('collector.logs.outbox.selectAll')}
            onCheckedChange={(checked) =>
              setSelectedMailIds(
                checked ? new Set(mailEntries.map((entry) => entry.id)) : new Set(),
              )
            }
          />
          {selectedMailIds.size > 0 ? (
            <Badge tone="neutral" mono>
              {t('gateway.deliveries.mailSelected', { count: selectedMailIds.size })}
            </Badge>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            loading={batchMailRetrying}
            disabled={retryableMailIds.length === 0}
            leadingIcon={<PlayCircle className="size-3.5" />}
            onClick={() => {
              void handleRetrySelectedMail();
            }}
          >
            {t('gateway.deliveries.retryMailSelected', { count: retryableMailIds.length })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={purgingMail}
            disabled={purgeableMailIds.length === 0}
            leadingIcon={<Trash2 className="size-3.5" />}
            onClick={() => setPurgeMailIds(purgeableMailIds)}
          >
            {t('gateway.deliveries.purgeMailSelected', { count: purgeableMailIds.length })}
          </Button>
        </div>
      ) : null}
      {selectedTargetIds.size > 0 ? (
        <Button
          size="sm"
          variant="primary"
          loading={batchRedriving}
          leadingIcon={<RotateCcw className="size-3.5" />}
          onClick={() => {
            void handleRedriveSelectedTargets();
          }}
        >
          {t('gateway.deliveries.redriveSelected', { count: selectedTargetIds.size })}
        </Button>
      ) : null}
      {data && data.summary.deadLetter > 0 && canRedriveAllDlq ? (
        <Button
          size="sm"
          variant="outline"
          loading={batchRedriving}
          leadingIcon={<RotateCcw className="size-3.5" />}
          onClick={() => setConfirmRedriveAll(true)}
        >
          {t('gateway.deliveries.redriveAllDlq')}
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        loading={loading}
        leadingIcon={<RefreshCw className="size-3.5" />}
        onClick={refreshDeliveries}
      >
        {t('common.action.refresh')}
      </Button>
    </div>
  );

  return (
    <div
      className={
        embedded
          ? 'flex min-h-0 flex-initial flex-col gap-3 overflow-hidden'
          : 'flex max-h-[calc(100dvh-5.5rem)] flex-col gap-3 overflow-hidden md:max-h-[calc(100dvh-5.75rem)]'
      }
    >
      {embedded ? (
        <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
          {metaNode}
          {actionsNode}
        </div>
      ) : (
        <div className="shrink-0">
          <PageHeader title={t('gateway.deliveries.title')} meta={metaNode} actions={actionsNode} />
        </div>
      )}

      <div className="flex min-h-0 flex-initial flex-col gap-3 overflow-hidden">
        <MessageDeliveryList
          items={items}
          loading={loading}
          expandedKeys={expandedKeys}
          selectedMailIds={selectedMailIds}
          selectedTargetIds={selectedTargetIds}
          redrivingId={redrivingId}
          retryingMailId={retryingMailId}
          channelName={channelName}
          onToggleExpand={toggleExpand}
          onToggleMail={toggleMailSelect}
          onToggleTarget={toggleTargetSelect}
          onRetryMail={(entry) => {
            void handleRetryMailOne(entry);
          }}
          onPurgeMail={(entry) => setPurgeMailIds([entry.id])}
          onInspect={(job) => {
            void openDetail(job);
          }}
          onRedriveTarget={(id) => {
            void handleRedriveSingle(id);
          }}
        />
        <Pager
          total={data?.total ?? 0}
          offset={offset}
          pageSize={PAGE_SIZE}
          loading={loading}
          onOffsetChange={(next) => resetView(next)}
        />
      </div>

      <DeliveryDetailDrawer
        open={detailOpen}
        onOpenChange={setDetailOpen}
        detail={detail}
        channelName={detail ? channelName(detail.delivery) : undefined}
        loading={detailLoading}
        redriving={detail !== null && redrivingId === detail.delivery.id}
        statusTone={deliveryStatusTone}
        canRedrive={isRedrivableDelivery}
        onRedrive={(id) => {
          void handleRedriveSingle(id);
        }}
      />

      <ConfirmDialog
        open={confirmRedriveAll}
        onOpenChange={setConfirmRedriveAll}
        title={t('gateway.deliveries.redriveAllDlq')}
        description={t('gateway.deliveries.redriveAllDlqConfirm')}
        loading={batchRedriving}
        onConfirm={handleRedriveAllDlq}
      />

      <ConfirmDialog
        open={purgeMailIds !== null}
        onOpenChange={(open) => {
          if (!open) setPurgeMailIds(null);
        }}
        title={t('collector.logs.outbox.purgeConfirmTitle')}
        description={t('collector.logs.outbox.purgeConfirmDesc', {
          count: purgeMailIds?.length ?? 0,
        })}
        confirmLabel={t('collector.logs.outbox.purge')}
        variant="danger"
        loading={purgingMail}
        onConfirm={handlePurgeMail}
      />
    </div>
  );
}
