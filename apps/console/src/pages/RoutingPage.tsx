import type {
  AdminSource,
  InternalMailbox,
  RoutingPushLocale,
  RoutingRule,
} from '@mg/shared/contracts';
import { api } from '../api';
import {
  buildRoutingPageUrl,
  groupRulesBySource,
  parseRoutingDeepLink,
  type RoutingDeepLink,
} from '../features/routing/selection';
import { RuleCard } from '../features/routing/RuleCard';
import { useEffect, useRef, useState } from 'react';
import {
  DrawerPresence,
  AutoHeight,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Select,
  Skeleton,
  useI18n,
  useToast,
} from '@mg/ui';
import { type ChannelAliasSummary } from '@mg/shared/contracts';
import { Plus, RefreshCw, Route, Sparkles } from 'lucide-react';
import { ListPresence } from '@mg/ui';
import { AiDisabledNotice } from '../features/ai/ai-readiness';
import { useAiReadiness } from '../features/ai/ai-readiness-context';
import { RoutingRuleDrawer } from '../features/routing/RoutingRuleDrawer';
import { channelSyncNotice, countUpgradableRules } from '../features/routing/model';

const PUSH_LOCALE_OPTIONS: ReadonlyArray<{ value: RoutingPushLocale; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
];

async function loadRoutingPage(refresh: boolean) {
  const [list, sync, mailboxDiscovery, sourceList, pushCopy] = await Promise.all([
    api.routing.listRules(),
    api.chat.listDestinations(),
    api.routing.listMailboxes(refresh),
    api.sources.list(),
    api.routing.getPushLocale(),
  ]);
  return { list, sync, mailboxDiscovery, sourceList, pushCopy };
}

function readRoutingDeepLink(): RoutingDeepLink | null {
  if (typeof window === 'undefined') return null;
  return parseRoutingDeepLink(window.location.search);
}

function clearRoutingDeepLinkFromUrl(): void {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  const current = `${pathname}${search}${hash}`;
  const next = buildRoutingPageUrl(pathname, search, hash);
  if (next !== current) window.history.replaceState(window.history.state, '', next);
}

