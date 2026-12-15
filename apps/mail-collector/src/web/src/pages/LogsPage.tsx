import { useEffect, useState } from 'react';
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
  type TableColumn,
  type TabItem,
} from '@mg/ui';
import { PlayCircle, RefreshCw, Trash2 } from 'lucide-react';
import { MAIL_CONSOLE_DEFAULTS } from '../../../defaults';
import {
  collectorApi,
  formatEpochMs,
  formatTimestamp,
  type MailAccount,
  type OutboxEntry,
  type OutboxStatus,
  type PollLogEntry,
  type PollLogStatus,
} from '../api';
import {
  hubStatusTone,
  localizedImapError,
  outboxStatusTone,
  pollStatusTone,
  summarizeOutboxSelection,
} from '../presentation';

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

export function LogsPage() {
  const { locale, t } = useI18n();
  const toast = useToast();

  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [pollLogs, setPollLogs] = useState<PollLogEntry[]>([]);
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const [pollLoading, setPollLoading] = useState(true);
  const [outboxLoading, setOutboxLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [accountFilter, setAccountFilter] = useState(ALL);
  const [pollStatusFilter, setPollStatusFilter] = useState(ALL);
  const [outboxStatusFilter, setOutboxStatusFilter] = useState(ALL);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchRetrying, setBatchRetrying] = useState(false);
  const [purgeIds, setPurgeIds] = useState<string[] | null>(null);
  const [purging, setPurging] = useState(false);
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
    collectorApi
      .listPollLogs({
        accountId: accountFilter === ALL ? undefined : accountFilter,
        status: pollStatusFilter === ALL ? undefined : pollStatusFilter,
        limit: MAIL_CONSOLE_DEFAULTS.listPageSize,
      })
      .then((response) => {
        if (!active) return;
        setPollLogs(response.logs);
        setError(null);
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
        if (active) setPollLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accountFilter, pollStatusFilter, pollRefreshToken, t]);

  useEffect(() => {
    let active = true;
    collectorApi
      .listOutbox({
        ...(isOutboxStatus(outboxStatusFilter) ? { status: outboxStatusFilter } : {}),
        limit: MAIL_CONSOLE_DEFAULTS.listPageSize,
      })
      .then((response) => {
        if (!active) return;
        setOutbox(response.entries);
        setSelectedIds(new Set());
        setError(null);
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
        if (active) setOutboxLoading(false);
      });
    return () => {
      active = false;
    };
  }, [outboxStatusFilter, outboxRefreshToken, t]);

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
  const replayableCount = selection.replayableIds.length;
  const purgeableCount = selection.purgeableIds.length;

  const toggleSelectAll = (checked: boolean) => {
    // Select-all covers the current filtered page, regardless of row status.
    setSelectedIds(checked ? new Set(outbox.map((entry) => entry.id)) : new Set());
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleRetrySelected = async () => {
    const ids = selection.replayableIds;
    if (ids.length === 0) {
      toast.notify({ tone: 'warning', title: t('collector.logs.outbox.retryNotAllowed') });
      return;
    }
    setBatchRetrying(true);
    try {
      const result = await collectorApi.redriveOutbox({ ids });
      toast.notify({
        tone: 'success',
        title: t('collector.logs.outbox.retried', { count: result.redrivenCount }),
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
    if (!entry.replayable) return;
    setBusyId(entry.id);
    try {
      await collectorApi.replayOutbox(entry.id);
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
      cell: (entry) => (
        <span className="font-mono text-xs tabular-nums">
          {formatTimestamp(entry.startedAt, locale)}
        </span>
      ),
    },
    {
      key: 'account',
      header: t('collector.logs.poll.column.account'),
      cell: (entry) => (
        <span className="truncate text-xs">
          {accountNames.get(entry.accountId) ?? t('collector.logs.poll.unknownAccount')}
        </span>
      ),
    },
    {
      key: 'folder',
      header: t('collector.logs.poll.column.folder'),
      cell: (entry) => <span className="font-mono text-xs">{entry.folder}</span>,
    },
    {
      key: 'status',
      header: t('collector.logs.poll.column.status'),
      mobileBadge: true,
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
      cell: (entry) => `${entry.durationMs} ms`,
    },
    {
      key: 'fetched',
      header: t('collector.logs.poll.column.fetched'),
      align: 'right',
      mono: true,
      cell: (entry) => entry.fetchedCount,
    },
    {
      key: 'emitted',
      header: t('collector.logs.poll.column.emitted'),
      align: 'right',
      mono: true,
      cell: (entry) => entry.emittedCount,
    },
    {
      key: 'error',
      header: t('collector.logs.poll.column.error'),
      hideOnMobile: true,
      cell: (entry) => {
        const message = localizedImapError(t, entry.errorCode, entry.error);
        return message ? (
          <span
            className="block max-w-56 truncate text-xs text-danger"
            title={entry.error ?? message}
          >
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
      cell: (entry) => (
        <Badge tone={outboxStatusTone(entry.status)} dot>
          {t(`collector.logs.status.${entry.status}`)}
        </Badge>
      ),
    },
    {
      key: 'hubStatus',
      header: t('collector.logs.outbox.column.hubStatus'),
      cell: (entry) => (
        <span title={entry.hubStatusReason ?? undefined}>
          <Badge tone={hubStatusTone(entry.hubStatus)} dot>
            {t(`collector.logs.outbox.hub.${entry.hubStatus ?? 'awaiting'}`)}
          </Badge>
        </span>
      ),
    },
    {
      key: 'attempts',
      header: t('collector.logs.outbox.column.attempts'),
      align: 'right',
      mono: true,
      hideOnMobile: true,
      cell: (entry) => entry.attemptCount,
    },
    {
      key: 'nextAttempt',
      header: t('collector.logs.outbox.column.nextAttempt'),
      hideOnMobile: true,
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
      cell: (entry) =>
        entry.lastError ? (
          <span className="block max-w-56 truncate text-xs text-danger" title={entry.lastError}>
            {entry.lastError}
          </span>
        ) : (
          <span className="text-xs text-fg-muted">—</span>
        ),
    },
    {
      key: 'actions',
      header: t('collector.logs.outbox.column.actions'),
      isAction: true,
      cell: (entry) => (
        <div className="flex items-center justify-end gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('collector.logs.outbox.retry')}
            title={t('collector.logs.outbox.retry')}
            disabled={!entry.replayable}
            loading={busyId === entry.id}
            onClick={() => {
              void handleRetryOne(entry);
            }}
          >
            <PlayCircle className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('collector.logs.outbox.purge')}
            title={t('collector.logs.outbox.purge')}
            disabled={!entry.purgeable}
            onClick={() => setPurgeIds([entry.id])}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      ),
    },
  ];

  const tabs: TabItem[] = [
    {
      value: 'poll',
      label: t('collector.logs.tab.poll'),
      badge: pollLogs.length,
      content: (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={accountFilter}
              options={[
                { value: ALL, label: t('collector.logs.poll.allAccounts') },
                ...accounts.map((account) => ({ value: account.id, label: account.name })),
              ]}
              onValueChange={(value) => {
                setPollLoading(true);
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
            columns={pollColumns}
            rows={pollLogs}
            getRowKey={(entry) => entry.id}
            caption={t('collector.logs.tab.poll')}
            loading={pollLoading}
            emptyTitle={t('collector.logs.poll.empty')}
            mobileStatusKey="status"
          />
        </div>
      ),
    },
    {
      value: 'outbox',
      label: t('collector.logs.tab.outbox'),
      badge: outbox.length,
      content: (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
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
              disabled={replayableCount === 0}
              onClick={() => {
                void handleRetrySelected();
              }}
            >
              {t('collector.logs.outbox.retrySelectedCount', { count: replayableCount })}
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
          <p className="text-[11px] leading-snug text-fg-muted">
            {t('collector.logs.outbox.hub.note')}
          </p>
          <ResponsiveTable
            columns={outboxColumns}
            rows={outbox}
            getRowKey={(entry) => entry.id}
            caption={t('collector.logs.tab.outbox')}
            loading={outboxLoading}
            emptyTitle={t('collector.logs.outbox.empty')}
            mobileStatusKey="status"
          />
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('collector.logs.title')}
        meta={
          <Badge tone="neutral" mono>
            {typeof window === 'undefined' ? t('collector.service.port') : window.location.host}
          </Badge>
        }
        sticky
      />

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <Tabs items={tabs} defaultValue="poll" />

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
