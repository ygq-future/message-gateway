import { useEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  PageHeader,
  ResponsiveTable,
  Select,
  useI18n,
  type TableColumn,
} from '@mg/ui';
import { RefreshCw } from 'lucide-react';
import { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '@mg/shared/contracts';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import {
  collectorApi,
  formatTimestamp,
  type MailAccount,
  type PollLogEntry,
  type PollLogStatus,
} from '../../api/mail';
import { localizedImapError, pollStatusTone } from '../../shared/mail-presentation';
import { Pager } from '../../shared/Pager';
import { normalizeListOffset } from '../../shared/presentation';

const ALL = '__all__';

const POLL_STATUSES: ReadonlyArray<PollLogStatus> = [
  'success',
  'baseline',
  'uidvalidity_reset',
  'error',
];

export function LogsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { locale, t } = useI18n();
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [pollLogs, setPollLogs] = useState<PollLogEntry[]>([]);
  const [pollTotal, setPollTotal] = useState(0);
  const [pollLoading, setPollLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [accountFilter, setAccountFilter] = useState(ALL);
  const [pollStatusFilter, setPollStatusFilter] = useState(ALL);
  const [pollOffset, setPollOffset] = useState(0);
  const [pollRefreshToken, setPollRefreshToken] = useState(0);
  const [accountError, setAccountError] = useState<string | null>(null);
  const logRefreshTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (logRefreshTimer.current !== null) window.clearTimeout(logRefreshTimer.current);
    };
  }, []);

  const scheduleLogRefresh = () => {
    if (logRefreshTimer.current !== null) window.clearTimeout(logRefreshTimer.current);
    logRefreshTimer.current = window.setTimeout(() => {
      logRefreshTimer.current = null;
      setPollRefreshToken((value) => value + 1);
    }, 150);
  };

  useServerEvent('mail.logs', scheduleLogRefresh);
  useServerReconnect(scheduleLogRefresh);

  useEffect(() => {
    let active = true;
    collectorApi
      .listAccounts()
      .then((response) => {
        if (!active) return;
        setAccounts(response.accounts);
        setAccountError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setAccountError(
          t('collector.logs.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      });
    return () => {
      active = false;
    };
  }, [pollRefreshToken, t]);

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

  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));

  const pollColumns: ReadonlyArray<TableColumn<PollLogEntry>> = [
    {
      key: 'started',
      header: t('collector.logs.poll.column.started'),
      mobilePrimary: true,
      headerClassName: 'w-33',
      cellClassName: 'w-33 whitespace-nowrap',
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
      headerClassName: 'w-22',
      cellClassName: 'w-22',
      cell: (entry) => <span className="block truncate font-mono text-xs">{entry.folder}</span>,
    },
    {
      key: 'status',
      header: t('collector.logs.poll.column.status'),
      mobileBadge: true,
      headerClassName: 'w-23',
      cellClassName: 'w-23 whitespace-nowrap',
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
      headerClassName: 'w-21',
      cellClassName: 'w-21 whitespace-nowrap',
      cell: (entry) => `${entry.durationMs} ms`,
    },
    {
      key: 'fetched',
      header: t('collector.logs.poll.column.fetched'),
      align: 'right',
      mono: true,
      headerClassName: 'w-18',
      cellClassName: 'w-18 whitespace-nowrap',
      cell: (entry) => entry.fetchedCount,
    },
    {
      key: 'emitted',
      header: t('collector.logs.poll.column.emitted'),
      align: 'right',
      mono: true,
      headerClassName: 'w-18',
      cellClassName: 'w-18 whitespace-nowrap',
      cell: (entry) => entry.emittedCount,
    },
    {
      key: 'error',
      header: t('collector.logs.poll.column.error'),
      hideOnMobile: true,
      headerClassName: 'w-38',
      cellClassName: 'w-38',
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

  return (
    <div
      className={
        embedded
          ? 'flex min-h-0 flex-initial flex-col gap-3 overflow-hidden'
          : 'flex max-h-(--mg-main-max-h) flex-col gap-3 overflow-hidden'
      }
    >
      {embedded ? null : (
        <div className="shrink-0">
          <PageHeader
            title={t('collector.logs.title')}
            meta={
              typeof window === 'undefined' ? undefined : (
                <Badge tone="neutral" mono>
                  {window.location.host}
                </Badge>
              )
            }
          />
        </div>
      )}

      {error || accountError ? (
        <p role="alert" className="shrink-0 text-xs text-danger">
          {error ?? accountError}
        </p>
      ) : null}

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
  );
}
