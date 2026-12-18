import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  CodeBlock,
  ConfirmDialog,
  Dialog,
  PageHeader,
  ResponsiveTable,
  Select,
  Tabs,
  useI18n,
  useToast,
  type TableColumn,
  type TabItem,
} from '@mg/ui';
import { FileWarning, PlayCircle, RefreshCw, Trash2 } from 'lucide-react';
import { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '../../../defaults';
import {
  collectorApi,
  formatEpochMs,
  formatTimestamp,
  type MailAccount,
  type OutboxEntry,
  type OutboxStatus,
  type PollLogEntry,
  type PollLogStatus,
} from './api';
import {
  hubStatusReasonText,
  hubStatusTone,
  localizedImapError,
  outboxStatusTone,
  pollStatusTone,
  summarizeOutboxSelection,
} from './presentation';
import { Pager } from '../components/Pager';
import { normalizeListOffset } from '../pagination';

const ALL = '__all__';

const POLL_STATUSES: ReadonlyArray<PollLogStatus> = [
  'success',
  'baseline',
  'uidvalidity_reset',
  'error',
];
const OUTBOX_STATUSES: ReadonlyArray<OutboxStatus> = [
  'pending',
  'processing',
  'delivered',
  'failed',
];

function isOutboxStatus(value: string): value is OutboxStatus {
  return (
    value === 'pending' || value === 'processing' || value === 'delivered' || value === 'failed'
  );
}

export function LogsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { locale, t } = useI18n();
  const toast = useToast();

  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [pollLogs, setPollLogs] = useState<PollLogEntry[]>([]);
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const [pollTotal, setPollTotal] = useState(0);
  const [outboxTotal, setOutboxTotal] = useState(0);
  const [pollLoading, setPollLoading] = useState(true);
  const [outboxLoading, setOutboxLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [accountFilter, setAccountFilter] = useState(ALL);
  const [pollStatusFilter, setPollStatusFilter] = useState(ALL);
  const [outboxStatusFilter, setOutboxStatusFilter] = useState(ALL);
  const [pollOffset, setPollOffset] = useState(0);
  const [outboxOffset, setOutboxOffset] = useState(0);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchRetrying, setBatchRetrying] = useState(false);
  const [purgeIds, setPurgeIds] = useState<string[] | null>(null);
  const [purging, setPurging] = useState(false);
  const [errorEntry, setErrorEntry] = useState<OutboxEntry | null>(null);
  const [pollRefreshToken, setPollRefreshToken] = useState(0);
  const [outboxRefreshToken, setOutboxRefreshToken] = useState(0);

  useEffect(() => {
    let active = true;
    collectorApi
      .listAccounts()
      .then((response) => {
        if (active) setAccounts(response.accounts);
      })
      .catch(() => {
        // Account names are optional context for the log views.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let clamped = false;
    collectorApi
      .listPollLogs({
        accountId: accountFilter === ALL ? undefined : accountFilter,
        status: pollStatusFilter === ALL ? undefined : pollStatusFilter,
        limit: PAGE_SIZE,
        offset: pollOffset,
      })
      .then((response) => {
        if (!active) return;
        setError(null);
        setPollTotal(response.total);
        const normalized = normalizeListOffset(pollOffset, response.total, PAGE_SIZE);
        if (normalized !== pollOffset) {
          clamped = true;
          setPollLoading(true);
          setPollOffset(normalized);
          return;
        }
        setPollLogs(response.logs);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          t('collector.logs.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      })
      .finally(() => {
        if (active && !clamped) setPollLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accountFilter, pollStatusFilter, pollOffset, pollRefreshToken, t]);

  useEffect(() => {
    let active = true;
    let clamped = false;
    collectorApi
      .listOutbox({
        ...(isOutboxStatus(outboxStatusFilter) ? { status: outboxStatusFilter } : {}),
        limit: PAGE_SIZE,
        offset: outboxOffset,
      })
      .then((response) => {
        if (!active) return;
        setError(null);
        setOutboxTotal(response.total);
        setSelectedIds(new Set());
        const normalized = normalizeListOffset(outboxOffset, response.total, PAGE_SIZE);
        if (normalized !== outboxOffset) {
          clamped = true;
          setOutboxLoading(true);
          setOutboxOffset(normalized);
          return;
        }
        setOutbox(response.entries);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(
          t('collector.logs.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      })
      .finally(() => {
        if (active && !clamped) setOutboxLoading(false);
      });
    return () => {
      active = false;
    };
  }, [outboxStatusFilter, outboxOffset, outboxRefreshToken, t]);

  const refreshOutbox = () => {
    setSelectedIds(new Set());
    setOutboxLoading(true);
    setOutboxRefreshToken((value) => value + 1);
  };

  const toggleSelected = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selection = summarizeOutboxSelection(outbox, selectedIds);
  const selectedCount = selection.selectedIds.length;
  const retryableCount = selection.retryableIds.length;
  const purgeableCount = selection.purgeableIds.length;

  const toggleSelectAll = (checked: boolean) => {
    // Select-all covers the current filtered page, regardless of row status.
    setSelectedIds(checked ? new Set(outbox.map((entry) => entry.id)) : new Set());
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleRetrySelected = async () => {
    const ids = selection.retryableIds;
    if (ids.length === 0) {
      toast.notify({ tone: 'warning', title: t('collector.logs.outbox.retryNotAllowed') });
      return;
    }
    setBatchRetrying(true);
    try {
      const result = await collectorApi.retryOutbox({ ids });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.retried', { count: result.retriedCount }),
      });
      clearSelection();
      refreshOutbox();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.retryFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setBatchRetrying(false);
    }
  };

  const handleRetryOne = async (entry: OutboxEntry) => {
    if (!entry.retryable) return;
    setBusyId(entry.id);
    try {
      await collectorApi.retryOutboxEntry(entry.id);
      toast.notify({ tone: 'success', title: t('collector.logs.outbox.retried', { count: 1 }) });
      refreshOutbox();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.retryFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handlePurge = async () => {
    if (!purgeIds) return;
    setPurging(true);
    try {
      const result = await collectorApi.purgeOutbox({ ids: purgeIds });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.purged', { count: result.purgedCount }),
      });
      setPurgeIds(null);
      refreshOutbox();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.outbox.purgeFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setPurging(false);
    }
  };

  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));

  const pollColumns: ReadonlyArray<TableColumn<PollLogEntry>> = [
    {
      key: 'started',
      header: t('collector.logs.poll.column.started'),
      mobilePrimary: true,
      headerClassName: 'w-[8.25rem]',
      cellClassName: 'w-[8.25rem] whitespace-nowrap',
      cell: (entry) => (
        <span className="font-mono text-xs tabular-nums">
          {formatTimestamp(entry.startedAt, locale)}
        </span>
      ),
    },
    {
      key: 'account',
      header: t('collector.logs.poll.column.account'),
      cellClassName: 'min-w-0',
      cell: (entry) => (
        <span className="block truncate text-xs">
          {accountNames.get(entry.accountId) ?? t('collector.logs.poll.unknownAccount')}
        </span>
      ),
    },
    {
      key: 'folder',
      header: t('collector.logs.poll.column.folder'),
      headerClassName: 'w-[5.5rem]',
      cellClassName: 'w-[5.5rem]',
      cell: (entry) => <span className="block truncate font-mono text-xs">{entry.folder}</span>,
    },
    {
      key: 'status',
      header: t('collector.logs.poll.column.status'),
      mobileBadge: true,
      headerClassName: 'w-[5.75rem]',
      cellClassName: 'w-[5.75rem] whitespace-nowrap',
      cell: (entry) => (
        <Badge tone={pollStatusTone(entry.status)} dot>
          {t(`collector.logs.pollStatus.${entry.status}`)}
        </Badge>
      ),
    },
    {
      key: 'duration',
      header: t('collector.logs.poll.column.duration'),
      align: 'right',
      mono: true,
      hideOnMobile: true,
      headerClassName: 'w-[5.25rem]',
      cellClassName: 'w-[5.25rem] whitespace-nowrap',
      cell: (entry) => `${entry.durationMs} ms`,
    },
    {
      key: 'fetched',
      header: t('collector.logs.poll.column.fetched'),
      align: 'right',
      mono: true,
      headerClassName: 'w-[4.5rem]',
      cellClassName: 'w-[4.5rem] whitespace-nowrap',
      cell: (entry) => entry.fetchedCount,
    },
    {
      key: 'emitted',
      header: t('collector.logs.poll.column.emitted'),
      align: 'right',
      mono: true,
      headerClassName: 'w-[4.5rem]',
      cellClassName: 'w-[4.5rem] whitespace-nowrap',
      cell: (entry) => entry.emittedCount,
    },
    {
      key: 'error',
      header: t('collector.logs.poll.column.error'),
      hideOnMobile: true,
      headerClassName: 'w-[9.5rem]',
      cellClassName: 'w-[9.5rem]',
      cell: (entry) => {
        const message = localizedImapError(t, entry.errorCode, entry.error);
        return message ? (
          <span className="block truncate text-xs text-danger" title={entry.error ?? message}>
            {message}
          </span>
        ) : (
          <span className="text-xs text-fg-muted">—</span>
        );
      },
    },
  ];

  const outboxColumns: ReadonlyArray<TableColumn<OutboxEntry>> = [
    {
      key: 'select',
      header: t('collector.logs.outbox.column.select'),
      headerClassName: 'w-[3.25rem]',
      cellClassName: 'w-[3.25rem]',
      cell: (entry) => (
        <Checkbox
          checked={selectedIds.has(entry.id)}
          aria-label={t('collector.logs.outbox.selectRow')}
          onCheckedChange={(checked) => toggleSelected(entry.id, checked)}
        />
      ),
    },
    {
      key: 'title',
      header: t('collector.logs.outbox.column.title'),
      mobilePrimary: true,
      cellClassName: 'min-w-0',
      cell: (entry) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-xs font-medium text-fg">
            {entry.title ?? t('collector.logs.outbox.titleFallback')}
          </span>
          <span className="truncate text-[11px] text-fg-muted">
            {[entry.senderAddress, formatTimestamp(entry.occurredAt, locale)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('collector.logs.outbox.column.status'),
      mobileBadge: true,
      headerClassName: 'w-[6rem]',
      cellClassName: 'w-[6rem] whitespace-nowrap',
      cell: (entry) => (
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone={outboxStatusTone(entry.status)} dot>
            {t(`collector.logs.status.${entry.status}`)}
          </Badge>
          {entry.pendingPhase ? (
            <Badge tone={entry.pendingPhase === 'first' ? 'neutral' : 'warning'}>
              {t(`collector.logs.outbox.phase.${entry.pendingPhase}`)}
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: 'hubStatus',
      header: t('collector.logs.outbox.column.hubStatus'),
      headerClassName: 'w-[5.75rem]',
      cellClassName: 'w-[5.75rem] whitespace-nowrap',
      cell: (entry) => {
        const reason = hubStatusReasonText(t, entry.hubStatusReason);
        return (
          <Badge tone={hubStatusTone(entry.hubStatus)} dot title={reason ?? undefined}>
            {t(`collector.logs.outbox.hub.${entry.hubStatus ?? 'notSent'}`)}
          </Badge>
        );
      },
    },
    {
      key: 'attempts',
      header: t('collector.logs.outbox.column.attempts'),
      align: 'right',
      mono: true,
      hideOnMobile: true,
      headerClassName: 'w-[5rem]',
      cellClassName: 'w-[5rem] whitespace-nowrap',
      cell: (entry) => `${entry.attemptCount} / ${entry.maxAttemptCount}`,
    },
    {
      key: 'nextAttempt',
      header: t('collector.logs.outbox.column.nextAttempt'),
      hideOnMobile: true,
      headerClassName: 'w-[8.25rem]',
      cellClassName: 'w-[8.25rem] whitespace-nowrap',
      cell: (entry) => (
        <span className="font-mono text-xs tabular-nums">
          {formatEpochMs(entry.nextAttemptAt, locale)}
        </span>
      ),
    },
    {
      key: 'error',
      header: t('collector.logs.outbox.column.error'),
      hideOnMobile: true,
      headerClassName: 'w-[5.5rem]',
      cellClassName: 'w-[5.5rem]',
      cell: (entry) =>
        entry.lastError ? (
          <button
            type="button"
            className="block w-full cursor-pointer truncate text-left text-xs text-danger hover:underline"
            title={entry.lastError}
            onClick={() => setErrorEntry(entry)}
          >
            {entry.lastError}
          </button>
        ) : (
          <span className="text-xs text-fg-muted">—</span>
        ),
    },
    {
      key: 'actions',
      header: t('collector.logs.outbox.column.actions'),
      isAction: true,
      headerClassName: 'w-[5.5rem]',
      cellClassName: 'w-[5.5rem] whitespace-nowrap',
      cell: (entry) => renderOutboxActions(entry),
    },
  ];

  function renderOutboxActions(entry: OutboxEntry) {
    return (
      <div className="flex items-center justify-end gap-0.5">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('collector.logs.outbox.retry')}
          title={
            entry.retryMode === 'immediate'
              ? t('collector.logs.outbox.retryNow')
              : t('collector.logs.outbox.retry')
          }
          disabled={!entry.retryable}
          loading={busyId === entry.id}
          onClick={() => {
            void handleRetryOne(entry);
          }}
        >
          <PlayCircle className="size-3.5" aria-hidden="true" />
        </Button>
        {entry.lastError ? (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('collector.logs.outbox.detail')}
            title={t('collector.logs.outbox.detail')}
            onClick={() => setErrorEntry(entry)}
          >
            <FileWarning className="size-3.5" aria-hidden="true" />
          </Button>
        ) : null}
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('collector.logs.outbox.purge')}
          title={t('collector.logs.outbox.purge')}
          disabled={!entry.purgeable}
          onClick={() => setPurgeIds([entry.id])}
        >
          <Trash2 className="size-3.5 text-danger" aria-hidden="true" />
        </Button>
      </div>
    );
  }

  function renderOutboxMobileCard(entry: OutboxEntry) {
    const hubReason = hubStatusReasonText(t, entry.hubStatusReason);
    return (
      <article className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface">
        <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
          <span className="truncate text-[13px] font-medium text-fg">
            {entry.title ?? t('collector.logs.outbox.titleFallback')}
          </span>
          <span className="truncate text-[11px] text-fg-muted">
            {[entry.senderAddress, formatTimestamp(entry.occurredAt, locale)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        <div className="flex min-h-8 items-center justify-between gap-2 border-t border-border/60 px-3 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Checkbox
              checked={selectedIds.has(entry.id)}
              aria-label={t('collector.logs.outbox.selectRow')}
              onCheckedChange={(checked) => toggleSelected(entry.id, checked)}
            />
            <Badge tone={outboxStatusTone(entry.status)} dot>
              {t(`collector.logs.status.${entry.status}`)}
            </Badge>
            {entry.pendingPhase ? (
              <Badge tone={entry.pendingPhase === 'first' ? 'neutral' : 'warning'}>
                {t(`collector.logs.outbox.phase.${entry.pendingPhase}`)}
              </Badge>
            ) : null}
            <Badge tone={hubStatusTone(entry.hubStatus)} dot title={hubReason ?? undefined}>
              {t(`collector.logs.outbox.hub.${entry.hubStatus ?? 'notSent'}`)}
            </Badge>
          </div>
          <div className="shrink-0 [&_button]:min-h-6 [&_button]:min-w-6">
            {renderOutboxActions(entry)}
          </div>
        </div>
      </article>
    );
  }

  const tabs: TabItem[] = [
    {
      value: 'poll',
      label: t('collector.logs.tab.poll'),
      badge: pollTotal,
      content: (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
            <Select
              value={accountFilter}
              options={[
                { value: ALL, label: t('collector.logs.poll.allAccounts') },
                ...accounts.map((account) => ({ value: account.id, label: account.name })),
              ]}
              onValueChange={(value) => {
                setPollLoading(true);
                setPollOffset(0);
                setAccountFilter(value);
              }}
              aria-label={t('collector.logs.poll.accountFilter')}
              className="w-auto min-w-40"
            />
            <Select
              value={pollStatusFilter}
              options={[
                { value: ALL, label: t('collector.logs.poll.allStatuses') },
                ...POLL_STATUSES.map((status) => ({
                  value: status,
                  label: t(`collector.logs.pollStatus.${status}`),
                })),
              ]}
              onValueChange={(value) => {
                setPollLoading(true);
                setPollOffset(0);
                setPollStatusFilter(value);
              }}
              aria-label={t('collector.logs.poll.statusFilter')}
              className="w-auto min-w-36"
            />
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              onClick={() => {
                setPollLoading(true);
                setPollRefreshToken((value) => value + 1);
              }}
            >
              {t('common.action.refresh')}
            </Button>
          </div>
          <ResponsiveTable
            fill
            tableClassName="md:table-fixed"
            columns={pollColumns}
            rows={pollLogs}
            getRowKey={(entry) => entry.id}
            caption={t('collector.logs.tab.poll')}
            loading={pollLoading}
            emptyTitle={t('collector.logs.poll.empty')}
          />
          <Pager
            total={pollTotal}
            offset={pollOffset}
            pageSize={PAGE_SIZE}
            loading={pollLoading}
            onOffsetChange={(next) => {
              setPollLoading(true);
              setPollOffset(next);
            }}
          />
        </div>
      ),
    },
    {
      value: 'outbox',
      label: t('collector.logs.tab.outbox'),
      badge: outboxTotal,
      content: (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
            <Select
              value={outboxStatusFilter}
              options={[
                { value: ALL, label: t('collector.logs.outbox.allStatuses') },
                ...OUTBOX_STATUSES.map((status) => ({
                  value: status,
                  label: t(`collector.logs.status.${status}`),
                })),
              ]}
              onValueChange={(value) => {
                setSelectedIds(new Set());
                setOutboxLoading(true);
                setOutboxOffset(0);
                setOutboxStatusFilter(value);
              }}
              aria-label={t('collector.logs.outbox.statusFilter')}
              className="w-auto min-w-36"
            />
            <Checkbox
              checked={selection.allSelected}
              indeterminate={selection.someSelected}
              label={t('collector.logs.outbox.selectAll')}
              onCheckedChange={toggleSelectAll}
            />
            <Badge tone="neutral" mono>
              {t('collector.logs.outbox.selected', { count: selectedCount })}
            </Badge>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<PlayCircle className="size-3.5" />}
              loading={batchRetrying}
              disabled={retryableCount === 0}
              onClick={() => {
                void handleRetrySelected();
              }}
            >
              {t('collector.logs.outbox.retrySelectedCount', { count: retryableCount })}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Trash2 className="size-3.5" />}
              loading={purging}
              disabled={purgeableCount === 0}
              onClick={() => {
                setPurgeIds(selection.purgeableIds);
              }}
            >
              {t('collector.logs.outbox.purgeSelectedCount', { count: purgeableCount })}
            </Button>
            {selectedCount > 0 ? (
              <Button size="sm" variant="ghost" onClick={clearSelection}>
                {t('collector.logs.outbox.clearSelection')}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              onClick={() => {
                refreshOutbox();
              }}
            >
              {t('common.action.refresh')}
            </Button>
          </div>
          <p className="shrink-0 text-[11px] leading-snug text-fg-muted">
            {t('collector.logs.outbox.hub.note')}
          </p>
          <ResponsiveTable
            fill
            tableClassName="md:table-fixed"
            columns={outboxColumns}
            rows={outbox}
            getRowKey={(entry) => entry.id}
            caption={t('collector.logs.tab.outbox')}
            loading={outboxLoading}
            emptyTitle={t('collector.logs.outbox.empty')}
            renderMobileCard={renderOutboxMobileCard}
          />
          <Pager
            total={outboxTotal}
            offset={outboxOffset}
            pageSize={PAGE_SIZE}
            loading={outboxLoading}
            onOffsetChange={(next) => {
              setSelectedIds(new Set());
              setOutboxLoading(true);
              setOutboxOffset(next);
            }}
          />
        </div>
      ),
    },
  ];

  return (
    <div
      className={
        embedded
          ? 'flex min-h-0 flex-initial flex-col gap-3 overflow-hidden'
          : 'flex max-h-[calc(100dvh-5.5rem)] flex-col gap-3 overflow-hidden md:max-h-[calc(100dvh-5.75rem)]'
      }
    >
      {embedded ? null : (
        <div className="shrink-0">
          <PageHeader
            title={t('collector.logs.title')}
            meta={
              <Badge tone="neutral" mono>
                {typeof window === 'undefined' ? t('collector.service.port') : window.location.host}
              </Badge>
            }
          />
        </div>
      )}

      {error ? (
        <p role="alert" className="shrink-0 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <Tabs fill items={tabs} defaultValue="poll" />

      <Dialog
        open={errorEntry !== null}
        onOpenChange={(open) => {
          if (!open) setErrorEntry(null);
        }}
        title={t('collector.logs.outbox.detailTitle')}
        description={
          errorEntry?.title ??
          errorEntry?.idempotencyKey ??
          t('collector.logs.outbox.titleFallback')
        }
        size="lg"
        footer={
          <Button variant="outline" onClick={() => setErrorEntry(null)}>
            {t('common.action.close')}
          </Button>
        }
      >
        {errorEntry ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={outboxStatusTone(errorEntry.status)} dot>
                {t(`collector.logs.status.${errorEntry.status}`)}
              </Badge>
              <Badge tone="neutral" mono>
                {t('collector.logs.outbox.detailAttempts', {
                  count: errorEntry.attemptCount,
                  max: errorEntry.maxAttemptCount,
                })}
              </Badge>
              {errorEntry.lastStatusCode !== null ? (
                <Badge tone="neutral" mono>
                  HTTP {errorEntry.lastStatusCode}
                </Badge>
              ) : null}
            </div>
            {errorEntry.lastError ? (
              <CodeBlock
                label={t('collector.logs.outbox.column.error')}
                code={errorEntry.lastError}
              />
            ) : (
              <p className="text-xs text-fg-muted">{t('collector.logs.outbox.detailNoError')}</p>
            )}
            {errorEntry.hubStatusReason ? (
              <p className="text-xs text-fg-muted">
                {t('collector.logs.outbox.detailHubReason', {
                  reason: hubStatusReasonText(t, errorEntry.hubStatusReason) ?? '',
                })}
              </p>
            ) : null}
            <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-canvas/50 p-3 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-fg-subtle">{t('collector.logs.outbox.detailEventId')}</dt>
                <dd className="font-mono break-all text-fg">{errorEntry.eventId}</dd>
              </div>
              <div>
                <dt className="text-fg-subtle">
                  {t('collector.logs.outbox.detailIdempotencyKey')}
                </dt>
                <dd className="font-mono break-all text-fg">{errorEntry.idempotencyKey}</dd>
              </div>
              <div>
                <dt className="text-fg-subtle">{t('collector.logs.outbox.detailUpdatedAt')}</dt>
                <dd className="font-mono text-fg tabular-nums">
                  {formatTimestamp(errorEntry.updatedAt, locale)}
                </dd>
              </div>
              <div>
                <dt className="text-fg-subtle">{t('collector.logs.outbox.column.nextAttempt')}</dt>
                <dd className="font-mono text-fg tabular-nums">
                  {formatEpochMs(errorEntry.nextAttemptAt, locale)}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={purgeIds !== null}
        onOpenChange={(open) => {
          if (!open) setPurgeIds(null);
        }}
        title={t('collector.logs.outbox.purgeConfirmTitle')}
        description={t('collector.logs.outbox.purgeConfirmDesc', {
          count: purgeIds?.length ?? 0,
        })}
        confirmLabel={t('collector.logs.outbox.purge')}
        variant="danger"
        loading={purging}
        onConfirm={handlePurge}
      />
    </div>
  );
}
