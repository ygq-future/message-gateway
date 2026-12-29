import type {
  MailAccount,
  MessageDeliveryGroup,
  PollLogEntry,
  PollLogMessageSummary,
  PollLogStatus,
} from '@mg/shared/contracts';
import { api, formatTimestamp } from '../../api';
import { useState } from 'react';
import {
  Badge,
  Button,
  Drawer,
  PageHeader,
  ResponsiveTable,
  Select,
  Skeleton,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import { Eye, RefreshCw } from 'lucide-react';
import { DEFAULT_PAGE_SIZE as PAGE_SIZE } from '@mg/shared/contracts';
import { useDebouncedServerRefresh } from '../../shared/use-debounced-server-refresh';
import { localizedImapError, pollStatusTone } from '../../shared/mail-presentation';
import { Pager } from '../../shared/Pager';
import { normalizeListOffset } from '../../shared/presentation';
import { errorMessage } from '../../shared/error-message';
import { useAsyncResource } from '../../shared/use-async-resource';
import { AuditDetailDrawer } from '../audit/AuditDetailDrawer';
import { buildOutboxDetailGroup } from '../audit/audit-detail-model';

const ALL = '__all__';

const POLL_STATUSES: ReadonlyArray<PollLogStatus> = [
  'success',
  'baseline',
  'uidvalidity_reset',
  'error',
];

export function LogsPage({
  embedded = false,
  onImportAudit,
}: {
  embedded?: boolean;
  onImportAudit?: (seed: { auditId: string; sourceKey: string }) => void;
} = {}) {
  const { locale, t } = useI18n();
  const toast = useToast();
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [pollLogs, setPollLogs] = useState<PollLogEntry[]>([]);
  const [pollTotal, setPollTotal] = useState(0);
  const [accountFilter, setAccountFilter] = useState(ALL);
  const [pollStatusFilter, setPollStatusFilter] = useState(ALL);
  const [pollOffset, setPollOffset] = useState(0);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [messageGroup, setMessageGroup] = useState<MessageDeliveryGroup | null>(null);
  const [messageOpen, setMessageOpen] = useState(false);
  const [messageLoading, setMessageLoading] = useState(false);

  const accountsResource = useAsyncResource(() => api.mail.listAccounts(), {
    onSuccess: (response) => setAccounts(response.accounts),
    onError: (err) => t('collector.logs.loadFailed', { message: errorMessage(err) }),
  });
  const accountError = accountsResource.error;

  const logsResource = useAsyncResource(
    () =>
      api.mail.listPollLogs({
        accountId: accountFilter === ALL ? undefined : accountFilter,
        status: pollStatusFilter === ALL ? undefined : pollStatusFilter,
        limit: PAGE_SIZE,
        offset: pollOffset,
      }),
    {
      key: `${accountFilter}|${pollStatusFilter}|${pollOffset}`,
      onSuccess: (response) => {
        setPollTotal(response.total);
        const normalized = normalizeListOffset(pollOffset, response.total, PAGE_SIZE);
        if (normalized !== pollOffset) {
          setPollOffset(normalized);
          return;
        }
        setPollLogs(response.logs);
      },
      onError: (err) => t('collector.logs.loadFailed', { message: errorMessage(err) }),
    },
  );
  const reloadLogs = logsResource.reload;

  useDebouncedServerRefresh(() => reloadLogs({ silent: true }), {
    events: ['mail.logs'],
  });
  const pollLoading = logsResource.loading;
  const error = logsResource.error;

  const detailResource = useAsyncResource(() => api.mail.getPollLog(selectedLogId ?? ''), {
    enabled: Boolean(detailOpen && selectedLogId),
    key: selectedLogId ?? '',
    onError: (err) => t('collector.logs.poll.detailLoadFailed', { message: errorMessage(err) }),
  });
  const detail = detailResource.data ?? null;
  const detailLog = detail?.log ?? null;
  const detailMessages = detail?.messages ?? [];

  const openMessageDetail = async (message: PollLogMessageSummary) => {
    if (!message.outboxId) return;
    setMessageLoading(true);
    try {
      const [outboxRes, auditRes] = await Promise.all([
        api.mail.getOutboxEntry(message.outboxId),
        api.audits.list({ eventId: message.eventId, limit: 1 }).catch(() => null),
      ]);
      const audit = auditRes?.items?.[0] ?? null;
      setMessageGroup(buildOutboxDetailGroup(outboxRes.detail.entry, message.eventId, audit));
      setMessageOpen(true);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.logs.poll.detailLoadFailed', { message: errorMessage(err) }),
      });
    } finally {
      setMessageLoading(false);
    }
  };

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
    {
      key: 'actions',
      header: t('collector.logs.poll.column.actions'),
      align: 'right',
      headerClassName: 'w-20',
      cellClassName: 'w-20 whitespace-nowrap',
      cell: (entry) => (
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Eye className="size-3.5" />}
          onClick={() => {
            setSelectedLogId(entry.id);
            setDetailOpen(true);
          }}
        >
          {t('gateway.deliveries.viewDetail')}
        </Button>
      ),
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
            void accountsResource.reload({ silent: true });
            void logsResource.reload();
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
      <Drawer
        open={detailOpen}
        onOpenChange={setDetailOpen}
        title={t('collector.logs.poll.detailTitle')}
      >
        {detailResource.error ? (
          <p role="alert" className="text-xs text-danger">
            {detailResource.error}
          </p>
        ) : detailResource.loading && !detailLog ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : detailLog ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={pollStatusTone(detailLog.status)} dot>
                {t(`collector.logs.pollStatus.${detailLog.status}`)}
              </Badge>
              <Badge tone="neutral" mono>
                {t('collector.logs.poll.detailStage.total')}: {detailLog.durationMs} ms
              </Badge>
              {detailLog.trigger ? (
                <Badge tone="neutral">
                  {t(`collector.logs.poll.trigger.${detailLog.trigger}`)}
                </Badge>
              ) : null}
              {detailLog.connectionReused !== null && detailLog.connectionReused !== undefined ? (
                <Badge tone="neutral">
                  {t(
                    detailLog.connectionReused
                      ? 'collector.logs.poll.detailConnectionReused'
                      : 'collector.logs.poll.detailConnectionNew',
                  )}
                </Badge>
              ) : null}
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="text-fg-muted">{t('collector.logs.poll.detailStarted')}</dt>
              <dd className="text-right font-mono text-fg tabular-nums">
                {formatTimestamp(detailLog.startedAt, locale)}
              </dd>
              <dt className="text-fg-muted">{t('collector.logs.poll.detailFinished')}</dt>
              <dd className="text-right font-mono text-fg tabular-nums">
                {formatTimestamp(detailLog.finishedAt, locale)}
              </dd>
            </dl>
            <div className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-canvas/40 p-2.5 text-xs">
              {(
                [
                  ['connection', detailLog.connectMs],
                  ['openFolder', detailLog.openFolderMs],
                  ['fetch', detailLog.fetchMs],
                  ['parse', detailLog.parseMs],
                  ['persist', detailLog.persistMs],
                ] as const
              )
                .filter(([, ms]) => ms !== null && ms !== undefined)
                .map(([stage, ms]) => (
                  <div key={stage} className="flex items-center justify-between gap-2">
                    <span className="text-fg-muted">
                      {t(`collector.logs.poll.detailStage.${stage}`)}
                    </span>
                    <span className="font-mono text-fg tabular-nums">{ms ?? 0} ms</span>
                  </div>
                ))}
              {detailLog.error ? (
                <p className="mt-1 rounded border border-danger/30 bg-danger-soft px-2 py-1 text-[11px] wrap-break-word text-danger">
                  {localizedImapError(t, detailLog.errorCode, detailLog.error) ?? detailLog.error}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-semibold text-fg">
                {t('collector.logs.poll.detailMessagesTitle', { count: detailMessages.length })}
              </h4>
              {detailMessages.length === 0 ? (
                <p className="text-xs text-fg-muted">
                  {t('collector.logs.poll.detailMessagesEmpty')}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {detailMessages.map((message) => (
                    <li
                      key={`${message.uid}-${message.eventId}`}
                      className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-canvas/40 p-2.5 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-fg" title={message.subject}>
                            {message.subject || '—'}
                          </p>
                          <p
                            className="truncate font-mono text-[11px] text-fg-muted"
                            title={message.senderAddress ?? message.senderName ?? undefined}
                          >
                            UID {message.uid}
                            {message.senderAddress ? ` · ${message.senderAddress}` : ''}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                          <Badge tone={message.emitted ? 'success' : 'neutral'} dot>
                            {t(
                              message.emitted
                                ? 'collector.logs.poll.messageEmitted'
                                : 'collector.logs.poll.messageSkipped',
                            )}
                          </Badge>
                          <Badge tone="neutral" mono>
                            {message.parseMs} ms
                          </Badge>
                          <Badge tone="neutral">
                            {t(`collector.logs.poll.fetchMode.${message.fetchMode}`)}
                          </Badge>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-fg-muted">
                        <span>
                          {t('collector.logs.poll.detailParseMs', { ms: message.parseMs })}
                          {message.size !== null
                            ? ` · ${t('collector.logs.poll.detailRawBytes', { bytes: message.size })}`
                            : ''}
                        </span>
                        {message.outboxId ? (
                          <Button
                            size="sm"
                            variant="outline"
                            loading={messageLoading}
                            onClick={() => {
                              void openMessageDetail(message);
                            }}
                          >
                            {t('collector.logs.poll.openMessage')}
                          </Button>
                        ) : null}
                      </div>
                      {message.parseError ? (
                        <p className="text-[11px] wrap-break-word text-warning">
                          {message.parseError}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Drawer>
      {messageGroup ? (
        <AuditDetailDrawer
          group={messageGroup}
          open={messageOpen}
          onOpenChange={setMessageOpen}
          onImport={(auditId) => {
            onImportAudit?.({ auditId, sourceKey: messageGroup.sourceKey });
            setMessageOpen(false);
          }}
          onRefresh={() => {
            if (selectedLogId) void detailResource.reload({ silent: true });
          }}
        />
      ) : null}
      <Pager
        total={pollTotal}
        offset={pollOffset}
        pageSize={PAGE_SIZE}
        loading={pollLoading}
        onOffsetChange={(next) => {
          setPollOffset(next);
        }}
      />
    </div>
  );
}
