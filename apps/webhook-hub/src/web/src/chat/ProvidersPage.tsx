import { useCallback, useEffect, useState } from 'react';
import type { PushProviderType } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ResponsiveTable,
  Switch,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import { Bot, Pencil, Plus, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { PROVIDER_SELECTION } from './defaults';
import { gatewayApi, type ProviderAccount, type PushErrorDiagnostic } from './api';
import { DiagnosticBanner } from './components/DiagnosticBanner';
import { ProviderAccountDrawer } from './components/ProviderAccountDrawer';
import { providerProxyModeOf } from './proxy';

export interface ProvidersPanelProps {
  onChanged?: () => Promise<void>;
  onBindProvider?: (account?: ProviderAccount) => void;
}

export function ProvidersPanel({ onBindProvider, onChanged }: ProvidersPanelProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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
    await onChanged?.();
  }, [onChanged]);

  useEffect(() => {
    let active = true;
    Promise.all([gatewayApi.listProviders(), gatewayApi.getSettings()])
      .then(([pRes, sRes]) => {
        if (!active) return;
        setAccounts(pRes.accounts);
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
      await loadAccounts();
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
          {row.providerType === 'telegram' && typeof row.config.botUserId === 'string' ? (
            <span className="font-mono text-xs text-fg-muted">
              {t('gateway.providers.userId', { id: row.config.botUserId })}
            </span>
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
            onClick={() => onBindProvider?.(row)}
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
            <Pencil className="size-3.5 text-accent" />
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
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(['telegram', 'qq_official'] as const).map((platform) => (
          <Button
            key={platform}
            size="sm"
            variant="outline"
            leadingIcon={<Plus className="size-3.5" />}
            onClick={() => {
              setEditingAccount(null);
              setDrawerDefaultType(platform);
              setDrawerOpen(true);
            }}
          >
            {t(`gateway.providers.type.${platform}`)}
          </Button>
        ))}
      </div>
      {lastDiagnostic ? <DiagnosticBanner diagnostic={lastDiagnostic} /> : null}

      {accounts.length === 0 && !loading ? (
        <EmptyState
          icon={<Bot className="size-4" />}
          title={t('gateway.providers.emptyTitle')}
          description={t('gateway.providers.emptyDesc')}
          className="mg-enter"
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
