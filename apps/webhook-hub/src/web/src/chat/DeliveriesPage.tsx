import { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  PageHeader,
  ResponsiveTable,
  Select,
  Tabs,
  useI18n,
  useToast,
  type BadgeTone,
  type SelectOption,
  type TabItem,
  type TableColumn,
} from '@mg/ui';
import { Eye, RefreshCw, RotateCcw } from 'lucide-react';
import {
  formatShortTimestamp,
  deliveryChannelNames,
  formatDeliveryChannelOption,
  gatewayApi,
  type ChannelAlias,
  type DeliveryDetailResponse,
  type DeliveryJob,
  type DeliveryJobStatus,
  type DeliveryListResponse,
} from './api';
import { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '../../../defaults';
import { DeliveryDetailDrawer } from './components/DeliveryDetailDrawer';
import { Pager } from '../components/Pager';
import { normalizeListOffset } from '../pagination';

type DeliveryTabKey = 'all' | 'retrying' | 'dead_letter' | 'delivered';

export interface DeliveriesPageProps {
  onDeadLetterCountChange?: (count: number) => void;
  embedded?: boolean;
}

function statusBadgeTone(status: DeliveryJobStatus): BadgeTone {
  switch (status) {
    case 'delivered':
      return 'success';
    case 'retrying':
      return 'warning';
    case 'dead_letter':
      return 'danger';
    case 'processing':
      return 'info';
    default:
      return 'neutral';
  }
}

function isRedrivable(status: DeliveryJobStatus): boolean {
  return status === 'dead_letter' || status === 'retrying';
}

export function DeliveriesPage({ onDeadLetterCountChange, embedded = false }: DeliveriesPageProps) {
  const { locale, t } = useI18n();
  const toast = useToast();

  const [tab, setTab] = useState<DeliveryTabKey>('all');
  const [channelFilter, setChannelFilter] = useState<string>('__all__');
  const [channels, setChannels] = useState<ChannelAlias[]>([]);
  const [data, setData] = useState<DeliveryListResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const [redrivingId, setRedrivingId] = useState<string | null>(null);
  const [batchRedriving, setBatchRedriving] = useState(false);
  const [confirmRedriveAll, setConfirmRedriveAll] = useState(false);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<DeliveryDetailResponse | null>(null);
  const channelName = useMemo(() => deliveryChannelNames(channels), [channels]);

  useEffect(() => {
    let active = true;
    gatewayApi
      .listChannels()
      .then((res) => {
        if (active) setChannels(res.channels);
      })
      .catch((err: unknown) => {
        if (!active) return;
        toast.notify({
          tone: 'error',
          title: t('gateway.error.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      });
    return () => {
      active = false;
    };
  }, [refreshToken, t, toast]);

  useEffect(() => {
    let active = true;
    let clamped = false;
    gatewayApi
      .listDeliveries({
        status: tab === 'all' ? undefined : tab,
        channelAlias: channelFilter === '__all__' ? undefined : channelFilter,
        limit: PAGE_SIZE,
        offset,
      })
      .then((res) => {
        if (!active) return;
        onDeadLetterCountChange?.(res.summary.deadLetter);
        setSelectedIds(new Set());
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
        if (!active) return;
        toast.notify({
          tone: 'error',
          title: t('gateway.error.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      })
      .finally(() => {
        if (active && !clamped) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tab, channelFilter, offset, refreshToken, onDeadLetterCountChange, t, toast]);

  const refreshDeliveries = () => {
    setLoading(true);
    setRefreshToken((value) => value + 1);
  };

  const openDetail = async (job: DeliveryJob) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetail({ ok: true, delivery: job, diagnostic: null });
    try {
      const full = await gatewayApi.getDeliveryDetail(job.id);
      setDetail(full);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.loadFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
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
      if (detail?.delivery.id === id) {
        setDetail(await gatewayApi.getDeliveryDetail(id));
      }
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setRedrivingId(null);
    }
  };

  const handleRedriveSelected = async () => {
    if (selectedIds.size === 0) return;
    setBatchRedriving(true);
    try {
      const res = await gatewayApi.redriveDeliveriesBatch({ ids: Array.from(selectedIds) });
      toast.notify({
        tone: 'success',
        title: t('gateway.deliveries.redrivenToast', { count: res.redrivenCount }),
      });
      refreshDeliveries();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setBatchRedriving(false);
    }
  };

  const handleRedriveAllDlq = async () => {
    setBatchRedriving(true);
    try {
      const res = await gatewayApi.redriveDeliveriesBatch({
        status: 'dead_letter',
        channelAlias: channelFilter === '__all__' ? undefined : channelFilter,
      });
      setConfirmRedriveAll(false);
      toast.notify({
        tone: 'success',
        title: t('gateway.deliveries.redrivenToast', { count: res.redrivenCount }),
      });
      refreshDeliveries();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setBatchRedriving(false);
    }
  };

  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const summary = data?.summary ?? {
    pending: 0,
    processing: 0,
    retrying: 0,
    delivered: 0,
    deadLetter: 0,
  };
  const totalAll =
    summary.pending +
    summary.processing +
    summary.retrying +
    summary.delivered +
    summary.deadLetter;

  const channelOptions: SelectOption[] = [
    { value: '__all__', label: t('gateway.deliveries.filterAllAliases') },
    ...channels.map((ch) => ({ value: ch.alias, label: formatDeliveryChannelOption(ch) })),
  ];

  const columns: TableColumn<DeliveryJob>[] = [
    {
      key: 'select',
      header: t('gateway.deliveries.col.select'),
      hideOnMobile: true,
      headerClassName: 'w-[3.25rem]',
      cellClassName: 'w-[3.25rem]',
      cell: (row) =>
        isRedrivable(row.status) ? (
          <Checkbox
            checked={selectedIds.has(row.id)}
            aria-label={`${t('gateway.deliveries.col.select')} ${row.id}`}
            onCheckedChange={(checked) => toggleSelect(row.id, checked)}
          />
        ) : (
          <span className="text-fg-subtle">—</span>
        ),
    },
    {
      key: 'channel',
      header: t('gateway.deliveries.col.channel'),
      mobilePrimary: true,
      cellClassName: 'min-w-0',
      cell: (row) => {
        const name = channelName(row);
        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium text-fg" title={row.channelAlias}>
                {name}
              </span>
              <Badge tone="accent">{row.providerType === 'qq_official' ? 'QQ' : 'TG'}</Badge>
            </div>
            {row.title ? (
              <span className="truncate text-xs text-fg-muted" title={row.title}>
                {row.title}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t('gateway.deliveries.col.status'),
      mobileBadge: true,
      headerClassName: 'w-[5.75rem]',
      cellClassName: 'w-[5.75rem] whitespace-nowrap',
      cell: (row) => (
        <Badge tone={statusBadgeTone(row.status)} dot>
          {t(`gateway.deliveries.status.${row.status}`)}
        </Badge>
      ),
    },
    {
      key: 'target',
      header: t('gateway.deliveries.col.target'),
      mono: true,
      headerClassName: 'w-[10.5rem]',
      cellClassName: 'w-[10.5rem]',
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge tone="neutral" mono>
            {row.targetType}
          </Badge>
          <span className="min-w-0 truncate" title={row.targetId}>
            {row.targetId}
          </span>
        </div>
      ),
    },
    {
      key: 'attempts',
      header: t('gateway.deliveries.col.attempts'),
      align: 'right',
      mono: true,
      headerClassName: 'w-[5rem]',
      cellClassName: 'w-[5rem] whitespace-nowrap',
      cell: (row) => `${row.attemptCount} / ${row.maxAttempts}`,
    },
    {
      key: 'updated',
      header: t('gateway.deliveries.col.updated'),
      headerClassName: 'w-[8.75rem]',
      cellClassName: 'w-[8.75rem]',
      cell: (row) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-mono text-xs whitespace-nowrap text-fg-muted tabular-nums">
            {formatShortTimestamp(row.deliveredAt ?? row.updatedAt, locale)}
          </span>
          {row.lastError ? (
            <span className="truncate text-xs text-danger" title={row.lastError}>
              {row.lastError}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('gateway.deliveries.col.actions'),
      isAction: true,
      align: 'right',
      headerClassName: 'w-[6.5rem]',
      cellClassName: 'w-[6.5rem] whitespace-nowrap',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Eye className="size-3.5" />}
            onClick={() => {
              void openDetail(row);
            }}
          >
            {t('gateway.deliveries.inspect')}
          </Button>
          {isRedrivable(row.status) ? (
            <Button
              size="sm"
              variant="outline"
              loading={redrivingId === row.id}
              leadingIcon={<RotateCcw className="size-3.5" />}
              onClick={() => {
                void handleRedriveSingle(row.id);
              }}
            >
              {t('gateway.deliveries.redriveOne')}
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  const tableElement = (
    <div className="flex min-h-0 flex-initial flex-col gap-3 overflow-hidden">
      <ResponsiveTable
        fill
        tableClassName="md:table-fixed"
        caption={t('gateway.deliveries.title')}
        columns={columns}
        rows={data?.items ?? []}
        loading={loading}
        getRowKey={(row) => row.id}
        emptyTitle={t('gateway.deliveries.emptyTitle')}
        emptyDescription={t('gateway.deliveries.emptyDesc')}
      />
      <Pager
        total={data?.total ?? 0}
        offset={offset}
        pageSize={PAGE_SIZE}
        loading={loading}
        onOffsetChange={(next) => {
          setSelectedIds(new Set());
          setLoading(true);
          setOffset(next);
        }}
      />
    </div>
  );

  const tabItems: TabItem[] = [
    {
      value: 'all',
      label: t('gateway.deliveries.tab.all'),
      badge: totalAll,
      content: tableElement,
    },
    {
      value: 'retrying',
      label: t('gateway.deliveries.tab.retrying'),
      badge: summary.retrying,
      content: tableElement,
    },
    {
      value: 'dead_letter',
      label: t('gateway.deliveries.tab.deadLetter'),
      badge: summary.deadLetter,
      content: tableElement,
    },
    {
      value: 'delivered',
      label: t('gateway.deliveries.tab.delivered'),
      badge: summary.delivered,
      content: tableElement,
    },
  ];

  const metaNode = (
    <>
      <span className="hidden sm:inline-flex">
        <Badge tone="neutral" mono>
          {t('common.table.rowsCount', { count: data?.total ?? 0 })}
        </Badge>
      </span>
      <div className="min-w-44 flex-1 sm:w-56 sm:flex-none">
        <Select
          aria-label={t('gateway.deliveries.filterAlias')}
          value={channelFilter}
          onValueChange={(value) => {
            setSelectedIds(new Set());
            setLoading(true);
            setOffset(0);
            setChannelFilter(value);
          }}
          options={channelOptions}
        />
      </div>
    </>
  );
  const actionsNode = (
    <search className="flex flex-wrap items-center justify-start gap-2">
      {selectedIds.size > 0 ? (
        <Button
          size="sm"
          variant="primary"
          loading={batchRedriving}
          leadingIcon={<RotateCcw className="size-3.5" />}
          onClick={() => {
            void handleRedriveSelected();
          }}
        >
          {t('gateway.deliveries.redriveSelected', { count: selectedIds.size })}
        </Button>
      ) : null}

      {summary.deadLetter > 0 ? (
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
    </search>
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

      <Tabs
        fill
        items={tabItems}
        value={tab}
        onValueChange={(next) => {
          setTab(next as DeliveryTabKey);
          setLoading(true);
          setOffset(0);
          setSelectedIds(new Set());
        }}
      />

      <DeliveryDetailDrawer
        open={detailOpen}
        onOpenChange={setDetailOpen}
        detail={detail}
        channelName={detail ? channelName(detail.delivery) : undefined}
        loading={detailLoading}
        redriving={detail !== null && redrivingId === detail.delivery.id}
        statusTone={statusBadgeTone}
        canRedrive={isRedrivable}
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
    </div>
  );
}
