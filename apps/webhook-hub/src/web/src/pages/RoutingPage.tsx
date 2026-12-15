import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  useI18n,
  useToast,
} from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Pencil,
  Plus,
  RefreshCw,
  Route,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { hubApi, type InternalMailbox, type RoutingPushLocale, type RoutingRule } from '../api';
import { RoutingRuleDrawer } from '../components/RoutingRuleDrawer';
import {
  channelSyncNotice,
  countUpgradableRules,
  summarizeRoutingRule,
} from '../components/routing/model';

const PUSH_LOCALE_OPTIONS: ReadonlyArray<{ value: RoutingPushLocale; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
];

export function RuleCard({
  rule,
  index,
  total,
  channels,
  mailboxes,
  busy,
  onToggle,
  onMove,
  onEdit,
  onDelete,
}: {
  rule: RoutingRule;
  index: number;
  total: number;
  channels: ReadonlyArray<ChannelAliasSummary>;
  mailboxes: ReadonlyArray<InternalMailbox>;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onMove: (direction: -1 | 1) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const summary = summarizeRoutingRule(rule, { t, channels, mailboxes });

  return (
    <li
      className={`flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-3 transition-colors ${
        rule.enabled ? '' : 'opacity-70'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-subtle font-mono text-[11px] text-fg-muted tabular-nums">
            {index + 1}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-fg">{rule.name}</p>
            <p className="truncate text-[11px] text-fg-muted">{summary.extras.join(' · ')}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Switch
            checked={rule.enabled}
            disabled={busy}
            onCheckedChange={onToggle}
            aria-label={`${rule.name} ${t('hub.routing.field.enabled')}`}
          />
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-[10px] font-medium tracking-wide text-fg-subtle uppercase">
            {t('hub.routing.card.messages')}
          </dt>
          <dd className="text-xs break-words text-fg">{summary.messages}</dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-[10px] font-medium tracking-wide text-fg-subtle uppercase">
            {t('hub.routing.card.how')}
          </dt>
          <dd>
            <Badge tone={rule.mode === 'direct' ? 'neutral' : 'accent'}>{summary.mode}</Badge>
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-[10px] font-medium tracking-wide text-fg-subtle uppercase">
            {t('hub.routing.card.format')}
          </dt>
          <dd>
            <Badge tone="neutral">{summary.format}</Badge>
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-[10px] font-medium tracking-wide text-fg-subtle uppercase">
            {t('hub.routing.card.destination')}
          </dt>
          <dd className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent" mono>
                {summary.destination}
              </Badge>
              {summary.upgradable ? (
                <Badge tone="warning">{t('hub.routing.card.legacyTemplate')}</Badge>
              ) : null}
            </div>
            {summary.targets.length > 0 ? (
              <ul
                className="flex flex-col gap-0.5 text-[11px] text-fg-muted"
                aria-label={t('hub.routing.card.targets')}
              >
                {summary.targets.map((target) => (
                  <li key={target} className="truncate">
                    {target}
                  </li>
                ))}
              </ul>
            ) : null}
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/70 pt-2">
        <div className="flex items-center gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            disabled={index === 0}
            aria-label={t('hub.routing.moveUp')}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            disabled={index === total - 1}
            aria-label={t('hub.routing.moveDown')}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="size-3.5" />
          </Button>
          <span className="ml-1 font-mono text-[11px] text-fg-subtle tabular-nums">
            {t('hub.routing.field.priorityShort')} {rule.priority}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Pencil className="size-3.5" />}
            onClick={onEdit}
          >
            {t('common.action.edit')}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>
    </li>
  );
}

export function RoutingPage() {
  const { t } = useI18n();
  const toast = useToast();
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [channels, setChannels] = useState<ChannelAliasSummary[]>([]);
  const [mailboxes, setMailboxes] = useState<InternalMailbox[]>([]);
  const [gatewayPaired, setGatewayPaired] = useState(false);
  const [stale, setStale] = useState(false);
  const [syncError, setSyncError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [pushLocale, setPushLocale] = useState<RoutingPushLocale>('zh-CN');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<RoutingRule | null>(null);
  const [deleting, setDeleting] = useState<RoutingRule | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [upgradeConfirm, setUpgradeConfirm] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      hubApi.listRoutingRules(),
      // A channel sync failure must not blank the page: it becomes an explicit, retryable notice.
      hubApi.listGatewayChannels().catch((err: unknown) => ({
        ok: true as const,
        channels: [],
        fetchedAt: null,
        stale: true,
        error: err instanceof Error ? err.message : String(err),
      })),
      hubApi.listMailboxes(),
      hubApi.getSettings().catch(() => null),
      hubApi.getRoutingPushLocale().catch(() => null),
    ])
      .then(([list, sync, mailboxDiscovery, settings, pushCopy]) => {
        if (!active) return;
        setRules(list.rules);
        setChannels(sync.channels);
        setStale(sync.stale);
        setSyncError(sync.stale ? sync.error : undefined);
        setMailboxes(mailboxDiscovery.mailboxes);
        setGatewayPaired(settings?.gatewayPaired ?? false);
        if (pushCopy) setPushLocale(pushCopy.pushLocale);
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
      setSyncError(sync.stale ? sync.error : undefined);
      const notice = channelSyncNotice(sync, t);
      toast.notify({
        tone: notice.tone === 'danger' ? 'error' : notice.tone,
        title: notice.message,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setStale(true);
      setSyncError(message);
      toast.notify({
        tone: 'error',
        title: t('hub.routing.syncError', { message }),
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

  const upgradeDefaults = async () => {
    setUpgrading(true);
    try {
      const response = await hubApi.upgradeDefaultRoutingTemplates();
      setRules(response.rules);
      setUpgradeConfirm(false);
      toast.notify({
        tone: response.upgraded > 0 ? 'success' : 'info',
        title:
          response.upgraded > 0
            ? t('hub.routing.upgradeDefaultsDone', { count: response.upgraded })
            : t('hub.routing.upgradeDefaultsNone'),
      });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.routing.upgradeDefaultsFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setUpgrading(false);
    }
  };

  const changePushLocale = async (next: RoutingPushLocale) => {
    const previous = pushLocale;
    setPushLocale(next);
    try {
      const response = await hubApi.updateRoutingPushLocale(next);
      setPushLocale(response.pushLocale);
      toast.notify({ tone: 'success', title: t('hub.routing.pushLocale.saved') });
    } catch (err) {
      setPushLocale(previous);
      toast.notify({
        tone: 'error',
        title: t('hub.routing.pushLocale.failed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  };

  const upgradable = countUpgradableRules(rules);
  const channelNotice = channelSyncNotice({ channels, stale, error: syncError }, t);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('hub.routing.title')}
        meta={
          <>
            <Badge tone="neutral" mono>
              {t('hub.routing.ruleCount', { count: rules.length })}
            </Badge>
            <Badge tone={channelNotice.tone} dot>
              {channelNotice.message}
            </Badge>
          </>
        }
        actions={
          <>
            {upgradable > 0 ? (
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<Sparkles className="size-3.5" />}
                loading={upgrading}
                onClick={() => setUpgradeConfirm(true)}
              >
                {t('hub.routing.upgradeDefaults')}
              </Button>
            ) : null}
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

      <p className="flex items-center gap-1.5 text-xs text-fg-muted">
        <Route className="size-3.5 shrink-0" aria-hidden="true" />
        {t('hub.routing.subtitle')}
      </p>

      {channelNotice.retry ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning"
        >
          <span className="min-w-0 flex-1">{channelNotice.message}</span>
          <span className="flex items-center gap-2">
            <span className="text-[11px] text-fg-muted">{t('hub.routing.syncRetryHint')}</span>
            <Button
              size="sm"
              variant="outline"
              loading={syncing}
              leadingIcon={<RefreshCw className="size-3.5" />}
              onClick={() => {
                void syncChannels();
              }}
            >
              {t('hub.routing.syncRetry')}
            </Button>
          </span>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-36 w-full rounded-lg" />
          ))}
        </div>
      ) : rules.length === 0 ? (
        <EmptyState
          icon={<Route className="size-4" aria-hidden="true" />}
          title={t('hub.routing.emptyTitle')}
          description={t('hub.routing.emptyDesc')}
          action={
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
        />
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t('hub.routing.title')}>
          {rules.map((rule, index) => (
            <RuleCard
              key={rule.id}
              rule={rule}
              index={index}
              total={rules.length}
              channels={channels}
              mailboxes={mailboxes}
              busy={busyId === rule.id}
              onToggle={(enabled) => {
                void toggleRule(rule, enabled);
              }}
              onMove={(direction) => {
                void moveRule(index, direction);
              }}
              onEdit={() => {
                setEditing(rule);
                setDrawerOpen(true);
              }}
              onDelete={() => setDeleting(rule)}
            />
          ))}
        </ul>
      )}

      <details className="group rounded-md border border-border bg-subtle/40">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
          {t('hub.routing.pushLocale.title')}
          <ChevronDown
            className="size-3.5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="flex flex-col gap-1.5 border-t border-border p-3">
          <span className="text-xs font-medium text-fg">{t('hub.routing.pushLocale.label')}</span>
          <Select
            value={pushLocale}
            options={PUSH_LOCALE_OPTIONS}
            onValueChange={(value) => {
              void changePushLocale(value);
            }}
            aria-label={t('hub.routing.pushLocale.label')}
            className="w-40"
          />
          <p className="text-[11px] text-fg-muted">{t('hub.routing.pushLocale.hint')}</p>
        </div>
      </details>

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

      <ConfirmDialog
        open={upgradeConfirm}
        onOpenChange={setUpgradeConfirm}
        title={t('hub.routing.upgradeDefaultsTitle')}
        description={t('hub.routing.upgradeDefaultsConfirm', { count: upgradable })}
        loading={upgrading}
        onConfirm={upgradeDefaults}
      />
    </div>
  );
}
