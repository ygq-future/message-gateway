import { errorMessage } from '../../shared/error-message';
import type { ProviderAccount, PushErrorDiagnostic } from '@mg/shared/contracts';
import { proxyModeOf as providerProxyModeOf } from '@mg/shared/proxy';
import { api } from '../../api';
import { useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Badge, Button, ConfirmDialog, EmptyState, Switch, cn, useI18n, useToast } from '@mg/ui';
import { Bot, Link2, Pencil, Send, Settings2, ShieldCheck, Trash2 } from 'lucide-react';
import { DiagnosticBanner } from '../chat/DiagnosticBanner';
import { TARGET_TYPE_KEYS } from '../routing/model';
import { useConfirmAction } from '../../shared/use-confirm-action';
import { useKeyedAction } from '../../shared/use-keyed-action';

export interface BotDestinationsPanelProps {
  providers: ProviderAccount[];
  destinations: ChannelAliasSummary[];
  loading: boolean;
  busyDestIds: ReadonlySet<string>;
  testingDestIds: ReadonlySet<string>;
  onRefresh: () => Promise<void>;
  onEditProvider: (account: ProviderAccount) => void;
  onBindProvider: (account: ProviderAccount) => void;
  onAddDestination: () => void;
  onToggleDestEnabled: (dest: ChannelAliasSummary, enabled: boolean) => Promise<void>;
  onTestDest: (dest: ChannelAliasSummary) => Promise<void>;
  onRenameDest: (dest: ChannelAliasSummary) => void;
  onDeleteDest: (dest: ChannelAliasSummary) => void;
}

function destMatchesProvider(dest: ChannelAliasSummary, provider: ProviderAccount): boolean {
  const first = dest.targets?.[0];
  if (!first) return false;
  if (first.providerAccountId) {
    return first.providerAccountId === provider.id;
  }
  return first.providerType === provider.providerType && first.accountName === provider.name;
}