export function RoutingPage() {
  const { t } = useI18n();
  const toast = useToast();
  const { status: aiStatus, ready: aiReady, readiness } = useAiReadiness();
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [channels, setChannels] = useState<ChannelAliasSummary[]>([]);
  const [mailboxes, setMailboxes] = useState<InternalMailbox[]>([]);
  const [sources, setSources] = useState<AdminSource[]>([]);
  const [stale, setStale] = useState(false);
  const [syncError, setSyncError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [pushLocale, setPushLocale] = useState<RoutingPushLocale>('zh-CN');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<RoutingDeepLink | { kind: 'new' } | null>(
    readRoutingDeepLink,
  );
  const editing =
    drawer?.kind === 'rule' ? (rules.find((rule) => rule.id === drawer.ruleId) ?? null) : null;
  const prefillSourceRef = drawer?.kind === 'source' ? drawer.sourceRef : null;
  const drawerOpen = drawer !== null && !loading && (drawer.kind !== 'rule' || editing !== null);
  const [deleting, setDeleting] = useState<RoutingRule | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [upgradeConfirm, setUpgradeConfirm] = useState(false);
  useEffect(() => {
    let active = true;
    loadRoutingPage(false)
      .then(({ list, sync, mailboxDiscovery, sourceList, pushCopy }) => {
        if (!active) return;
        setRules(list.rules);
        setChannels(sync.destinations);
        setStale(sync.stale);
        setSyncError(sync.stale ? sync.error : undefined);
        setMailboxes(mailboxDiscovery.mailboxes);
        setSources(sourceList.sources);
        setPushLocale(pushCopy.pushLocale);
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

  function closeDrawer() {
    clearRoutingDeepLinkFromUrl();
    setDrawer(null);
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setDrawer(readRoutingDeepLink());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshRouting = async () => {
    setRefreshing(true);
    try {
      const { list, sync, mailboxDiscovery, sourceList, pushCopy } = await loadRoutingPage(true);
      setRules(list.rules);
      setChannels(sync.destinations);
      setStale(sync.stale);
      setSyncError(sync.stale ? sync.error : undefined);
      setMailboxes(mailboxDiscovery.mailboxes);
      setSources(sourceList.sources);
      setPushLocale(pushCopy.pushLocale);
      setError(null);
      if (sync.stale) {
        toast.notify({
          tone: 'error',
          title: sync.error
            ? t('hub.routing.syncUnavailable', { message: sync.error })
            : t('hub.routing.syncStale'),
        });
      } else {
        toast.notify({ tone: 'success', title: t('hub.routing.refreshed') });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(
        t('hub.routing.loadFailed', {
          message,
        }),
      );
      toast.notify({ tone: 'error', title: t('hub.routing.syncError', { message }) });
    } finally {
      setRefreshing(false);
    }
  };

  const ruleBusyRef = useRef(new Set<string>());
  const moveInFlightRef = useRef(false);
  const localeInFlightRef = useRef(false);

  const toggleRule = async (rule: RoutingRule, enabled: boolean) => {
    if (ruleBusyRef.current.has(rule.id) || enabled === rule.enabled) return;
    ruleBusyRef.current.add(rule.id);
    setBusyId(rule.id);
    try {
      const response = await api.routing.updateRule(rule.id, {
        enabled,
        expectedVersion: rule.version,
      });
      setRules((prev) => prev.map((row) => (row.id === rule.id ? response.rule : row)));
      toast.notify({ tone: 'success', title: t('hub.routing.toggleToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      ruleBusyRef.current.delete(rule.id);
      setBusyId(null);
    }
  };

  const moveRule = async (index: number, direction: -1 | 1) => {
    if (moveInFlightRef.current) return;
    const target = index + direction;
    if (target < 0 || target >= rules.length) return;
    const next = [...rules];
    const current = next[index];
    const swapped = next[target];
    if (!current || !swapped) return;
    next[index] = swapped;
    next[target] = current;
    const previous = rules;
    moveInFlightRef.current = true;
    setRules(next);
    try {
      const response = await api.routing.reorderRules(next.map((rule) => rule.id));
      setRules(response.rules);
    } catch (err) {
      setRules(previous);
      toast.notify({
        tone: 'error',
        title: t('hub.routing.reorderFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      moveInFlightRef.current = false;
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await api.routing.deleteRule(deleting.id);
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
      const response = await api.routing.upgradeDefaultTemplates();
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
    if (localeInFlightRef.current || next === pushLocale) return;
    localeInFlightRef.current = true;
    const previous = pushLocale;
    setPushLocale(next);
    try {
      const response = await api.routing.updatePushLocale(next);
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
    } finally {
      localeInFlightRef.current = false;
    }
  };

  const upgradable = countUpgradableRules(rules);
  const channelNotice = channelSyncNotice({ channels, stale, error: syncError }, t);
  const groups = groupRulesBySource(rules, { mailboxes, sources, t });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('hub.routing.title')}
        meta={
          <Badge tone="neutral" mono>
            {t('hub.routing.ruleCount', { count: rules.length })}
          </Badge>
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
              loading={refreshing}
              onClick={() => {
                void refreshRouting();
              }}
            >
              {refreshing ? t('hub.routing.syncing') : t('hub.routing.sync')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setDrawer({ kind: 'new' });
              }}
            >
              {t('hub.routing.add')}
            </Button>
          </>
        }
        sticky
      />

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {rules.length > 0 ? (
          <p className="flex min-w-0 items-center gap-1.5 text-xs leading-snug text-fg-muted">
            <Route className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('hub.routing.subtitle')}</span>
          </p>
        ) : (
          <span className="hidden sm:block" />
        )}
        <div
          className="flex shrink-0 items-center justify-between gap-2 rounded-md border border-border/70 bg-surface px-2.5 py-1.5 sm:justify-end sm:border-0 sm:bg-transparent sm:p-0"
          title={t('hub.routing.pushLocale.hint')}
        >
          <span className="text-xs whitespace-nowrap text-fg-muted">
            {t('hub.routing.pushLocale.label')}
          </span>
          <Select
            value={pushLocale}
            options={PUSH_LOCALE_OPTIONS}
            onValueChange={(value) => {
              void changePushLocale(value);
            }}
            aria-label={t('hub.routing.pushLocale.label')}
            className="w-28"
          />
        </div>
      </div>

      {channelNotice.retry ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning"
        >
          <span className="min-w-0 flex-1">{channelNotice.message}</span>
          <Button
            size="sm"
            variant="outline"
            loading={refreshing}
            leadingIcon={<RefreshCw className="size-3.5" />}
            onClick={() => {
              void refreshRouting();
            }}
          >
            {t('hub.routing.syncRetry')}
          </Button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <AutoHeight>
        {loading ? (
          <div className="mg-fade flex flex-col gap-2">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-24 w-full rounded-lg" />
            ))}
          </div>
        ) : rules.length === 0 ? (
          <EmptyState
            icon={<Route className="size-4" aria-hidden="true" />}
            title={t('hub.routing.emptyTitle')}
            description={t('hub.routing.emptyDesc')}
            className="mg-enter"
          />
        ) : (
          <div className="mg-enter flex flex-col gap-3" aria-label={t('hub.routing.title')}>
            {groups.map((group) => (
              <section key={group.key} className="flex flex-col gap-2">
                <header className="flex items-center gap-2 px-0.5">
                  <h2 className="truncate text-xs font-semibold text-fg">{group.label}</h2>
                  <Badge tone="neutral">{group.rules.length}</Badge>
                </header>
                <ul className="flex flex-col gap-2" aria-label={group.label}>
                  <ListPresence>
                    {group.rules.map(({ rule, index }) => (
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
                          setDrawer({ kind: 'rule', ruleId: rule.id });
                        }}
                      />
                    ))}
                  </ListPresence>
                </ul>
              </section>
            ))}
          </div>
        )}
      </AutoHeight>

      {!drawerOpen &&
      aiStatus !== 'loading' &&
      !aiReady &&
      (readiness?.affectedRuleCount ?? 0) > 0 ? (
        <AiDisabledNotice hint={t('hub.ai.affectedRulesDesc')} />
      ) : null}

      <DrawerPresence>
        {drawerOpen ? (
          <RoutingRuleDrawer
            key={editing ? `rule:${editing.id}` : `new:${prefillSourceRef ?? 'blank'}`}
            open={drawerOpen}
            rule={editing}
            initialSourceRef={editing ? null : prefillSourceRef}
            channels={channels}
            mailboxes={mailboxes}
            sources={sources}
            onDestinationCreated={(created) => {
              setChannels((prev) => [...prev.filter((c) => c.id !== created.id), created]);
            }}
            onOpenChange={(open) => {
              if (!open) closeDrawer();
            }}
            onDelete={
              editing
                ? () => {
                    const target = editing;
                    closeDrawer();
                    setDeleting(target);
                  }
                : undefined
            }
            onSaved={(saved) => {
              setRules((prev) => {
                const index = prev.findIndex((row) => row.id === saved.id);
                if (index === -1) return [...prev, saved];
                return prev.map((row) => (row.id === saved.id ? saved : row));
              });
              closeDrawer();
            }}
          />
        ) : null}
      </DrawerPresence>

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
