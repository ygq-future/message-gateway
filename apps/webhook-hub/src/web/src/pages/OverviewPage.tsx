import { DEFAULT_PORTS } from '@mg/shared/defaults';
import { DEFAULT_OVERVIEW_HOURS } from '../../../defaults';
import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Skeleton,
  StatCard,
  Switch,
  useI18n,
  useToast,
} from '@mg/ui';
import {
  AlertTriangle,
  Bot,
  FileSearch,
  GitBranch,
  Globe,
  Inbox,
  Lock,
  RefreshCw,
  Shield,
  Webhook,
} from 'lucide-react';
import { hubApi, type OverviewResponse } from '../api';
import { useAiReadiness } from '../ai-readiness-context';

export interface OverviewPageProps {
  onNavigate: (
    section: 'sources' | 'destinations' | 'redaction' | 'ai' | 'routing' | 'audits' | 'settings',
  ) => void;
}

export function OverviewPage({ onNavigate }: OverviewPageProps) {
  const { t } = useI18n();
  const toast = useToast();
  const { canEnableMaster, refresh: refreshReadiness } = useAiReadiness();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [mailOnline, setMailOnline] = useState<boolean | null>(null);
  const [gatewayOnline, setGatewayOnline] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [publicPort, setPublicPort] = useState<number>(DEFAULT_PORTS.webhookHubPublic);
  const [adminPort, setAdminPort] = useState<number>(DEFAULT_PORTS.webhookHubAdmin);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overview, mailboxesRes, destRes] = await Promise.all([
        hubApi.getOverview(),
        hubApi.listMailboxes().catch(() => null),
        hubApi.listDestinations().catch(() => null),
      ]);
      setData(overview);
      setMailOnline(mailboxesRes ? mailboxesRes.paired && !mailboxesRes.stale : false);
      setGatewayOnline(destRes ? destRes.ok && !destRes.offline : false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void hubApi
      .getNetwork()
      .then((response) => {
        if (!active) return;
        setPublicPort(response.network.port);
        setAdminPort(response.network.adminPort);
      })
      .catch(() => {
        // The overview still renders with the default ingress port when settings are unavailable.
      });
    Promise.all([
      hubApi.getOverview(),
      hubApi.listMailboxes().catch(() => null),
      hubApi.listDestinations().catch(() => null),
    ])
      .then(([response, mailboxesRes, destRes]) => {
        if (!active) return;
        setData(response);
        setMailOnline(mailboxesRes ? mailboxesRes.paired && !mailboxesRes.stale : false);
        setGatewayOnline(destRes ? destRes.ok && !destRes.offline : false);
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

  const toggleAi = async (enabled: boolean) => {
    setSwitching(true);
    try {
      const response = await hubApi.updateAiSettings(enabled);
      setData((prev) => (prev ? { ...prev, aiMasterEnabled: response.enabled } : prev));
      await refreshReadiness();
      toast.notify({ tone: 'success', title: t('hub.overview.aiSwitchUpdated') });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSwitching(false);
    }
  };

  const header = (
    <PageHeader
      title={t('hub.overview.title')}
      meta={
        <>
          <Badge tone="success" dot>
            {t('common.status.ready')}
          </Badge>
          <Badge tone="neutral" mono>
            {t('hub.network.ports', { publicPort, adminPort })}
          </Badge>
        </>
      }
      actions={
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
      }
      sticky
    />
  );

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <EmptyState
          icon={<AlertTriangle className="size-4 text-danger" />}
          title={t('hub.overview.loadFailed', { message: error })}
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

  const audits = data?.audits;
  const counts = data?.counts;
  const mailQueueFailed = data?.mailQueue.failed ?? 0;
  const hours = data?.hours ?? DEFAULT_OVERVIEW_HOURS;

  return (
    <div className="flex flex-col gap-4">
      {header}
      <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-fg">{t('hub.overview.moduleHealthTitle')}</h2>
          <Button size="sm" variant="ghost" onClick={() => onNavigate('settings')}>
            {t('hub.nav.settings')}
          </Button>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-fg">{t('hub.overview.module.mail')}</span>
              <Badge tone={mailOnline ? 'success' : 'warning'} dot>
                {mailOnline ? t('hub.overview.module.online') : t('hub.overview.module.offline')}
              </Badge>
            </div>
            {mailOnline === false ? (
              <span className="text-[11px] text-fg-muted">
                {t('hub.overview.module.mailOfflineImpact')}
              </span>
            ) : null}
          </div>
          <div className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-fg">{t('hub.overview.module.gateway')}</span>
              <Badge tone={gatewayOnline ? 'success' : 'warning'} dot>
                {gatewayOnline ? t('hub.overview.module.online') : t('hub.overview.module.offline')}
              </Badge>
            </div>
            {gatewayOnline === false ? (
              <span className="text-[11px] text-fg-muted">
                {t('hub.overview.module.gatewayOfflineImpact')}
              </span>
            ) : null}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <StatCard
          label={t('hub.overview.kpi.ingress')}
          value={audits?.ingress ?? 0}
          mono
          icon={<Inbox className="size-4" />}
          footer={t('hub.overview.kpi.ingressFooter', { hours })}
        />
        <StatCard
          label={t('hub.overview.kpi.filtered')}
          value={audits?.filtered ?? 0}
          mono
          icon={<Shield className="size-4" />}
          footer={t('hub.overview.kpi.filteredFooter', {
            suppressed: audits?.suppressed ?? 0,
            dropped: audits?.dropped ?? 0,
          })}
        />
        <StatCard
          label={t('hub.overview.kpi.degraded')}
          value={audits?.degraded ?? 0}
          mono
          icon={<AlertTriangle className="size-4" />}
          badge={
            (audits?.degraded ?? 0) > 0 ? (
              <Badge tone="danger" dot>
                {t('hub.overview.kpi.degraded')}
              </Badge>
            ) : (
              <Badge tone="success" dot>
                {t('common.status.healthy')}
              </Badge>
            )
          }
          footer={t('hub.overview.kpi.degradedFooter', { unrouted: audits?.unrouted ?? 0 })}
        />
        <StatCard
          label={t('hub.overview.kpi.dispatched')}
          value={audits?.dispatched ?? 0}
          mono
          icon={<Webhook className="size-4" />}
          footer={t('hub.overview.kpi.dispatchedFooter')}
        />
      </div>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted">
            <Bot className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">{t('hub.overview.aiSwitchTitle')}</h2>
              <Badge tone={data?.aiMasterEnabled ? 'success' : 'neutral'} dot>
                {data?.aiMasterEnabled
                  ? t('hub.overview.aiSwitchOn')
                  : t('hub.overview.aiSwitchOff')}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-fg-muted">
              {data?.aiMasterEnabled
                ? t('hub.overview.aiSwitchOnHint')
                : t('hub.overview.aiSwitchOffHint')}
            </p>
          </div>
        </div>
        <Switch
          checked={data?.aiMasterEnabled ?? false}
          disabled={switching || (!data?.aiMasterEnabled && !canEnableMaster)}
          onCheckedChange={(checked) => {
            void toggleAi(checked);
          }}
          aria-label={t('hub.overview.aiMasterSwitch')}
        />
      </section>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-semibold text-fg">{t('hub.overview.privacyFirewall')}</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <div className="flex items-center gap-2">
                <Globe className="size-4 text-fg-muted" aria-hidden="true" />
                <span className="text-xs font-medium text-fg">{t('hub.overview.publicPort')}</span>
              </div>
              <Badge tone="info" mono>
                :{publicPort}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <div className="flex items-center gap-2">
                <Lock className="size-4 text-fg-muted" aria-hidden="true" />
                <span className="text-xs font-medium text-fg">{t('hub.overview.adminPort')}</span>
              </div>
              <Badge tone="neutral" mono>
                :{adminPort}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <div className="flex items-center gap-2">
                <Shield className="size-4 text-fg-muted" aria-hidden="true" />
                <span className="text-xs font-medium text-fg">
                  {t('hub.overview.privacyFirewall')}
                </span>
              </div>
              <Badge tone="success" mono>
                HMAC-SHA256
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <span className="text-xs font-medium text-fg">{t('hub.overview.retention')}</span>
              <Badge tone="neutral" mono>
                {t('hub.overview.retentionValue', {
                  days: data?.settings.auditRetentionDays ?? 30,
                })}
              </Badge>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
            <span className="truncate">{t('hub.overview.gatewayTarget')}</span>
            <code className="truncate font-mono text-fg">
              {data?.settings.gatewayBaseUrl ?? '—'}
            </code>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">{t('hub.overview.mailQueueTitle')}</h2>
            <Badge tone={mailQueueFailed > 0 ? 'danger' : 'neutral'} dot>
              {t('hub.overview.mailQueueFailed')} {mailQueueFailed}
            </Badge>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <span className="text-xs text-fg-muted">{t('hub.overview.mailQueueQueued')}</span>
              <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                {data?.mailQueue.queued ?? 0}
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <span className="text-xs text-fg-muted">{t('hub.overview.mailQueueProcessing')}</span>
              <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                {data?.mailQueue.processing ?? 0}
              </span>
            </div>
            <div className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2">
              <span className="text-xs text-fg-muted">{t('hub.overview.mailQueueCallbacks')}</span>
              <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                {data?.mailQueue.callbacksPending ?? 0}
              </span>
            </div>
          </div>
          <p className="text-xs text-fg-muted">{t('hub.overview.mailQueueDesc')}</p>
          <p className="text-xs text-fg-muted">{t('hub.overview.mailQueueFooter')}</p>
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-sm font-semibold text-fg">{t('hub.overview.inventoryTitle')}</h2>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onNavigate('sources')}
              className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2 text-left transition-colors hover:bg-subtle"
            >
              <span className="text-xs text-fg-muted">{t('hub.overview.inventorySources')}</span>
              <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                {t('hub.overview.inventorySourcesValue', {
                  enabled: counts?.sourcesEnabled ?? 0,
                  total: counts?.sources ?? 0,
                })}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('redaction')}
              className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2 text-left transition-colors hover:bg-subtle"
            >
              <span className="text-xs text-fg-muted">{t('hub.overview.inventoryRedaction')}</span>
              <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                {t('hub.overview.inventoryRedactionValue', { count: counts?.redactionRules ?? 0 })}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('ai')}
              className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2 text-left transition-colors hover:bg-subtle"
            >
              <span className="text-xs text-fg-muted">{t('hub.overview.inventoryProviders')}</span>
              <span className="font-mono text-sm font-semibold text-fg tabular-nums">
                {t('hub.overview.inventoryProvidersValue', { count: counts?.aiProviders ?? 0 })}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('routing')}
              className="flex flex-col gap-1 rounded-md border border-border bg-canvas/40 px-3 py-2 text-left transition-colors hover:bg-subtle"
            >
              <span className="text-xs text-fg-muted">{t('hub.overview.inventoryRouting')}</span>
              <span className="flex items-center gap-1 font-mono text-sm font-semibold text-fg tabular-nums">
                <GitBranch className="size-3.5 text-fg-muted" aria-hidden="true" />
                {t('hub.overview.inventoryRoutingValue', { count: counts?.routingRules ?? 0 })}
              </span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<FileSearch className="size-3.5" />}
              onClick={() => onNavigate('audits')}
            >
              {t('hub.nav.audits')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onNavigate('settings')}>
              {t('hub.nav.settings')}
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
