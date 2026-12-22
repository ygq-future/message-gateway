import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatedNotice,
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DrawerPresence,
  useI18n,
  useToast,
} from '@mg/ui';
import { PlayCircle, RotateCcw, Trash2 } from 'lucide-react';
import { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '@mg/shared/contracts';
import type { OutboxEntry } from '../../api';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import { collectorApi } from '../../api/mail';
import { Pager } from '../../shared/Pager';
import { normalizeListOffset } from '../../shared/presentation';
import { AuditDetailDrawer } from '../audit/AuditDetailDrawer';
import {
  deliveryChannelNames,
  gatewayApi,
  isRedrivableDelivery,
  type ChannelAlias,
  type MessageDeliveryGroup,
  type MessageDeliveryListResponse,
} from '../../api/chat';
import {
  ALL_FILTER,
  DEFAULT_FILTERS,
  EMPTY_SUMMARY,
  TIME_RANGE_MS,
  type MessageFilters,
} from './message-list-model';
import { MessageFilterBar } from './MessageFilterBar';
import { MessageDeliveryList } from './MessageDeliveryList';

type ErrorTitleKey =
  | 'gateway.error.loadFailed'
  | 'gateway.error.requestFailed'
  | 'collector.logs.outbox.retryFailed'
  | 'collector.logs.outbox.purgeFailed';

export interface MessageHistoryProps {
  onImportAudit?: (seed: { auditId: string; sourceKey: string }) => void;
}

export function MessageHistory({ onImportAudit }: MessageHistoryProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [channels, setChannels] = useState<ChannelAlias[]>([]);
  const [data, setData] = useState<MessageDeliveryListResponse | null>(null);
  const [offset, setOffset] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const [liveRefreshToken, setLiveRefreshToken] = useState(0);
  const [loading, setLoading] = useState(true);
  const liveRefreshTimer = useRef<number | null>(null);
  const lastLiveRefreshToken = useRef(0);

  useEffect(() => {
    return () => {
      if (liveRefreshTimer.current !== null) window.clearTimeout(liveRefreshTimer.current);
    };
  }, []);

  const scheduleLiveRefresh = () => {
    if (liveRefreshTimer.current !== null) window.clearTimeout(liveRefreshTimer.current);
    liveRefreshTimer.current = window.setTimeout(() => {
      liveRefreshTimer.current = null;
      setLiveRefreshToken((value) => value + 1);
    }, 150);
  };

  useServerEvent('delivery.changed', scheduleLiveRefresh);
  useServerEvent('outbox.changed', scheduleLiveRefresh);
  useServerReconnect(scheduleLiveRefresh);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<MessageFilters>(() => ({ ...DEFAULT_FILTERS }));

  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [batchMode, setBatchMode] = useState(false);
  const [selectedMailIds, setSelectedMailIds] = useState<Set<string>>(() => new Set());
  const [selectedTargetIds, setSelectedTargetIds] = useState<Set<string>>(() => new Set());

  const [busyGroupKey, setBusyGroupKey] = useState<string | null>(null);
  const [busyTargetId, setBusyTargetId] = useState<string | null>(null);
  const [batchRedriving, setBatchRedriving] = useState(false);
  const [batchMailRetrying, setBatchMailRetrying] = useState(false);
  const [purgingMail, setPurgingMail] = useState(false);
  const [purgeMailIds, setPurgeMailIds] = useState<string[] | null>(null);
  const [detailKey, setDetailKey] = useState<string | null>(null);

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
    const isSilent = liveRefreshToken !== lastLiveRefreshToken.current;
    lastLiveRefreshToken.current = liveRefreshToken;
    const from =
      filters.timeRange === 'all' ? undefined : Date.now() - TIME_RANGE_MS[filters.timeRange];
    gatewayApi
      .listMessageDeliveries({
        limit: PAGE_SIZE,
        offset,
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.channelAlias !== ALL_FILTER ? { channelAlias: filters.channelAlias } : {}),
        ...(filters.mailStatus ? { mailStatus: filters.mailStatus } : {}),
        ...(filters.sourceKey.trim() ? { sourceKey: filters.sourceKey.trim() } : {}),
        ...(filters.aiStatus ? { aiStatus: filters.aiStatus } : {}),
        ...(filters.auditStatus ? { auditStatus: filters.auditStatus } : {}),
        ...(filters.outcome ? { outcome: filters.outcome } : {}),
        ...(from !== undefined ? { from } : {}),
        ...(filters.q.trim() ? { q: filters.q.trim() } : {}),
        ...(filters.bucket ? { bucket: filters.bucket } : {}),
      })
      .then((res) => {
        if (!active) return;
        setError(null);
        if (!isSilent) {
          setSelectedMailIds(new Set());
          setSelectedTargetIds(new Set());
        }
        const normalized = normalizeListOffset(offset, res.total, PAGE_SIZE);
        if (normalized !== offset) {
          clamped = true;
          setLoading(true);
          setOffset(normalized);
          return;
        }
        setData(res);
        setExpandedKeys((keys) =>
          keys.size
            ? new Set(res.items.filter((item) => keys.has(item.key)).map((item) => item.key))
            : keys,
        );
      })
      .catch((err: unknown) => {
        if (!active || isSilent) return;
        setError(
          t('gateway.error.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      })
      .finally(() => {
        if (active && !clamped) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filters, offset, refreshToken, liveRefreshToken, t]);

  const resetView = (nextOffset: number) => {
    setError(null);
    setDetailKey(null);
    setSelectedMailIds(new Set());
    setSelectedTargetIds(new Set());
    setLoading(true);
    setOffset(nextOffset);
  };

  const updateFilters = (patch: Partial<MessageFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    resetView(0);
  };

  const resetFilters = () => {
    setFilters({ ...DEFAULT_FILTERS });
    resetView(0);
  };

  const refreshDeliveries = () => {
    setError(null);
    setLoading(true);
    setRefreshToken((value) => value + 1);
  };

  const handleRetryGroup = async (group: MessageDeliveryGroup) => {
    const failedJobs = group.deliveries.filter((job) => isRedrivableDelivery(job.status));
    if (failedJobs.length === 0 && !group.mail?.retryable) return;
    setBusyGroupKey(group.key);
    try {
      if (failedJobs.length > 0) {
        const res = await gatewayApi.redriveDeliveriesBatch({
          ids: failedJobs.map((job) => job.id),
        });
        toast.notify({
          tone: 'success',
          title: t('gateway.deliveries.redrivenToast', { count: res.redrivenCount }),
        });
      } else if (group.mail) {
        await collectorApi.retryOutboxEntry(group.mail.id);
        toast.notify({
          tone: 'success',
          title: t('collector.logs.outbox.retried', { count: 1 }),
        });
      }
      refreshDeliveries();
    } catch (err) {
      notifyError(
        failedJobs.length > 0 ? 'gateway.error.requestFailed' : 'collector.logs.outbox.retryFailed',
        err,
      );
    } finally {
      setBusyGroupKey(null);
    }
  };

  const handleRedriveTarget = async (id: string) => {
    setBusyTargetId(id);
    try {
      await gatewayApi.redriveDelivery(id);
      toast.notify({ tone: 'success', title: t('gateway.deliveries.redriveSingleToast') });
      refreshDeliveries();
    } catch (err) {
      notifyError('gateway.error.requestFailed', err);
    } finally {
      setBusyTargetId(null);
    }
  };

  const handleRetrySelectedTargets = async () => {
    if (selectedTargetIds.size === 0) return;
    setBatchRedriving(true);
    try {
      const res = await gatewayApi.redriveDeliveriesBatch({
        ids: Array.from(selectedTargetIds),
      });
      toast.notify({
        tone: 'success',
        title: t('gateway.deliveries.redrivenToast', { count: res.redrivenCount }),
      });
      setSelectedTargetIds(new Set());
      refreshDeliveries();
    } catch (err) {
      notifyError('gateway.error.requestFailed', err);
    } finally {
      setBatchRedriving(false);
    }
  };

  const items = data?.items ?? [];
  const detailGroup = detailKey
    ? (items.find((item) => item.key === detailKey) ??
      items
        .find((item) => item.duplicates.some((child) => child.key === detailKey))
        ?.duplicates.find((child) => child.key === detailKey))
    : undefined;
  const summary = data?.summary ?? EMPTY_SUMMARY;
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

  const handleRetrySelectedMail = async () => {
    if (retryableMailIds.length === 0) {
      toast.notify({ tone: 'warning', title: t('collector.logs.outbox.retryNotAllowed') });
      return;
    }
    setBatchMailRetrying(true);
    try {
      const result = await collectorApi.retryOutbox({ ids: retryableMailIds });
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
      setSelectedMailIds(new Set());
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

  const toggleBatchMode = () => {
    if (batchMode) {
      setSelectedMailIds(new Set());
      setSelectedTargetIds(new Set());
    }
    setBatchMode(!batchMode);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      <div className="flex shrink-0 flex-col">
        <MessageFilterBar
          filters={filters}
          summary={summary}
          channels={channels}
          loading={loading}
          batchMode={batchMode}
          onFiltersChange={updateFilters}
          onReset={resetFilters}
          onToggleBatchMode={toggleBatchMode}
          onRefresh={refreshDeliveries}
        />
        <div inert={!batchMode || loading || Boolean(error)}>
          <AnimatedNotice>
            {batchMode ? (
              <div className="pt-2">
                <MessageBatchBar
                  mailCount={mailEntries.length}
                  selectedMailCount={selectedMailIds.size}
                  retryableMailCount={retryableMailIds.length}
                  purgeableMailCount={purgeableMailIds.length}
                  allMailSelected={allMailSelected}
                  selectedTargetCount={selectedTargetIds.size}
                  batchMailRetrying={batchMailRetrying}
                  batchRedriving={batchRedriving}
                  purgingMail={purgingMail}
                  onSelectAllMail={(checked) =>
                    setSelectedMailIds(
                      checked ? new Set(mailEntries.map((entry) => entry.id)) : new Set(),
                    )
                  }
                  onRetrySelectedMail={() => {
                    void handleRetrySelectedMail();
                  }}
                  onPurgeSelectedMail={() => setPurgeMailIds(purgeableMailIds)}
                  onRetrySelectedTargets={() => {
                    void handleRetrySelectedTargets();
                  }}
                />
              </div>
            ) : null}
          </AnimatedNotice>
        </div>
        {error ? (
          <p role="alert" className="pt-2 text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <div
        className={`flex min-h-0 flex-1 flex-col transition-opacity duration-150 ${
          loading && data ? 'opacity-65' : 'opacity-100'
        }`}
        aria-busy={loading}
        inert={loading || Boolean(error)}
      >
        <MessageDeliveryList
          items={items}
          loading={loading && !data}
          expandedKeys={expandedKeys}
          batchMode={batchMode}
          selectedMailIds={selectedMailIds}
          selectedTargetIds={selectedTargetIds}
          busyGroupKey={busyGroupKey}
          busyTargetId={busyTargetId}
          channelName={channelName}
          onToggleExpand={toggleExpand}
          onToggleMail={toggleMailSelect}
          onToggleTarget={toggleTargetSelect}
          onOpenDetail={(group) => setDetailKey(group.key)}
          onRetryGroup={(group) => {
            void handleRetryGroup(group);
          }}
          onRedriveTarget={(id) => {
            void handleRedriveTarget(id);
          }}
        />
      </div>
      <Pager
        total={data?.total ?? 0}
        offset={data?.offset ?? offset}
        pageSize={PAGE_SIZE}
        loading={loading}
        onOffsetChange={(next) => resetView(next)}
      />

      <DrawerPresence>
        {detailGroup ? (
          <AuditDetailDrawer
            key={`${detailGroup.key}:${detailGroup.audit?.id ?? ''}`}
            group={detailGroup}
            open
            onOpenChange={(open) => {
              if (!open) setDetailKey(null);
            }}
            onImport={(auditId) => {
              const sourceKey = detailGroup.sourceKey;
              setDetailKey(null);
              onImportAudit?.({ auditId, sourceKey });
            }}
            onRefresh={refreshDeliveries}
          />
        ) : null}
      </DrawerPresence>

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

interface MessageBatchBarProps {
  mailCount: number;
  selectedMailCount: number;
  retryableMailCount: number;
  purgeableMailCount: number;
  allMailSelected: boolean;
  selectedTargetCount: number;
  batchMailRetrying: boolean;
  batchRedriving: boolean;
  purgingMail: boolean;
  onSelectAllMail: (checked: boolean) => void;
  onRetrySelectedMail: () => void;
  onPurgeSelectedMail: () => void;
  onRetrySelectedTargets: () => void;
}

function MessageBatchBar({
  mailCount,
  selectedMailCount,
  retryableMailCount,
  purgeableMailCount,
  allMailSelected,
  selectedTargetCount,
  batchMailRetrying,
  batchRedriving,
  purgingMail,
  onSelectAllMail,
  onRetrySelectedMail,
  onPurgeSelectedMail,
  onRetrySelectedTargets,
}: MessageBatchBarProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-subtle/30 px-2.5 py-1.5">
      {mailCount > 0 ? (
        <>
          <Checkbox
            checked={allMailSelected}
            indeterminate={selectedMailCount > 0 && !allMailSelected}
            label={t('collector.logs.outbox.selectAll')}
            onCheckedChange={onSelectAllMail}
          />
          <Badge tone="neutral" mono>
            {t('gateway.deliveries.mailSelected', { count: selectedMailCount })}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            loading={batchMailRetrying}
            disabled={retryableMailCount === 0}
            leadingIcon={<PlayCircle className="size-3.5" />}
            onClick={onRetrySelectedMail}
          >
            {t('gateway.deliveries.retryMailSelected', { count: retryableMailCount })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={purgingMail}
            disabled={purgeableMailCount === 0}
            leadingIcon={<Trash2 className="size-3.5" />}
            onClick={onPurgeSelectedMail}
          >
            {t('gateway.deliveries.purgeMailSelected', { count: purgeableMailCount })}
          </Button>
        </>
      ) : null}
      <Button
        size="sm"
        variant="primary"
        loading={batchRedriving}
        disabled={selectedTargetCount === 0}
        leadingIcon={<RotateCcw className="size-3.5" />}
        onClick={onRetrySelectedTargets}
      >
        {t('gateway.deliveries.redriveSelected', { count: selectedTargetCount })}
      </Button>
    </div>
  );
}
