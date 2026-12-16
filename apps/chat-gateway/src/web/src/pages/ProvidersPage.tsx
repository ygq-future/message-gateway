import { useCallback, useEffect, useState } from 'react';
import type { PushProviderType } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  ResponsiveTable,
  Switch,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import {
  Bot,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { PROVIDER_SELECTION } from '../../../defaults';
import {
  gatewayApi,
  type ChannelAlias,
  type ProviderAccount,
  type PushErrorDiagnostic,
} from '../api';
import { BindingWizard } from '../components/BindingWizard';
import { DiagnosticBanner } from '../components/DiagnosticBanner';
import { ProviderAccountDrawer } from '../components/ProviderAccountDrawer';
import { providerProxyModeOf } from '../proxy';

export interface ProvidersPageProps {
  initialWizardRequest?: { account?: ProviderAccount; nonce: number } | null;
}

export function ProvidersPage({ initialWizardRequest }: ProvidersPageProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [channels, setChannels] = useState<ChannelAlias[]>([]);
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardType, setWizardType] = useState<PushProviderType>('qq_official');
  const [wizardAccount, setWizardAccount] = useState<ProviderAccount | undefined>(undefined);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<ProviderAccount | null>(null);
  const [drawerDefaultType, setDrawerDefaultType] = useState<PushProviderType>(
    PROVIDER_SELECTION.providerType,
  );

  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [lastDiagnostic, setLastDiagnostic] = useState<PushErrorDiagnostic | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<ProviderAccount | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAccounts = useCallback(async () => {
    const res = await gatewayApi.listProviders();
    setAccounts(res.accounts);
  }, []);

  const loadChannels = useCallback(async () => {
    const res = await gatewayApi.listChannels();
    setChannels(res.channels);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([gatewayApi.listProviders(), gatewayApi.listChannels(), gatewayApi.getSettings()])
      .then(([pRes, cRes, sRes]) => {
        if (!active) return;
        setAccounts(pRes.accounts);
        setChannels(cRes.channels);
        setGlobalProxyUrl(sRes.settings.defaultProxyUrl);
      })
      .catch((err: unknown) => {
        if (!active) return;
        toast.notify({
          tone: 'error',
          title: t('gateway.error.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t, toast]);

  useEffect(() => {
    if (!initialWizardRequest) return;
    const timer = window.setTimeout(() => {
      setWizardAccount(initialWizardRequest.account);
      setWizardType(initialWizardRequest.account?.providerType ?? PROVIDER_SELECTION.providerType);
      setWizardOpen(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialWizardRequest]);

  const handleToggleEnabled = async (acc: ProviderAccount, enabled: boolean) => {
    try {
      await gatewayApi.updateProvider(acc.id, { enabled });
      await loadAccounts();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  };

  const handleVerifyAccount = async (acc: ProviderAccount) => {
    setVerifyingId(acc.id);
    setLastDiagnostic(null);
    try {
      const res = await gatewayApi.verifySavedProvider(acc.id);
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
                }),
        });
      } else if (res.diagnostic) {
        setLastDiagnostic(res.diagnostic);
      }
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setVerifyingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingAccount) return;
    setDeleting(true);
    try {
      await gatewayApi.deleteProvider(deletingAccount.id);
      setDeletingAccount(null);
      await Promise.all([loadAccounts(), loadChannels()]);
      toast.notify({ tone: 'success', title: t('gateway.providers.deletedToast') });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setDeleting(false);
    }
  };

  if (wizardOpen) {
    return (
      <BindingWizard
        accounts={accounts}
        channels={channels}
        initialProviderType={wizardType}
        initialAccount={wizardAccount}
        globalProxyUrl={globalProxyUrl}
        onAccountsChanged={loadAccounts}
        onChannelsChanged={loadChannels}
        onClose={() => {
          setWizardOpen(false);
          setWizardAccount(undefined);
        }}
      />
    );
  }

  const qqCount = accounts.filter((a) => a.providerType === 'qq_official').length;
  const tgCount = accounts.filter((a) => a.providerType === 'telegram').length;

  const columns: TableColumn<ProviderAccount>[] = [
    {
      key: 'account',
      header: t('gateway.providers.col.account'),
      mobilePrimary: true,
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-fg">{row.name}</span>
          {row.providerType === 'qq_official' && typeof row.config.appId === 'string' ? (
            <span className="font-mono text-xs text-fg-muted">AppID {row.config.appId}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'type',
      header: t('gateway.providers.col.type'),
      mobileBadge: true,
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="accent">
            {row.providerType === 'qq_official'
              ? t('gateway.providers.type.qq_official')
              : t('gateway.providers.type.telegram')}
          </Badge>
          {row.config.sandbox === true ? (
            <Badge tone="warning">{t('gateway.providers.badge.sandbox')}</Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: 'endpoint',
      header: t('gateway.providers.col.endpoint'),
      hideOnMobile: true,
      cell: (row) => {
        const mode = providerProxyModeOf(row);
        if (mode === 'direct') {
          return <Badge tone="warning">{t('gateway.providers.proxyDirect')}</Badge>;
        }
        if (mode === 'custom') {
          return (
            <Badge tone="info" mono>
              {row.proxyUrl ?? t('gateway.providers.proxyCustom')}
            </Badge>
          );
        }
        return (
          <span className="text-xs text-fg-subtle">{t('gateway.providers.proxyInherit')}</span>
        );
      },
    },
    {
      key: 'bindings',
      header: t('gateway.providers.col.bindings'),
      align: 'right',
      mono: true,
      cell: (row) => row.bindingCount ?? 0,
    },
    {
      key: 'status',
      header: t('gateway.providers.col.status'),
      cell: (row) => (
        <Switch
          checked={row.enabled}
          aria-label={`${row.name} ${t('gateway.providers.col.status')}`}
          onCheckedChange={(checked) => {
            void handleToggleEnabled(row, checked);
          }}
        />
      ),
    },
    {
      key: 'actions',
      header: t('gateway.providers.col.actions'),
      isAction: true,
      align: 'right',
      cell: (row) => (
        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            loading={verifyingId === row.id}
            leadingIcon={<ShieldCheck className="size-3.5" />}
            onClick={() => {
              void handleVerifyAccount(row);
            }}
          >
            {t('gateway.providers.action.verify')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<Sparkles className="size-3.5" />}
            onClick={() => {
              setWizardAccount(row);
              setWizardType(row.providerType);
              setWizardOpen(true);
            }}
          >
            {t('gateway.providers.action.bind')}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`${t('common.action.edit')} ${row.name}`}
            onClick={() => {
              setEditingAccount(row);
              setDrawerDefaultType(row.providerType);
              setDrawerOpen(true);
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`${t('common.action.delete')} ${row.name}`}
            onClick={() => setDeletingAccount(row)}
          >
            <Trash2 className="size-3.5 text-danger" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('gateway.providers.title')}
        meta={
          <Badge tone="neutral" mono>
            {t('common.table.rowsCount', { count: accounts.length })}
          </Badge>
        }
        actions={
          <Button
            size="sm"
            variant="primary"
            leadingIcon={<Sparkles className="size-3.5" />}
            onClick={() => {
              setWizardAccount(undefined);
              setWizardType('qq_official');
              setWizardOpen(true);
            }}
          >
            {t('gateway.providers.startWizard')}
          </Button>
        }
        sticky
      />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <section className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-accent">
                <MessageSquare className="size-4" aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-0.5">
                <h2 className="text-sm font-semibold text-fg">
                  {t('gateway.providers.type.qq_official')}
                </h2>
                <span className="text-xs text-fg-muted">{t('gateway.providers.qqCardBadge')}</span>
              </div>
            </div>
            <Badge tone="neutral" mono>
              {qqCount}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              leadingIcon={<Sparkles className="size-3.5" />}
              onClick={() => {
                setWizardAccount(undefined);
                setWizardType('qq_official');
                setWizardOpen(true);
              }}
            >
              {t('gateway.providers.startWizard')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setEditingAccount(null);
                setDrawerDefaultType('qq_official');
                setDrawerOpen(true);
              }}
            >
              {t('gateway.providers.addAccount')}
            </Button>
          </div>
        </section>

        <section className="flex flex-col justify-between gap-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-accent">
                <Send className="size-4" aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-0.5">
                <h2 className="text-sm font-semibold text-fg">
                  {t('gateway.providers.type.telegram')}
                </h2>
                <span className="text-xs text-fg-muted">{t('gateway.providers.tgCardBadge')}</span>
              </div>
            </div>
            <Badge tone="neutral" mono>
              {tgCount}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              leadingIcon={<Sparkles className="size-3.5" />}
              onClick={() => {
                setWizardAccount(undefined);
                setWizardType('telegram');
                setWizardOpen(true);
              }}
            >
              {t('gateway.providers.startWizard')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setEditingAccount(null);
                setDrawerDefaultType('telegram');
                setDrawerOpen(true);
              }}
            >
              {t('gateway.providers.addAccount')}
            </Button>
          </div>
        </section>
      </div>

      {lastDiagnostic ? <DiagnosticBanner diagnostic={lastDiagnostic} /> : null}

      {accounts.length === 0 && !loading ? (
        <EmptyState
          icon={<Bot className="size-4" />}
          title={t('gateway.providers.emptyTitle')}
          description={t('gateway.providers.emptyDesc')}
          action={
            <Button
              variant="primary"
              leadingIcon={<Sparkles className="size-3.5" />}
              onClick={() => {
                setWizardAccount(undefined);
                setWizardType('qq_official');
                setWizardOpen(true);
              }}
            >
              {t('gateway.providers.startWizard')}
            </Button>
          }
        />
      ) : (
        <ResponsiveTable
          caption={t('gateway.providers.title')}
          columns={columns}
          rows={accounts}
          loading={loading}
          getRowKey={(row) => row.id}
          mobileStatusKey="status"
        />
      )}

      <ProviderAccountDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        editingAccount={editingAccount}
        defaultType={drawerDefaultType}
        globalProxyUrl={globalProxyUrl}
        onSaved={async () => {
          await loadAccounts();
          toast.notify({ tone: 'success', title: t('gateway.providers.savedToast') });
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingAccount)}
        onOpenChange={(open) => {
          if (!open) setDeletingAccount(null);
        }}
        title={t('gateway.providers.deleteAccount')}
        description={t('gateway.providers.deleteAccountConfirm', {
          name: deletingAccount?.name ?? '',
        })}
        variant="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
