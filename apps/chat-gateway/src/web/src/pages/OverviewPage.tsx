import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  PageHeader,
  Skeleton,
  StatCard,
  useI18n,
  type BadgeTone,
} from '@mg/ui';
import { AlertTriangle, ArrowRight, Bot, Gauge, RefreshCw, Send, Sparkles } from 'lucide-react';
import { QUOTA_DEFAULTS } from '../../../defaults';
import { gatewayApi, type OverviewResponse, type ProviderAccount } from '../api';
import { providerProxyModeOf } from '../proxy';

export interface OverviewPageProps {
  onNavigate: (section: 'providers' | 'channels' | 'deliveries' | 'settings') => void;
  onStartWizard: (account?: ProviderAccount) => void;
  onSummaryChange?: (deadLetterCount: number) => void;
}

export function OverviewPage({ onNavigate, onStartWizard, onSummaryChange }: OverviewPageProps) {
  const { t } = useI18n();
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await gatewayApi.getOverview();
      setData(res);
      onSummaryChange?.(res.deliveries.deadLetter);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onSummaryChange]);

  useEffect(() => {
    let active = true;
    gatewayApi
      .getOverview()
      .then((res) => {
        if (!active) return;
        setData(res);
        setError(null);
        onSummaryChange?.(res.deliveries.deadLetter);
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
  }, [onSummaryChange]);

  const header = (
    <PageHeader
      title={t('gateway.overview.title')}
      meta={
        <>
          <Badge tone="success" dot>
            {t('common.status.ready')}
          </Badge>
          <Badge tone="neutral" mono>
            {typeof window === 'undefined' ? t('gateway.service.port') : window.location.host}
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
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <EmptyState
          icon={<AlertTriangle className="size-4 text-danger" />}
          title={t('gateway.error.loadFailed', { message: error })}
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

  const overview = data;
  const maxQuota = overview?.quotas[0] ?? null;

  return (
    <div className="flex flex-col gap-4">
      {header}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <StatCard
          label={t('gateway.overview.deliveredToday')}
          value={overview?.deliveries.deliveredToday ?? 0}
          mono
          icon={<Send className="size-4" />}
          footer={t('gateway.overview.deliveredTotalMeta', {
            count: overview?.deliveries.totalDelivered ?? 0,
          })}
        />
        <StatCard
          label={t('gateway.overview.retrying')}
          value={overview?.deliveries.retrying ?? 0}
          mono
          icon={<RefreshCw className="size-4" />}
          badge={
            (overview?.deliveries.retrying ?? 0) > 0 ? (
              <Badge tone="warning" dot>
                {t('gateway.deliveries.status.retrying')}
              </Badge>
            ) : undefined
          }
          action={
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('gateway.overview.viewDeliveries')}
              trailingIcon={<ArrowRight className="size-3" />}
              onClick={() => onNavigate('deliveries')}
            >
              <span className="hidden sm:inline">{t('gateway.overview.viewDeliveries')}</span>
            </Button>
          }
        />
        <StatCard
          label={t('gateway.overview.deadLetter')}
          value={overview?.deliveries.deadLetter ?? 0}
          mono
          icon={<AlertTriangle className="size-4" />}
          badge={
            (overview?.deliveries.deadLetter ?? 0) > 0 ? (
              <Badge tone="danger" dot>
                {t('gateway.deliveries.status.dead_letter')}
              </Badge>
            ) : (
              <Badge tone="success" dot>
                {t('common.status.healthy')}
              </Badge>
            )
          }
          action={
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('gateway.overview.viewDeliveries')}
              trailingIcon={<ArrowRight className="size-3" />}
              onClick={() => onNavigate('deliveries')}
            >
              <span className="hidden sm:inline">{t('gateway.overview.viewDeliveries')}</span>
            </Button>
          }
        />
        <StatCard
          label={t('gateway.overview.activeProviders')}
          value={`${overview?.providers.enabled ?? 0} / ${overview?.providers.total ?? 0}`}
          mono
          icon={<Bot className="size-4" />}
          footer={t('gateway.overview.activeBindingsMeta', {
            active: overview?.channels.activeBindings ?? 0,
            total: overview?.channels.totalBindings ?? 0,
          })}
          action={
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('gateway.overview.manageProviders')}
              trailingIcon={<ArrowRight className="size-3" />}
              onClick={() => onNavigate('providers')}
            >
              <span className="hidden sm:inline">{t('gateway.overview.manageProviders')}</span>
            </Button>
          }
        />
      </div>

      {/* QQ Official Bot Daily Quota Progress Bars */}
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="size-4 text-fg-muted" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-fg">{t('gateway.overview.quotaTitle')}</h2>
          </div>
          <div className="flex items-center gap-2">
            {overview ? (
              <Badge tone="neutral" mono>
                {t('gateway.overview.quotaDate', { date: overview.date })}
              </Badge>
            ) : null}
            {maxQuota ? (
              <Badge tone={maxQuota.warningTriggered ? 'warning' : 'success'} mono>
                {t('gateway.overview.quotaUsage', {
                  used: maxQuota.sentCount,
                  limit: maxQuota.dailyLimit,
                })}
              </Badge>
            ) : null}
          </div>
        </div>

        {overview && overview.quotas.length > 0 ? (
          <div className="flex flex-col gap-3">
            {overview.quotas.map((q) => {
              const ratio =
                q.dailyLimit > 0 ? Math.min(100, (q.sentCount / q.dailyLimit) * 100) : 0;
              const isReached = q.sentCount >= q.dailyLimit;
              const tone: BadgeTone = isReached
                ? 'danger'
                : q.warningTriggered
                  ? 'warning'
                  : 'success';
              const barColor = isReached
                ? 'bg-danger'
                : q.warningTriggered
                  ? 'bg-warning'
                  : 'bg-accent';
              const targetDisplay = q.targetLabel ? `${q.targetLabel} (${q.targetId})` : q.targetId;

              return (
                <div
                  key={q.id}
                  className="flex flex-col gap-1.5 rounded-md border border-border bg-canvas/50 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-medium text-fg">{q.providerAccountName}</span>
                      <Badge tone="neutral" mono>
                        {q.targetType}
                      </Badge>
                      <span className="truncate font-mono text-fg-muted">{targetDisplay}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={tone} dot>
                        {isReached
                          ? t('gateway.overview.quotaReached')
                          : q.warningTriggered
                            ? t('gateway.overview.quotaWarning')
                            : t('gateway.overview.quotaNormal')}
                      </Badge>
                      <span className="font-mono font-medium text-fg tabular-nums">
                        {t('gateway.overview.quotaUsage', {
                          used: q.sentCount,
                          limit: q.dailyLimit,
                        })}
                      </span>
                    </div>
                  </div>

                  <div
                    role="progressbar"
                    aria-label={`${q.providerAccountName} ${targetDisplay}`}
                    aria-valuemin={0}
                    aria-valuemax={q.dailyLimit}
                    aria-valuenow={q.sentCount}
                    className="h-2 w-full overflow-hidden rounded-full bg-subtle"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${barColor}`}
                      style={{ width: `${ratio}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-md border border-border/80 bg-canvas/50 px-3.5 py-4 text-xs text-fg-muted">
            {t('gateway.overview.quotaEmpty', {
              limit: overview?.settings.qqDailyQuotaLimit ?? QUOTA_DEFAULTS.qqDailyLimit,
              threshold:
                overview?.settings.qqDailyQuotaWarningThreshold ??
                QUOTA_DEFAULTS.qqWarningThreshold,
            })}
          </div>
        )}
      </section>

      {/* Provider Health Summary */}
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-fg">
            {t('gateway.overview.providerHealthTitle')}
          </h2>
          <Button
            size="sm"
            variant="primary"
            leadingIcon={<Sparkles className="size-3.5" />}
            onClick={() => onStartWizard()}
          >
            {t('gateway.overview.providerHealthAction')}
          </Button>
        </div>

        {overview && overview.providers.accounts.length > 0 ? (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {overview.providers.accounts.map((acc) => (
              <div
                key={acc.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-canvas/50 px-3.5 py-3"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-fg">{acc.name}</span>
                    <Badge tone={acc.enabled ? 'success' : 'neutral'} dot>
                      {acc.enabled ? t('common.status.enabled') : t('common.status.disabled')}
                    </Badge>
                    <Badge tone="accent">
                      {acc.providerType === 'qq_official'
                        ? t('gateway.providers.type.qq_official')
                        : t('gateway.providers.type.telegram')}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                    <span className="font-mono tabular-nums">
                      {t('gateway.providers.col.bindings')}: {acc.bindingCount ?? 0}
                    </span>
                    {providerProxyModeOf(acc) === 'custom' ? (
                      <Badge tone="info">{t('gateway.providers.badge.proxy')}</Badge>
                    ) : providerProxyModeOf(acc) === 'direct' ? (
                      <Badge tone="warning">{t('gateway.providers.badge.direct')}</Badge>
                    ) : null}
                  </div>
                </div>
                <Button size="sm" variant="outline" onClick={() => onStartWizard(acc)}>
                  {t('gateway.providers.action.bind')}
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<Bot className="size-4" />}
            title={t('gateway.overview.providerHealthEmpty')}
            action={
              <Button
                variant="primary"
                leadingIcon={<Sparkles className="size-3.5" />}
                onClick={() => onStartWizard()}
              >
                {t('gateway.overview.providerHealthAction')}
              </Button>
            }
          />
        )}
      </section>
    </div>
  );
}