export function BotDestinationsPanel({
  providers,
  destinations,
  loading,
  busyDestIds,
  testingDestIds,
  onRefresh,
  onEditProvider,
  onBindProvider,
  onAddDestination,
  onToggleDestEnabled,
  onTestDest,
  onRenameDest,
  onDeleteDest,
}: BotDestinationsPanelProps) {
  const { t } = useI18n();
  const toast = useToast();

  const verifyAction = useKeyedAction<string>();
  const toggleProviderAction = useKeyedAction<string>();
  const [lastDiagnostic, setLastDiagnostic] = useState<PushErrorDiagnostic | null>(null);
  const deleteAccountConfirm = useConfirmAction<ProviderAccount>({
    closeOnError: true,
    onConfirm: async (account) => {
      await api.chat.deleteProvider(account.id);
      await onRefresh();
      toast.notify({ tone: 'success', title: t('gateway.providers.deletedToast') });
    },
    onError: (err) => {
      const msg = errorMessage(err);
      toast.notify({ tone: 'error', title: t('gateway.error.requestFailed', { message: msg }) });
      return msg;
    },
  });
  const deletingAccount = deleteAccountConfirm.target;
  const deleting = deleteAccountConfirm.busy;
  const setDeletingAccount = deleteAccountConfirm.request;

  const handleToggleProvider = async (acc: ProviderAccount, enabled: boolean) => {
    if (enabled === acc.enabled) return;
    await toggleProviderAction.run(acc.id, async () => {
      try {
        await api.chat.updateProvider(acc.id, { enabled });
        await onRefresh();
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('gateway.error.requestFailed', {
            message: errorMessage(err),
          }),
        });
      }
    });
  };

  const handleVerifyAccount = async (acc: ProviderAccount) => {
    await verifyAction.run(acc.id, async () => {
      setLastDiagnostic(null);
      try {
        const res = await api.chat.verifySavedProvider(acc.id);
        if (res.ok && res.result) {
          toast.notify({
            tone: 'success',
            title: t('gateway.providers.verifySuccess', { latencyMs: res.result.latencyMs }),
            description:
              res.result.providerType === 'qq_official'
                ? t('gateway.providers.verifyIdentityQq', {
                    id: res.result.identity.id ?? '—',
                    ttl: res.result.identity.tokenExpiresInSec ?? 0,
                  })
                : t('gateway.providers.verifyIdentityTg', {
                    name: res.result.identity.name ?? 'Bot',
                    username: res.result.identity.username ?? 'unknown',
                    id: res.result.identity.id ?? '—',
                  }),
          });
        } else if (res.diagnostic) {
          setLastDiagnostic(res.diagnostic);
        }
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('gateway.error.requestFailed', {
            message: errorMessage(err),
          }),
        });
      }
    });
  };

  const renderStatusBadge = (row: ChannelAliasSummary) => {
    const status = !row.enabled ? 'disabled' : (row.status ?? 'active');
    const tone =
      status === 'active'
        ? 'success'
        : status === 'empty'
          ? 'warning'
          : status === 'invalid'
            ? 'danger'
            : 'neutral';
    return (
      <Badge tone={tone} dot>
        {t(`hub.dest.status.${status}`)}
      </Badge>
    );
  };

  const renderDestinationRow = (row: ChannelAliasSummary) => {
    const first = row.targets?.[0];
    const targetTypeLabel = first ? t(TARGET_TYPE_KEYS[first.targetType]) : '';
    const targetMeta = first
      ? first.label && first.label !== row.displayName
        ? `${targetTypeLabel} · ${first.label} (${first.targetId})`
        : `${targetTypeLabel} · ${first.targetId}`
      : '—';
    return (
      <div
        key={row.id ?? row.alias}
        className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-subtle/35"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13px] font-medium text-fg">{row.displayName}</span>
              {renderStatusBadge(row)}
            </div>
            <span
              className="truncate font-mono text-[11px] text-fg-muted tabular-nums"
              title={targetMeta}
            >
              {targetMeta}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span title={t('hub.dest.location.toggleLabel')} className="inline-flex">
            <Switch
              checked={row.enabled}
              disabled={Boolean(row.id && busyDestIds.has(row.id))}
              onCheckedChange={(checked) => {
                void onToggleDestEnabled(row, checked);
              }}
              aria-label={`${t('hub.dest.location.toggleLabel')} · ${row.displayName}`}
            />
          </span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${t('hub.dest.action.test')} · ${row.displayName}`}
            title={t('hub.dest.action.test')}
            loading={Boolean(row.id && testingDestIds.has(row.id))}
            leadingIcon={<Send className="size-3.5" />}
            onClick={() => {
              void onTestDest(row);
            }}
          />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${t('hub.dest.action.rename')} · ${row.displayName}`}
            title={t('hub.dest.action.rename')}
            onClick={() => onRenameDest(row)}
          >
            <Pencil className="size-3.5 text-fg-muted" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={`${t('hub.dest.action.delete')} · ${row.displayName}`}
            title={t('hub.dest.action.delete')}
            onClick={() => onDeleteDest(row)}
          >
            <Trash2 className="size-3.5 text-danger" />
          </Button>
        </div>
      </div>
    );
  };

  const matchedIds = new Set<string>();
  const groups = providers.map((provider) => {
    const bound = destinations.filter((dest) => {
      if (!destMatchesProvider(dest, provider)) return false;
      matchedIds.add(dest.id ?? dest.alias);
      return true;
    });
    return { provider, bound };
  });
  const orphanDestinations = destinations.filter((dest) => !matchedIds.has(dest.id ?? dest.alias));

  const renderProxyBadge = (account: ProviderAccount) => {
    const mode = providerProxyModeOf(account);
    if (mode === 'direct') {
      return <Badge tone="warning">{t('gateway.providers.proxyDirect')}</Badge>;
    }
    if (mode === 'custom') {
      return (
        <Badge tone="info" mono>
          {account.proxyUrl ?? t('gateway.providers.proxyCustom')}
        </Badge>
      );
    }
    return <Badge tone="neutral">{t('gateway.providers.proxyInherit')}</Badge>;
  };

  const cardCount = groups.length + (orphanDestinations.length > 0 ? 1 : 0);

  return (
    <div className="flex flex-col gap-3">
      {lastDiagnostic ? <DiagnosticBanner diagnostic={lastDiagnostic} /> : null}

      {!loading && providers.length === 0 && destinations.length === 0 ? (
        <EmptyState
          icon={<Bot className="size-4" />}
          title={t('hub.dest.emptyTitle')}
          description={t('hub.dest.emptyDesc')}
          action={
            <Button type="button" size="sm" variant="primary" onClick={onAddDestination}>
              {t('hub.dest.add')}
            </Button>
          }
        />
      ) : (
        <div
          className={cn('grid grid-cols-1 items-start gap-3', cardCount >= 2 && 'lg:grid-cols-2')}
        >
          {groups.map(({ provider, bound }) => (
            <section
              key={provider.id}
              className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface"
            >
              <div className="flex flex-col gap-2 border-b border-border/80 bg-subtle/35 px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Bot className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                    <span className="truncate text-sm font-semibold text-fg">{provider.name}</span>
                    <Badge tone="neutral">
                      {provider.providerType === 'qq_official' ? 'QQ' : 'TG'}
                    </Badge>
                    {provider.config.sandbox === true ? (
                      <Badge tone="warning">{t('gateway.providers.badge.sandbox')}</Badge>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {bound.length !== 1 || !provider.enabled ? (
                      <span title={t('hub.dest.bot.toggleLabel')} className="inline-flex">
                        <Switch
                          checked={provider.enabled}
                          disabled={toggleProviderAction.isPending(provider.id)}
                          aria-label={`${t('hub.dest.bot.toggleLabel')} · ${provider.name}`}
                          onCheckedChange={(checked) => {
                            void handleToggleProvider(provider, checked);
                          }}
                        />
                      </span>
                    ) : null}
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={t('hub.dest.bot.verify')}
                      aria-label={`${t('hub.dest.bot.verify')} · ${provider.name}`}
                      loading={verifyAction.isPending(provider.id)}
                      leadingIcon={<ShieldCheck className="size-3.5" />}
                      onClick={() => {
                        void handleVerifyAccount(provider);
                      }}
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={t('hub.dest.bot.edit')}
                      aria-label={`${t('hub.dest.bot.edit')} · ${provider.name}`}
                      onClick={() => onEditProvider(provider)}
                    >
                      <Settings2 className="size-3.5 text-fg-muted" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      title={t('common.action.delete')}
                      aria-label={`${t('common.action.delete')} · ${provider.name}`}
                      onClick={() => setDeletingAccount(provider)}
                    >
                      <Trash2 className="size-3.5 text-danger" />
                    </Button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {renderProxyBadge(provider)}
                    {provider.providerType === 'qq_official' &&
                    typeof provider.config.appId === 'string' ? (
                      <span className="truncate font-mono text-[11px] text-fg-muted tabular-nums">
                        AppID {provider.config.appId}
                      </span>
                    ) : null}
                    {provider.providerType === 'telegram' &&
                    typeof provider.config.botUserId === 'string' ? (
                      <span className="truncate font-mono text-[11px] text-fg-muted tabular-nums">
                        {t('gateway.providers.userId', { id: provider.config.botUserId })}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-xs"
                    leadingIcon={<Link2 className="size-3" />}
                    onClick={() => onBindProvider(provider)}
                  >
                    {t('hub.dest.bot.bindDestination')}
                  </Button>
                </div>
              </div>

              {bound.length > 0 ? (
                <div className="flex flex-col">
                  {bound.length > 1 ? (
                    <div className="flex items-center justify-between border-b border-border/50 bg-canvas/40 px-3.5 py-1">
                      <span className="font-mono text-[10px] font-medium text-fg-subtle tabular-nums">
                        {t('hub.dest.bot.boundCount', { count: bound.length })}
                      </span>
                    </div>
                  ) : null}
                  <div className="divide-y divide-border/70 border-l-2 border-border-strong/50">
                    {bound.map((dest) => renderDestinationRow(dest))}
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 px-3.5 py-3 text-xs text-fg-muted">
                  <span>{t('hub.dest.bot.noDestinations')}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onBindProvider(provider)}
                  >
                    {t('hub.dest.bot.bindDestination')}
                  </Button>
                </div>
              )}
            </section>
          ))}

          {orphanDestinations.length > 0 ? (
            <section className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface">
              <div className="border-b border-border/80 bg-subtle/30 px-3.5 py-2.5">
                <span className="text-xs font-semibold text-fg-muted">
                  {t('hub.dest.bot.unboundTitle')}
                </span>
              </div>
              <div className="divide-y divide-border/70">
                {orphanDestinations.map((dest) => renderDestinationRow(dest))}
              </div>
            </section>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deletingAccount)}
        onOpenChange={(open) => {
          if (!open) deleteAccountConfirm.cancel();
        }}
        title={t('gateway.providers.deleteAccount')}
        description={t('gateway.providers.deleteAccountConfirm', {
          name: deletingAccount?.name ?? '',
        })}
        variant="danger"
        loading={deleting}
        onConfirm={() => void deleteAccountConfirm.confirm()}
      />
    </div>
  );
}
