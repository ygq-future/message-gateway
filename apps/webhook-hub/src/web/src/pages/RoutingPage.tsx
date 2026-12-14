import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  ConfirmDialog,
  PageHeader,
  ResponsiveTable,
  Switch,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { ChevronDown, ChevronUp, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  hubApi,
  type AiFailureFallback,
  type AiPipelinePolicy,
  type InternalMailbox,
  type RoutingRule,
} from '../api';
import { RoutingRuleDrawer } from '../components/RoutingRuleDrawer';

export function RoutingPage() {
  const { t } = useI18n();
  const toast = useToast();
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [channels, setChannels] = useState<ChannelAliasSummary[]>([]);
  const [mailboxes, setMailboxes] = useState<InternalMailbox[]>([]);
  const [gatewayPaired, setGatewayPaired] = useState(false);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<RoutingRule | null>(null);
  const [deleting, setDeleting] = useState<RoutingRule | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      hubApi.listRoutingRules(),
      hubApi.listGatewayChannels(),
      hubApi.listMailboxes(),
      hubApi.getSettings().catch(() => null),
    ])
      .then(([list, sync, mailboxDiscovery, settings]) => {
        if (!active) return;
        setRules(list.rules);
        setChannels(sync.channels);
        setStale(sync.stale);
        setMailboxes(mailboxDiscovery.mailboxes);
        setGatewayPaired(settings?.gatewayPaired ?? false);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.routing.loadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const syncChannels = async () => {
    setSyncing(true);
    try {
      const sync = await hubApi.listGatewayChannels(true);
      setChannels(sync.channels);
      setStale(sync.stale);
      if (sync.stale) {
        toast.notify({ tone: 'warning', title: t('hub.routing.syncStale') });
      } else {
        toast.notify({
          tone: 'success',
          title: t('hub.routing.syncOk', { count: sync.channels.length }),
        });
      }
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.routing.syncError', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setSyncing(false);
    }
  };

  const toggleRule = async (rule: RoutingRule, enabled: boolean) => {
    setBusyId(rule.id);
    try {
      const response = await hubApi.updateRoutingRule(rule.id, { enabled });
      setRules((prev) => prev.map((row) => (row.id === rule.id ? response.rule : row)));
      toast.notify({ tone: 'success', title: t('hub.routing.toggleToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const moveRule = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    const current = next[index];
    const swapped = next[target];
    if (!current || !swapped) return;
    next[index] = swapped;
    next[target] = current;
    const previous = rules;
    setRules(next);
    try {
      const response = await hubApi.reorderRoutingRules(next.map((rule) => rule.id));
      setRules(response.rules);
    } catch (err) {
      setRules(previous);
      toast.notify({
        tone: 'error',
        title: t('hub.routing.reorderFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await hubApi.deleteRoutingRule(deleting.id);
      setRules((prev) => prev.filter((row) => row.id !== deleting.id));
      toast.notify({ tone: 'success', title: t('hub.routing.deletedToast') });
      setDeleting(null);
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setDeleteBusy(false);
    }
  };

  const policyLabel: Record<AiPipelinePolicy, string> = {
    inherit: t('hub.routing.aiPolicy.inherit'),
    force_on: t('hub.routing.aiPolicy.force_on'),
    skip_fast_path: t('hub.routing.aiPolicy.skip_fast_path'),
  };
  const fallbackLabel: Record<AiFailureFallback, string> = {
    forward_original: t('hub.routing.fallback.forward_original'),
    drop: t('hub.routing.fallback.drop'),
  };

  const columns: TableColumn<RoutingRule>[] = [
    {
      key: 'priority',
      header: t('hub.routing.col.priority'),
      mono: true,
      cell: (rule) => {
        const index = rules.findIndex((row) => row.id === rule.id);
        return (
          <div className="flex items-center gap-0.5">
            <Button
              size="icon"
              variant="ghost"
              disabled={index <= 0}
              aria-label={t('hub.routing.moveUp')}
              onClick={() => {
                void moveRule(index, -1);
              }}
            >
              <ChevronUp className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              disabled={index === rules.length - 1}
              aria-label={t('hub.routing.moveDown')}
              onClick={() => {
                void moveRule(index, 1);
              }}
            >
              <ChevronDown className="size-3.5" />
            </Button>
            <span className="w-8 text-right tabular-nums">{rule.priority}</span>
          </div>
        );
      },
    },
    {
      key: 'name',
      header: t('hub.routing.col.name'),
      mobilePrimary: true,
      cell: (rule) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[13px] font-medium text-fg">{rule.name}</span>
          <span className="truncate font-mono text-[11px] text-fg-muted">
            {rule.stopOnMatch ? t('hub.routing.field.stopOnMatch') : rule.aiPolicy}
          </span>
        </div>
      ),
    },
    {
      key: 'conditions',
      header: t('hub.routing.col.conditions'),
      cell: (rule) => {
        const count = Object.keys(rule.conditions).length;
        return (
          <Badge tone={count > 0 ? 'neutral' : 'accent'} mono>
            {count > 0
              ? t('hub.routing.conditions.count', { count })
              : t('hub.routing.conditions.none')}
          </Badge>
        );
      },
    },
    {
      key: 'channel',
      header: t('hub.routing.col.channel'),
      cell: (rule) => (
        <Badge tone="accent" mono>
          {rule.targetChannelAlias}
        </Badge>
      ),
    },
    {
      key: 'aiPolicy',
      header: t('hub.routing.col.aiPolicy'),
      hideOnMobile: true,
      cell: (rule) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-fg">{policyLabel[rule.aiPolicy]}</span>
          <span className="text-[11px] text-fg-muted">{fallbackLabel[rule.aiFailureFallback]}</span>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('hub.routing.col.status'),
      cell: (rule) => (
        <Switch
          checked={rule.enabled}
          disabled={busyId === rule.id}
          onCheckedChange={(checked) => {
            void toggleRule(rule, checked);
          }}
          aria-label={`${rule.name} ${t('hub.routing.field.enabled')}`}
        />
      ),
    },
    {
      key: 'actions',
      header: t('hub.routing.col.actions'),
      isAction: true,
      cell: (rule) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.edit')}
            onClick={() => {
              setEditing(rule);
              setDrawerOpen(true);
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            onClick={() => setDeleting(rule)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('hub.routing.title')}
        meta={
          <>
            <Badge tone="neutral" mono>
              {t('hub.routing.ruleCount', { count: rules.length })}
            </Badge>
            <Badge tone={stale ? 'warning' : 'success'} dot>
              {stale
                ? t('hub.routing.syncStale')
                : t('hub.routing.syncOk', { count: channels.length })}
            </Badge>
          </>
        }
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={syncing}
              onClick={() => {
                void syncChannels();
              }}
            >
              {syncing ? t('hub.routing.syncing') : t('hub.routing.sync')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setEditing(null);
                setDrawerOpen(true);
              }}
            >
              {t('hub.routing.add')}
            </Button>
          </>
        }
        sticky
      />

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <ResponsiveTable
        columns={columns}
        rows={rules}
        getRowKey={(rule) => rule.id}
        caption={t('hub.routing.title')}
        loading={loading}
        emptyTitle={t('hub.routing.emptyTitle')}
        emptyDescription={t('hub.routing.emptyDesc')}
        emptyAction={
          <Button
            variant="primary"
            leadingIcon={<Plus className="size-3.5" />}
            onClick={() => {
              setEditing(null);
              setDrawerOpen(true);
            }}
          >
            {t('hub.routing.add')}
          </Button>
        }
        mobileStatusKey="status"
      />

      {drawerOpen ? (
        <RoutingRuleDrawer
          key={editing?.id ?? 'new'}
          open={drawerOpen}
          rule={editing}
          channels={channels}
          mailboxes={mailboxes}
          gatewayPaired={gatewayPaired}
          onOpenChange={setDrawerOpen}
          onSaved={(saved) => {
            setRules((prev) => {
              const index = prev.findIndex((row) => row.id === saved.id);
              if (index === -1) return [...prev, saved];
              return prev.map((row) => (row.id === saved.id ? saved : row));
            });
            setDrawerOpen(false);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t('common.action.delete')}
        description={t('hub.routing.deleteConfirm', { name: deleting?.name ?? '' })}
        variant="danger"
        loading={deleteBusy}
        onConfirm={handleDelete}
      />
    </div>
  );
}
