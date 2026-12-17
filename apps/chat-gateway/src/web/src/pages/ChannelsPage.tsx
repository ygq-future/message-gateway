import { useCallback, useEffect, useState } from 'react';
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
import { Hash, Link2, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import {
  gatewayApi,
  type ChannelAlias,
  type ChannelBinding,
  type ProviderAccount,
  type PushErrorDiagnostic,
} from '../api';
import { ChannelAliasDrawer, ChannelBindingDrawer } from '../components/ChannelDrawers';
import { DiagnosticBanner } from '../components/DiagnosticBanner';

export function ChannelsPage() {
  const { t } = useI18n();
  const toast = useToast();

  const [channels, setChannels] = useState<ChannelAlias[]>([]);
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [loading, setLoading] = useState(true);

  const [aliasDrawerOpen, setAliasDrawerOpen] = useState(false);
  const [editingAlias, setEditingAlias] = useState<ChannelAlias | null>(null);
  const [deletingAlias, setDeletingAlias] = useState<ChannelAlias | null>(null);

  const [bindingDrawerOpen, setBindingDrawerOpen] = useState(false);
  const [bindingParentChannel, setBindingParentChannel] = useState<ChannelAlias | null>(null);
  const [editingBinding, setEditingBinding] = useState<ChannelBinding | null>(null);
  const [deletingBinding, setDeletingBinding] = useState<ChannelBinding | null>(null);

  const [testingBindingId, setTestingBindingId] = useState<string | null>(null);
  const [testDiagnostic, setTestDiagnostic] = useState<PushErrorDiagnostic | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(async () => {
    const [cRes, pRes] = await Promise.all([gatewayApi.listChannels(), gatewayApi.listProviders()]);
    setChannels(cRes.channels);
    setAccounts(pRes.accounts);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([gatewayApi.listChannels(), gatewayApi.listProviders()])
      .then(([cRes, pRes]) => {
        if (!active) return;
        setChannels(cRes.channels);
        setAccounts(pRes.accounts);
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

  const handleToggleAlias = async (ch: ChannelAlias, enabled: boolean) => {
    try {
      await gatewayApi.updateChannel(ch.id, { enabled });
      await loadAll();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  };

  const handleDeleteAlias = async () => {
    if (!deletingAlias) return;
    setDeleting(true);
    try {
      await gatewayApi.deleteChannel(deletingAlias.id);
      setDeletingAlias(null);
      await loadAll();
      toast.notify({ tone: 'success', title: t('gateway.channels.deletedToast') });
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

  const handleToggleBinding = async (binding: ChannelBinding, enabled: boolean) => {
    try {
      await gatewayApi.updateBinding(binding.id, { enabled });
      await loadAll();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  };

  const handleDeleteBinding = async () => {
    if (!deletingBinding) return;
    setDeleting(true);
    try {
      await gatewayApi.deleteBinding(deletingBinding.id);
      setDeletingBinding(null);
      await loadAll();
      toast.notify({ tone: 'success', title: t('gateway.channels.bindingDeletedToast') });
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

  const handleQuickTestPush = async (binding: ChannelBinding) => {
    setTestingBindingId(binding.id);
    setTestDiagnostic(null);
    try {
      const res = await gatewayApi.testPush(binding.providerAccountId, {
        targetType: binding.targetType,
        targetId: binding.targetId,
      });
      if (res.ok) {
        toast.notify({
          tone: 'success',
          title: t('gateway.wizard.testPushSuccess', { latencyMs: res.latencyMs }),
          description: binding.targetLabel ?? binding.targetId,
        });
      } else if (res.diagnostic) {
        setTestDiagnostic(res.diagnostic);
      }
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setTestingBindingId(null);
    }
  };

  const buildBindingColumns = (channel: ChannelAlias): TableColumn<ChannelBinding>[] => [
    {
      key: 'provider',
      header: t('gateway.channels.col.provider'),
      mobilePrimary: true,
      cell: (row) => (
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-fg">{row.providerAccountName}</span>
          <Badge tone="accent">{row.providerType === 'qq_official' ? 'QQ' : 'TG'}</Badge>
        </div>
      ),
    },
    {
      key: 'targetType',
      header: t('gateway.channels.col.targetType'),
      mobileBadge: true,
      cell: (row) => {
        const isGroup = row.targetType === 'group' || row.chatKind === 'group';
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral" mono>
              {row.targetType}
            </Badge>
            <Badge tone={isGroup ? 'warning' : 'neutral'}>
              {isGroup ? t('gateway.channels.kind.group') : t('gateway.channels.kind.personal')}
            </Badge>
            {!row.providerAccountEnabled ? (
              <Badge tone="danger">{t('gateway.channels.status.invalid')}</Badge>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'targetId',
      header: t('gateway.channels.col.targetId'),
      mono: true,
      cell: (row) => <span className="break-all">{row.targetId}</span>,
    },
    {
      key: 'label',
      header: t('gateway.channels.col.label'),
      cell: (row) => row.targetLabel ?? <span className="text-fg-subtle">—</span>,
    },
    {
      key: 'status',
      header: t('gateway.channels.col.status'),
      cell: (row) => (
        <Switch
          checked={row.enabled}
          aria-label={`${row.targetLabel ?? row.targetId} ${t('gateway.channels.col.status')}`}
          onCheckedChange={(checked) => {
            void handleToggleBinding(row, checked);
          }}
        />
      ),
    },
    {
      key: 'actions',
      header: t('gateway.channels.col.actions'),
      isAction: true,
      align: 'right',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            loading={testingBindingId === row.id}
            leadingIcon={<Send className="size-3.5" />}
            onClick={() => {
              void handleQuickTestPush(row);
            }}
          >
            {t('common.action.test')}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`${t('common.action.edit')} ${row.targetId}`}
            onClick={() => {
              setBindingParentChannel(channel);
              setEditingBinding(row);
              setBindingDrawerOpen(true);
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={`${t('common.action.delete')} ${row.targetId}`}
            onClick={() => setDeletingBinding(row)}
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
        title={t('gateway.channels.title')}
        meta={
          <Badge tone="neutral" mono>
            {t('common.table.rowsCount', { count: channels.length })}
          </Badge>
        }
        actions={
          <Button
            size="sm"
            variant="primary"
            leadingIcon={<Plus className="size-3.5" />}
            onClick={() => {
              setEditingAlias(null);
              setAliasDrawerOpen(true);
            }}
          >
            {t('gateway.channels.createAlias')}
          </Button>
        }
        sticky
      />

      {testDiagnostic ? <DiagnosticBanner diagnostic={testDiagnostic} /> : null}

      {!loading && channels.length === 0 ? (
        <EmptyState
          icon={<Hash className="size-4" />}
          title={t('gateway.channels.emptyTitle')}
          description={t('gateway.channels.emptyDesc')}
          action={
            <Button
              variant="primary"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setEditingAlias(null);
                setAliasDrawerOpen(true);
              }}
            >
              {t('gateway.channels.createAlias')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-4">
          {channels.map((channel) => {
            const bindingColumns = buildBindingColumns(channel);
            return (
              <section
                key={channel.id}
                className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4"
              >
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 md:grid-cols-[minmax(0,1fr)_auto_auto_auto] md:gap-x-3">
                  <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-fg">{channel.displayName}</h2>
                      <Badge tone="neutral" mono>
                        {channel.alias}
                      </Badge>
                      {channel.chatKind === 'group' ||
                      channel.bindings.some(
                        (b) => b.targetType === 'group' || b.chatKind === 'group',
                      ) ? (
                        <Badge tone="warning">{t('gateway.channels.kind.group')}</Badge>
                      ) : null}
                      {channel.bindingCount === 0 && channel.kind !== 'group' ? (
                        <Badge tone="warning">{t('gateway.channels.status.empty')}</Badge>
                      ) : channel.activeBindingCount === 0 && channel.kind !== 'group' ? (
                        <Badge tone="danger">{t('gateway.channels.status.invalid')}</Badge>
                      ) : null}
                      <Badge tone={channel.activeBindingCount > 0 ? 'success' : 'neutral'} mono>
                        {t('gateway.channels.bindingsCount', {
                          active: channel.activeBindingCount,
                          total: channel.bindingCount,
                        })}
                      </Badge>
                    </div>
                    {channel.description ? (
                      <p className="text-xs text-fg-muted">{channel.description}</p>
                    ) : null}
                  </div>

                  <Switch
                    className="col-start-2 row-start-1 justify-self-end"
                    checked={channel.enabled}
                    aria-label={`${channel.alias} ${t('gateway.channels.field.enabled')}`}
                    onCheckedChange={(checked) => {
                      void handleToggleAlias(channel, checked);
                    }}
                  />

                  <Button
                    className="col-start-1 row-start-2 justify-self-start md:col-start-3 md:row-start-1"
                    size="sm"
                    variant="outline"
                    disabled={accounts.length === 0}
                    leadingIcon={<Link2 className="size-3.5" />}
                    onClick={() => {
                      setBindingParentChannel(channel);
                      setEditingBinding(null);
                      setBindingDrawerOpen(true);
                    }}
                  >
                    {t('gateway.channels.addBinding')}
                  </Button>
                  <div className="col-start-2 row-start-2 flex items-center gap-1 justify-self-end md:col-start-4 md:row-start-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`${t('common.action.edit')} ${channel.alias}`}
                      onClick={() => {
                        setEditingAlias(channel);
                        setAliasDrawerOpen(true);
                      }}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`${t('common.action.delete')} ${channel.alias}`}
                      onClick={() => setDeletingAlias(channel)}
                    >
                      <Trash2 className="size-3.5 text-danger" />
                    </Button>
                  </div>
                </div>

                {channel.bindings.length > 0 ? (
                  <ResponsiveTable
                    caption={`${channel.displayName} (${channel.alias})`}
                    columns={bindingColumns}
                    rows={channel.bindings}
                    getRowKey={(row) => row.id}
                    mobileStatusKey="status"
                  />
                ) : (
                  <div className="rounded-md border border-border/80 bg-canvas/50 px-3 py-3 text-xs text-fg-muted">
                    {t('gateway.channels.noBindings')}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <ChannelAliasDrawer
        open={aliasDrawerOpen}
        onOpenChange={setAliasDrawerOpen}
        editingAlias={editingAlias}
        onSaved={async () => {
          await loadAll();
          toast.notify({ tone: 'success', title: t('gateway.channels.savedToast') });
        }}
      />

      <ChannelBindingDrawer
        open={bindingDrawerOpen}
        onOpenChange={setBindingDrawerOpen}
        channel={bindingParentChannel}
        editingBinding={editingBinding}
        accounts={accounts}
        onSaved={async () => {
          await loadAll();
          toast.notify({ tone: 'success', title: t('gateway.channels.bindingSavedToast') });
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingAlias)}
        onOpenChange={(open) => {
          if (!open) setDeletingAlias(null);
        }}
        title={t('gateway.channels.deleteAlias')}
        description={t('gateway.channels.deleteAliasConfirm', {
          alias: deletingAlias?.alias ?? '',
        })}
        variant="danger"
        loading={deleting}
        onConfirm={handleDeleteAlias}
      />

      <ConfirmDialog
        open={Boolean(deletingBinding)}
        onOpenChange={(open) => {
          if (!open) setDeletingBinding(null);
        }}
        title={t('gateway.channels.deleteBinding')}
        description={t('gateway.channels.deleteBindingConfirm', {
          target: deletingBinding?.targetLabel ?? deletingBinding?.targetId ?? '',
        })}
        variant="danger"
        loading={deleting}
        onConfirm={handleDeleteBinding}
      />
    </div>
  );
}
