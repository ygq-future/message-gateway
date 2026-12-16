import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  ResponsiveTable,
  Skeleton,
  Switch,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import { AlertTriangle, Pencil, Play, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { MAIL_CONSOLE_DEFAULTS } from '../../../defaults';
import type { MailMonitoring } from '../../../server/imap/scheduler';
import {
  collectorApi,
  formatTimestamp,
  type MailAccount,
  type MailAccountSnapshot,
  type MailProviderPreset,
} from '../api';
import { AccountDrawer } from '../components/AccountDrawer';
import {
  imapFailureText,
  isPollLogStatus,
  localizedImapError,
  pollStatusTone,
  providerLabel,
} from '../presentation';

export function MonitoringBadge({
  status,
}: {
  status: MailMonitoring | 'disabled' | 'unavailable' | 'waiting';
}) {
  const { t } = useI18n();
  if (typeof status !== 'string' && status.mode === 'idle') {
    return (
      <span title={status.folders.join(', ')}>
        <Badge tone="success" dot>
          {status.total === 1
            ? t('collector.accounts.monitoring.idle')
            : t('collector.accounts.monitoring.coverage', {
                count: status.folders.length,
                total: status.total,
              })}
        </Badge>
      </span>
    );
  }
  const mode = typeof status === 'string' ? status : status.mode;
  const tone =
    mode === 'error'
      ? 'danger'
      : mode === 'reconnecting' || mode === 'unavailable'
        ? 'warning'
        : 'neutral';
  return (
    <Badge tone={tone} dot>
      {t(`collector.accounts.monitoring.${mode}`)}
    </Badge>
  );
}

export function AccountsPage() {
  const { locale, t } = useI18n();
  const toast = useToast();

  const [{ accounts, monitoring }, setSnapshot] = useState<MailAccountSnapshot>({
    accounts: [],
    monitoring: {},
  });
  const [stale, setStale] = useState(false);
  const [presets, setPresets] = useState<MailProviderPreset[]>([]);
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<MailAccount | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<MailAccount | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [resettingAccount, setResettingAccount] = useState<MailAccount | null>(null);
  const [resetting, setResetting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accountsRes, presetsRes, settingsRes] = await Promise.all([
        collectorApi.listAccounts(),
        collectorApi.listPresets(),
        collectorApi.getSettings(),
      ]);
      setSnapshot(accountsRes);
      setStale(false);
      setPresets(presetsRes.presets);
      setGlobalProxyUrl(settingsRes.settings.proxyUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      collectorApi.listAccounts(),
      collectorApi.listPresets(),
      collectorApi.getSettings(),
    ])
      .then(([accountsRes, presetsRes, settingsRes]) => {
        if (!active) return;
        setSnapshot(accountsRes);
        setPresets(presetsRes.presets);
        setGlobalProxyUrl(settingsRes.settings.proxyUrl);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!accounts.length || loading) return;
    const controller = new AbortController();
    const interval = MAIL_CONSOLE_DEFAULTS.monitoringRefreshMs;
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await collectorApi.listAccounts(
          AbortSignal.any([controller.signal, AbortSignal.timeout(interval)]),
        );
        if (!controller.signal.aborted) {
          setSnapshot(response);
          setStale(false);
        }
      } catch {
        if (!controller.signal.aborted) setStale(true);
      } finally {
        pending = false;
      }
    };
    const onVisible = () => void refresh();
    const timer = window.setInterval(onVisible, interval);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accounts, loading]);

  const reloadAccounts = useCallback(async () => {
    const response = await collectorApi.listAccounts();
    setSnapshot(response);
    setStale(false);
  }, []);

  const handleToggleEnabled = async (account: MailAccount, enabled: boolean) => {
    setBusyId(account.id);
    try {
      await collectorApi.updateAccount(account.id, { enabled });
      await reloadAccounts();
      toast.notify({ tone: 'success', title: t('collector.accounts.enableUpdated') });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.accounts.enableFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handlePoll = async (account: MailAccount) => {
    setBusyId(account.id);
    try {
      await collectorApi.pollAccount(account.id);
      await reloadAccounts();
      toast.notify({
        tone: 'success',
        title: t('collector.accounts.polled', { name: account.name }),
      });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.accounts.pollFailed', {
          message: imapFailureText(t, err),
        }),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deletingAccount) return;
    setDeleting(true);
    try {
      await collectorApi.deleteAccount(deletingAccount.id);
      toast.notify({ tone: 'success', title: t('collector.accounts.deleted') });
      setDeletingAccount(null);
      await reloadAccounts();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.accounts.deleteFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleResetCursors = async () => {
    if (!resettingAccount) return;
    setResetting(true);
    try {
      const result = await collectorApi.resetCursors(resettingAccount.id);
      toast.notify({
        tone: 'success',
        title: t('collector.accounts.resetCursorsDone', { count: result.deletedCount }),
      });
      setResettingAccount(null);
      await reloadAccounts();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.accounts.resetCursorsFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setResetting(false);
    }
  };

  const header = (
    <PageHeader
      title={t('collector.accounts.title')}
      meta={
        <Badge tone="neutral" mono>
          {t('common.table.rowsCount', { count: accounts.length })}
        </Badge>
      }
      actions={
        <>
          <Button
            size="sm"
            leadingIcon={<Plus className="size-3.5" />}
            disabled={presets.length === 0}
            onClick={() => {
              setEditingAccount(null);
              setDrawerOpen(true);
            }}
          >
            {t('collector.accounts.add')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={loading}
            leadingIcon={<RefreshCw className="size-3.5" />}
            onClick={() => {
              void load();
            }}
          >
            {t('common.action.refresh')}
          </Button>
        </>
      }
      sticky
    />
  );

  const columns: ReadonlyArray<TableColumn<MailAccount>> = [
    {
      key: 'name',
      header: t('collector.accounts.column.name'),
      mobilePrimary: true,
      cell: (account) => <span className="font-medium text-fg">{account.name}</span>,
    },
    {
      key: 'address',
      header: t('collector.accounts.column.address'),
      cell: (account) => <span className="font-mono text-xs">{account.emailAddress}</span>,
    },
    {
      key: 'provider',
      header: t('collector.accounts.column.provider'),
      cell: (account) => providerLabel(presets, account.providerPreset),
    },
    {
      key: 'imap',
      header: t('collector.accounts.column.imap'),
      hideOnMobile: true,
      cell: (account) => (
        <span className="flex items-center gap-1.5 font-mono text-xs">
          {account.imapHost}:{account.imapPort}
          <Badge tone={account.imapSecure ? 'success' : 'warning'} mono>
            {account.imapSecure ? 'TLS' : 'PLAIN'}
          </Badge>
        </span>
      ),
    },
    {
      key: 'monitoring',
      header: t('collector.accounts.column.monitoring'),
      cell: (account) => (
        <div className="flex flex-col items-start gap-0.5">
          <MonitoringBadge
            status={
              !account.enabled
                ? 'disabled'
                : stale
                  ? 'unavailable'
                  : (monitoring[account.id] ?? 'waiting')
            }
          />
          <span className="text-[11px] text-fg-muted tabular-nums">
            {t('collector.accounts.folderCount', { count: account.folders.length })}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('collector.accounts.column.status'),
      mobileBadge: true,
      cell: (account) => (
        <Switch
          checked={account.enabled}
          disabled={busyId === account.id}
          aria-label={t('collector.accounts.enableToggle', { name: account.name })}
          onCheckedChange={(checked) => {
            void handleToggleEnabled(account, checked);
          }}
        />
      ),
    },
    {
      key: 'lastPoll',
      header: t('collector.accounts.column.lastPoll'),
      cell: (account) => (
        <div className="flex flex-col gap-0.5">
          {isPollLogStatus(account.lastPollStatus) ? (
            <Badge tone={pollStatusTone(account.lastPollStatus)} dot>
              {t(`collector.logs.pollStatus.${account.lastPollStatus}`)}
            </Badge>
          ) : (
            <span className="text-xs text-fg-muted">{t('collector.accounts.lastPollNever')}</span>
          )}
          {account.lastPolledAt ? (
            <span className="font-mono text-[11px] text-fg-muted tabular-nums">
              {formatTimestamp(account.lastPolledAt, locale)}
            </span>
          ) : null}
          {account.lastPollStatus === 'error' && account.lastError ? (
            <span className="max-w-40 truncate text-[11px] text-danger" title={account.lastError}>
              {localizedImapError(t, account.lastErrorCode, account.lastError)}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: t('collector.accounts.column.actions'),
      isAction: true,
      cell: (account) => (
        <div className="flex items-center justify-end gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.edit')}
            title={t('common.action.edit')}
            onClick={() => {
              setEditingAccount(account);
              setDrawerOpen(true);
            }}
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('collector.accounts.pollNow')}
            title={t('collector.accounts.pollNow')}
            loading={busyId === account.id}
            onClick={() => {
              void handlePoll(account);
            }}
          >
            <Play className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('collector.accounts.resetCursors')}
            title={t('collector.accounts.resetCursors')}
            onClick={() => setResettingAccount(account)}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            title={t('common.action.delete')}
            onClick={() => setDeletingAccount(account)}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      {header}

      {error && !loading ? (
        <EmptyState
          icon={<AlertTriangle className="size-4 text-danger" />}
          title={t('collector.accounts.loadFailed', { message: error })}
          action={
            <Button
              variant="secondary"
              leadingIcon={<RefreshCw className="size-3.5" />}
              onClick={() => {
                void load();
              }}
            >
              {t('common.action.retry')}
            </Button>
          }
        />
      ) : loading ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <ResponsiveTable
          columns={columns}
          rows={accounts}
          getRowKey={(account) => account.id}
          caption={t('collector.accounts.title')}
          emptyTitle={t('collector.accounts.empty')}
          emptyDescription={t('collector.accounts.emptyHint')}
          emptyAction={
            <Button
              size="sm"
              leadingIcon={<Plus className="size-3.5" />}
              disabled={presets.length === 0}
              onClick={() => {
                setEditingAccount(null);
                setDrawerOpen(true);
              }}
            >
              {t('collector.accounts.add')}
            </Button>
          }
          mobileStatusKey="status"
        />
      )}

      <AccountDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        editingAccount={editingAccount}
        presets={presets}
        globalProxyUrl={globalProxyUrl}
        onSaved={reloadAccounts}
      />

      <ConfirmDialog
        open={deletingAccount !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingAccount(null);
        }}
        title={t('collector.accounts.deleteTitle')}
        description={t('collector.accounts.deleteDesc', {
          name: deletingAccount?.name ?? '',
        })}
        confirmLabel={t('common.action.delete')}
        variant="danger"
        loading={deleting}
        onConfirm={handleDelete}
      />

      <ConfirmDialog
        open={resettingAccount !== null}
        onOpenChange={(open) => {
          if (!open) setResettingAccount(null);
        }}
        title={t('collector.accounts.resetCursorsTitle')}
        description={t('collector.accounts.resetCursorsDesc', {
          name: resettingAccount?.name ?? '',
        })}
        confirmLabel={t('collector.accounts.resetCursors')}
        loading={resetting}
        onConfirm={handleResetCursors}
      />
    </div>
  );
}
