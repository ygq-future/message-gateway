import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Skeleton,
  StatCard,
  useI18n,
  useToast,
} from '@mg/ui';
import { Activity, AlertTriangle, Clock, Inbox, Mail, Play, RefreshCw } from 'lucide-react';
import {
  collectorApi,
  formatTimestamp,
  type CollectorOverview,
  type CollectorSettings,
  type MailAccount,
} from '../api';
import { localizedImapError, pollStatusTone } from '../presentation';

export interface OverviewPageProps {
  onNavigate: (section: 'accounts' | 'logs' | 'settings') => void;
}

export function OverviewPage({ onNavigate }: OverviewPageProps) {
  const { locale, t } = useI18n();
  const toast = useToast();

  const [overview, setOverview] = useState<CollectorOverview | null>(null);
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [settings, setSettings] = useState<CollectorSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, accountsRes, settingsRes] = await Promise.all([
        collectorApi.getOverview(),
        collectorApi.listAccounts(),
        collectorApi.getSettings(),
      ]);
      setOverview(overviewRes.overview);
      setAccounts(accountsRes.accounts);
      setSettings(settingsRes.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      collectorApi.getOverview(),
      collectorApi.listAccounts(),
      collectorApi.getSettings(),
    ])
      .then(([overviewRes, accountsRes, settingsRes]) => {
        if (!active) return;
        setOverview(overviewRes.overview);
        setAccounts(accountsRes.accounts);
        setSettings(settingsRes.settings);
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

  const pollNow = async () => {
    const enabled = accounts.filter((account) => account.enabled);
    if (enabled.length === 0) {
      toast.notify({ tone: 'warning', title: t('collector.overview.noEnabledAccounts') });
      return;
    }
    setPolling(true);
    try {
      const results = await Promise.allSettled(
        enabled.map((account) => collectorApi.pollAccount(account.id)),
      );
      let succeeded = 0;
      let failed = 0;
      let emitted = 0;
      for (const result of results) {
        if (result.status === 'fulfilled') {
          succeeded += 1;
          emitted += result.value.result.emittedCount;
        } else {
          failed += 1;
        }
      }
      if (failed > 0) {
        toast.notify({
          tone: 'warning',
          title: t('collector.overview.pollPartial', { failed }),
        });
      } else {
        toast.notify({
          tone: 'success',
          title: t('collector.overview.pollDone', { accounts: succeeded, emitted }),
        });
      }
      await load();
    } finally {
      setPolling(false);
    }
  };

  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
  const lastPoll = overview?.lastPoll ?? null;

  const header = (
    <PageHeader
      title={t('collector.overview.title')}
      meta={
        <>
          <Badge tone="success" dot>
            {t('common.status.ready')}
          </Badge>
          <Badge tone="neutral" mono>
            {typeof window === 'undefined' ? t('collector.service.port') : window.location.host}
          </Badge>
        </>
      }
      actions={
        <>
          <Button
            size="sm"
            leadingIcon={<Play className="size-3.5" />}
            loading={polling}
            onClick={() => {
              void pollNow();
            }}
          >
            {polling ? t('collector.overview.polling') : t('collector.overview.pollNow')}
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

  if (loading && !overview) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );
  }

  if (error && !overview) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <EmptyState
          icon={<AlertTriangle className="size-4 text-danger" />}
          title={t('collector.overview.loadFailed', { message: error })}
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
      </div>
    );
  }

  const activeAccounts = overview?.accounts.enabled ?? 0;
  const totalAccounts = overview?.accounts.total ?? 0;
  const pending = overview?.outbox.pending ?? 0;
  const failed = overview?.outbox.failed ?? 0;
  const tokenReady = settings?.internalApiTokenConfigured ?? false;

  return (
    <div className="flex flex-col gap-4">
      {header}

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <StatCard
          label={t('collector.overview.activeAccounts')}
          value={activeAccounts}
          mono
          icon={<Mail className="size-4" />}
          footer={t('collector.overview.activeFooter', {
            enabled: activeAccounts,
            total: totalAccounts,
          })}
        />
        <StatCard
          label={t('collector.overview.collected24h')}
          value={overview?.collected24h ?? 0}
          mono
          icon={<Clock className="size-4" />}
          footer={t('collector.overview.collectedFooter')}
        />
        <StatCard
          label={t('collector.overview.outboxPending')}
          value={pending}
          mono
          icon={<Inbox className="size-4" />}
          badge={
            failed > 0 ? (
              <Badge tone="danger" dot>
                {failed}
              </Badge>
            ) : pending > 0 ? (
              <Badge tone="warning" dot>
                {pending}
              </Badge>
            ) : (
              <Badge tone="success" dot>
                {t('common.status.healthy')}
              </Badge>
            )
          }
          footer={t('collector.overview.outboxFooter', { pending, failed })}
        />
        <StatCard
          label={t('collector.overview.hubStatus')}
          value={
            tokenReady
              ? t('collector.overview.hubConfigured')
              : t('collector.overview.hubTokenMissing')
          }
          icon={<Activity className="size-4" />}
          badge={
            <Badge tone={tokenReady ? 'success' : 'warning'} dot>
              {t('collector.overview.hubTokenLabel')}
            </Badge>
          }
          footer={<span className="truncate">{settings?.hubBaseUrl ?? '—'}</span>}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">{t('collector.overview.lastPoll')}</h2>
            {lastPoll ? (
              <Badge tone={pollStatusTone(lastPoll.status)} dot>
                {t(`collector.logs.pollStatus.${lastPoll.status}`)}
              </Badge>
            ) : null}
          </div>
          {lastPoll ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-fg-muted">
                  {t('collector.overview.lastPollAccount')}
                </span>
                <span className="truncate text-xs font-medium text-fg">
                  {accountNames.get(lastPoll.accountId) ?? lastPoll.accountId}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-fg-muted">
                  {t('collector.overview.lastPollFolder')}
                </span>
                <span className="truncate font-mono text-xs text-fg">{lastPoll.folder}</span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-fg-muted">
                  {t('collector.overview.lastPollFetched')}
                </span>
                <span className="font-mono text-xs text-fg tabular-nums">
                  {lastPoll.fetchedCount}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-fg-muted">
                  {t('collector.overview.lastPollEmitted')}
                </span>
                <span className="font-mono text-xs text-fg tabular-nums">
                  {lastPoll.emittedCount}
                </span>
              </div>
              <div className="col-span-2 flex flex-col gap-0.5 sm:col-span-4">
                <span className="text-[11px] text-fg-muted">
                  {t('collector.overview.lastPollStatus')}
                </span>
                <span className="text-xs text-fg">
                  {formatTimestamp(lastPoll.finishedAt, locale)}
                  {lastPoll.error ? (
                    <span className="mt-1 block text-danger">
                      {localizedImapError(t, lastPoll.errorCode, lastPoll.error)}
                    </span>
                  ) : null}
                </span>
              </div>
            </div>
          ) : (
            <p className="text-xs text-fg-muted">{t('collector.overview.lastPollEmpty')}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onNavigate('accounts');
              }}
            >
              {t('collector.overview.viewAccounts')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onNavigate('logs');
              }}
            >
              {t('collector.overview.viewLogs')}
            </Button>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-semibold text-fg">{t('collector.overview.outboxTitle')}</h2>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['pending', t('collector.overview.outboxPendingLabel')],
                ['processing', t('collector.overview.outboxProcessingLabel')],
                ['delivered', t('collector.overview.outboxDeliveredLabel')],
                ['failed', t('collector.overview.outboxFailedLabel')],
              ] as const
            ).map(([key, label]) => (
              <div
                key={key}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas/40 px-3 py-2"
              >
                <span className="text-xs text-fg-muted">{label}</span>
                <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                  {overview?.outbox[key] ?? 0}
                </span>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-1.5 border-t border-border/70 pt-3">
            <span className="text-xs font-medium text-fg">{t('collector.overview.hubTitle')}</span>
            <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
              <span>{t('collector.overview.hubTargetLabel')}</span>
              <code className="truncate font-mono text-fg">{settings?.hubBaseUrl ?? '—'}</code>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
              <span>{t('collector.overview.hubTokenLabel')}</span>
              <Badge tone={tokenReady ? 'success' : 'warning'}>
                {settings?.hasCustomInternalToken
                  ? t('collector.overview.hubTokenCustom')
                  : t('collector.overview.hubTokenRuntime')}
              </Badge>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
