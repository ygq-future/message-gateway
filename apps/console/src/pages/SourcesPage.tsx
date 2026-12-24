import type {
  AdminSource,
  AuditListItem,
  OverviewResponse,
  PausedSourceNotification,
  RoutingRule,
  MailAccount,
  MailAccountSnapshot,
  MailProviderPreset,
} from '@mg/shared/contracts';
import { api, formatTimestamp } from '../api';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  ListItem,
  ListPresence,
  PageHeader,
  ScrollArea,
  Skeleton,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import { ArrowUpRight, ChevronDown, Mail, Plus, RefreshCw, Webhook } from 'lucide-react';
import { ActionMenu } from '../features/source/ActionMenu';
import { mailboxListIdentity } from '../features/routing/selection';
import { SourceActions } from '../features/source/SourceActions';
import { SourceRuleLinks } from '../features/source/SourceRuleLinks';
import {
  SourceRuleContext,
  linkedRulesForSource,
  makeSourceRef,
  remapRulesForRenamedSource,
  type SourceRuleLinkContext,
} from '../features/source/rules';
import { useServerEvent, useServerReconnect } from '../api/events-context';
import { MonitoringBadge } from '../features/mail/AccountDrawerSections';
import { useIngressBaseUrl } from '../features/network/model';
import { WebhookSubtitle } from '../features/source/AdapterSection';
import { RecentMessagesSection } from '../features/source/RecentMessagesSection';
import { SourcesDialogs } from '../features/source/SourcesDialogs';
import { errorMessage } from '../shared/error-message';
import { useConfirmAction } from '../shared/use-confirm-action';
import { useDebouncedServerRefresh } from '../shared/use-debounced-server-refresh';
import { useKeyedAction } from '../shared/use-keyed-action';

const RECENT_COLLAPSED_STORAGE_KEY = 'mg-sources-recent-collapsed';

function readRecentCollapsed(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(RECENT_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeRecentCollapsed(collapsed: boolean): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(RECENT_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage quota/privacy-mode errors.
  }
}

const rowLayout =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 @min-[48rem]/sources:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_7.5rem] @min-[64rem]/sources:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_18rem]';

export function SourcesPage({
  onNavigate,
}: {
  onNavigate?: (target: 'audits' | 'settings' | 'destinations') => void;
} = {}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [sources, setSources] = useState<AdminSource[]>([]);
  const [mailboxes, setMailboxes] = useState<MailAccountSnapshot | null>(null);
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [pausedSources, setPausedSources] = useState<PausedSourceNotification[]>([]);
  const [mailboxLoading, setMailboxLoading] = useState(true);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const resumeAction = useKeyedAction<string>();
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [recent, setRecent] = useState<AuditListItem[]>([]);
  const [summaryError, setSummaryError] = useState(false);
  const [recentCollapsed, setRecentCollapsed] = useState<boolean>(() => readRecentCollapsed());
  const toggleRecentCollapsed = useCallback(() => {
    setRecentCollapsed((prev) => {
      const next = !prev;
      writeRecentCollapsed(next);
      return next;
    });
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSource | null>(null);
  const [editingAdvanced, setEditingAdvanced] = useState(false);
  const [mailboxDrawer, setMailboxDrawer] = useState<{
    account: MailAccount | null;
    presets: MailProviderPreset[];
    proxy: string | null;
  } | null>(null);
  const [qrSource, setQrSource] = useState<AdminSource | null>(null);
  useIngressBaseUrl();

  const [destinationNames, setDestinationNames] = useState(new Map<string, string>());
  const rulesRequest = useRef(0);
  const mailRequest = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const loadRulesAndPaused = useCallback(() => {
    const id = ++rulesRequest.current;
    return Promise.allSettled([
      api.routing.listRules(),
      api.sources.listPausedNotifications(),
      api.chat.listDestinations(),
    ]).then(([ruleResult, pausedResult, targets]) => {
      if (id !== rulesRequest.current) return;
      if (targets.status === 'fulfilled')
        setDestinationNames(
          new Map(targets.value.destinations.map((d) => [d.alias, d.displayName])),
        );
      if (ruleResult.status === 'fulfilled') {
        setRules(ruleResult.value.rules);
        setRulesError(null);
      } else {
        setRulesError(
          ruleResult.reason instanceof Error
            ? ruleResult.reason.message
            : String(ruleResult.reason),
        );
      }
      if (targets.status === 'rejected' && ruleResult.status === 'fulfilled')
        setRulesError(String(targets.reason));
      if (pausedResult.status === 'fulfilled') setPausedSources(pausedResult.value.paused);
      else if (ruleResult.status === 'fulfilled')
        setRulesError(
          pausedResult.reason instanceof Error
            ? pausedResult.reason.message
            : String(pausedResult.reason),
        );
    });
  }, []);
  const refreshMailboxes = useCallback(() => {
    const id = ++mailRequest.current;

    return api.mail
      .listAccounts()
      .then((result) => {
        if (id === mailRequest.current) {
          setMailboxError(null);
          setMailboxes(result);
        }
      })
      .catch((err: unknown) => {
        if (id === mailRequest.current) setMailboxError(errorMessage(err));
      })
      .finally(() => {
        if (id === mailRequest.current) setMailboxLoading(false);
      });
  }, []);
  useEffect(() => {
    let active = true;

    void Promise.allSettled([
      refreshMailboxes(),
      Promise.all([
        api.sources
          .list()
          .then((result) => {
            if (active) {
              setSources(result.sources);
              setError(null);
            }
          })
          .catch((err: unknown) => {
            if (active) setError(errorMessage(err));
          }),
        loadRulesAndPaused(),
      ]).finally(() => {
        if (active) setLoading(false);
      }),
    ]).finally(() => {
      if (active) setHasLoaded(true);
    });
    void Promise.allSettled([api.overview.get(), api.audits.list({ limit: 5 })]).then(
      ([stats, messages]) => {
        if (!active) return;
        setOverview(stats.status === 'fulfilled' ? stats.value : null);
        setRecent(messages.status === 'fulfilled' ? messages.value.items : []);
        setSummaryError(stats.status === 'rejected' || messages.status === 'rejected');
      },
    );
    return () => {
      active = false;
    };
  }, [loadRulesAndPaused, refreshMailboxes, refresh]);

  useServerEvent('mail.monitoring', (event) => {
    setMailboxes((current) => (current ? { ...current, monitoring: event.monitoring } : current));
  });

  useDebouncedServerRefresh(refreshMailboxes, {
    events: ['mail.logs'],
    onReconnect: false,
  });

  useServerReconnect(() => {
    void refreshMailboxes();
    void loadRulesAndPaused();
  });

  const deleteMailboxConfirm = useConfirmAction<MailAccount>({
    onConfirm: async (target) => {
      await api.mail.deleteAccount(target.id);
      void refreshMailboxes().then(loadRulesAndPaused);
      toast.notify({ tone: 'success', title: t('hub.sources.deletedToast') });
    },
    onError: (err) => {
      const msg = errorMessage(err);
      toast.notify({ tone: 'error', title: msg });
      return msg;
    },
  });

  const deleteSourceConfirm = useConfirmAction<AdminSource>({
    onConfirm: async (target) => {
      await api.sources.delete(target.id);
      setSources((prev) => prev.filter((row) => row.id !== target.id));
      toast.notify({ tone: 'success', title: t('hub.sources.deletedToast') });
    },
    onError: (err) => {
      const msg = errorMessage(err);
      toast.notify({ tone: 'error', title: msg });
      return msg;
    },
  });

  const resetCursorsConfirm = useConfirmAction<MailAccount>({
    onConfirm: async (account) => {
      const result = await api.mail.resetCursors(account.id);
      toast.notify({
        tone: 'success',
        title: t('collector.accounts.resetCursorsDone', { count: result.deletedCount }),
      });
      await refreshMailboxes();
    },
    onError: (err) => {
      const msg = errorMessage(err);
      toast.notify({
        tone: 'error',
        title: t('collector.accounts.resetCursorsFailed', { message: msg }),
      });
      return msg;
    },
  });

  const saveRuleAction = useFormSubmission<[RoutingRule, RoutingRule['conditions']], void>({
    allowCleanSubmit: true,
    onSubmit: async (rule, conditions) => {
      const { rule: saved } = await api.routing.updateRule(rule.id, {
        conditions,
        expectedVersion: rule.version,
      });
      setRules((current) =>
        current.map((r) => (r.id === saved.id && r.version < saved.version ? saved : r)),
      );
    },
    onError: (err) => {
      toast.notify({
        tone: 'error',
        title: t('hub.sources.rules.failed', { message: errorMessage(err) }),
      });
      void loadRulesAndPaused();
      return null;
    },
  });

  const mailAvailable = !mailboxError;
  const rows = [
    ...(mailboxes?.accounts ?? []).map((mail) => ({
      ref: makeSourceRef('mailbox', mail.id),
      mail,
      hook: null,
    })),
    ...sources.map((hook) => ({
      ref: makeSourceRef('webhook', hook.key),
      mail: null,
      hook,
    })),
  ];
  const linkContext: SourceRuleLinkContext = new Map(sources.map((s) => [s.key, s.adapter.type]));
  const linkedByRef = new Map(
    rows.map((row) => [row.ref, linkedRulesForSource(rules, row.ref, linkContext)]),
  );
  const sourceLabelForRef = (sourceRef: string) => {
    const row = rows.find((item) => item.ref === sourceRef);
    return row ? (row.mail?.name ?? row.hook?.name ?? sourceRef) : sourceRef;
  };
  const empty = hasLoaded && !error && !rows.length;
  const openMailboxDrawer = (account: MailAccount | null) => {
    void Promise.all([api.mail.listPresets(), api.mail.getSettings()])
      .then(([p, s]) => {
        setMailboxDrawer({
          account,
          presets: p.presets,
          proxy: s.settings.proxyUrl,
        });
      })
      .catch((err: unknown) =>
        toast.notify({
          tone: 'error',
          title: errorMessage(err),
        }),
      );
  };
  const syncSavedSource = useCallback(
    (saved: AdminSource, previousKey?: string) => {
      setSources((prev) => {
        const index = prev.findIndex((row) => row.id === saved.id);
        if (index === -1) return [...prev, saved];
        return prev.map((row) => (row.id === saved.id ? saved : row));
      });
      if (previousKey && previousKey !== saved.key) {
        setRules((prev) => remapRulesForRenamedSource(prev, previousKey, saved.key));
      }
      void loadRulesAndPaused();
    },
    [loadRulesAndPaused],
  );
  const addMailbox = () => {
    openMailboxDrawer(null);
  };
  const addWebhook = () => {
    setEditing(null);
    setEditingAdvanced(false);
    setDrawerOpen(true);
  };
  const addActions = (
    <>
      <Button
        size="sm"
        variant={empty ? 'primary' : 'ghost'}
        leadingIcon={<Mail className="size-4" />}
        disabled={!mailAvailable}
        onClick={addMailbox}
      >
        {t('hub.sources.addMailbox')}
      </Button>
      <Button
        size="sm"
        variant={empty ? 'outline' : 'ghost'}
        leadingIcon={<Webhook className="size-4" />}
        onClick={addWebhook}
      >
        {t('hub.sources.addWebhook')}
      </Button>
    </>
  );
  const handleResume = async (sourceRef: string) => {
    await resumeAction.run(sourceRef, async () => {
      try {
        await api.sources.resumeNotification(sourceRef);
        setPausedSources((prev) => prev.filter((item) => item.sourceRef !== sourceRef));
        toast.notify({
          tone: 'success',
          title: t('hub.sources.paused.resumedToast', { name: sourceLabelForRef(sourceRef) }),
        });
        void loadRulesAndPaused();
      } catch (err) {
        toast.notify({ tone: 'error', title: errorMessage(err) });
      }
    });
  };
  return (
    <SourceRuleContext
      value={{
        rules,
        destinations: destinationNames,
        adapterTypes: linkContext,
        busy: saveRuleAction.submitting || loading || !!rulesError,
        save: (rule, conditions) => void saveRuleAction.submit(rule, conditions),
      }}
    >
      <div
        className={
          rows.length > 0
            ? 'flex max-h-(--mg-main-max-h) flex-col gap-3 overflow-hidden'
            : 'flex flex-col gap-4'
        }
      >
        <div className="shrink-0">
          <PageHeader
            title={t('hub.nav.sources')}
            sticky={rows.length === 0}
            actions={
              <>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t('common.action.refresh')}
                  disabled={loading || mailboxLoading}
                  onClick={() => {
                    setLoading(true);
                    setMailboxLoading(true);
                    setRefresh((n) => n + 1);
                  }}
                >
                  <RefreshCw className="size-4" />
                </Button>
                {!empty ? (
                  <ActionMenu
                    label={t('hub.home.add')}
                    trigger={
                      <Button
                        size="sm"
                        variant="primary"
                        leadingIcon={<Plus className="size-4" />}
                        trailingIcon={<ChevronDown className="size-3" />}
                      >
                        {t('hub.home.add')}
                      </Button>
                    }
                    items={[
                      {
                        id: 'add-mailbox',
                        label: t('hub.sources.addMailbox'),
                        icon: Mail,
                        disabled: !mailAvailable,
                        onSelect: addMailbox,
                      },
                      {
                        id: 'add-webhook',
                        label: t('hub.sources.addWebhook'),
                        icon: Webhook,
                        onSelect: addWebhook,
                      },
                    ]}
                  />
                ) : null}
              </>
            }
          />
        </div>
        {error || mailboxError ? (
          <p role="alert" className="shrink-0 text-xs text-danger">
            {error ?? mailboxError}
          </p>
        ) : null}
        {rulesError ? (
          <p role="alert" className="shrink-0 text-xs text-danger">
            {t('hub.routing.loadFailed', { message: rulesError })}
          </p>
        ) : null}
        {pausedSources.length ? (
          <section
            role="status"
            className="flex shrink-0 flex-col gap-2 rounded-md border border-warning/30 bg-warning-soft/45 px-3 py-2 text-xs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-warning">
                {t('hub.sources.paused.title', { count: pausedSources.length })}
              </span>
              <span className="text-fg-muted">{t('hub.sources.paused.hint')}</span>
            </div>
            <ul className="flex flex-col gap-1">
              <ListPresence>
                {pausedSources.map((item) => (
                  <ListItem key={item.sourceRef} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 truncate text-fg">
                      {sourceLabelForRef(item.sourceRef)}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      loading={resumeAction.isPending(item.sourceRef)}
                      disabled={resumeAction.anyPending}
                      onClick={() => {
                        void handleResume(item.sourceRef);
                      }}
                    >
                      {t('hub.sources.paused.resume')}
                    </Button>
                  </ListItem>
                ))}
              </ListPresence>
            </ul>
          </section>
        ) : null}
        {empty ? (
          <section className="flex min-h-64 flex-col items-center justify-center gap-2 py-12 text-center">
            <h2 className="text-lg font-semibold">{t('hub.home.empty')}</h2>
            <p className="text-sm text-fg-muted">{t('hub.home.emptyHint')}</p>
            <div className="my-3 flex flex-wrap justify-center gap-2">{addActions}</div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate?.('destinations')}>
              {t('hub.nav.destinations')}
              <ArrowUpRight className="size-3.5" />
            </Button>
          </section>
        ) : null}
        {!hasLoaded ? <Skeleton className="mg-fade h-32 w-full" /> : null}
        {hasLoaded && rows.length ? (
          <section
            aria-label={t('hub.nav.sources')}
            className="mg-enter @container/sources flex min-h-0 min-w-0 flex-initial flex-col"
          >
            {overview ? (
              <p className="mb-2 shrink-0 text-xs text-fg-muted tabular-nums">
                {t('hub.home.stats', {
                  hours: overview.hours,
                  received: overview.audits.ingress,
                  sent: overview.audits.dispatched,
                  filtered: overview.audits.filtered,
                })}
              </p>
            ) : null}
            <div className="flex min-h-0 flex-initial flex-col overflow-hidden rounded-lg border border-border bg-surface">
              <div
                className={
                  rowLayout +
                  ' hidden shrink-0 border-b border-border bg-subtle/70 py-2 text-[11px] font-medium tracking-wide text-fg-muted uppercase @min-[48rem]/sources:grid'
                }
              >
                <span>{t('hub.home.inbox')}</span>
                <span className="px-1.5">{t('hub.sources.rules.title')}</span>
                <span className="pr-1 text-right">{t('hub.sources.col.actions')}</span>
              </div>
              <ScrollArea contentClassName="divide-y divide-border/80">
                {rows.map((row) => {
                  const { mail, hook, ref } = row;
                  const item = mail ?? hook;
                  const Icon = mail ? Mail : Webhook;
                  const edit = () => {
                    if (mail) {
                      openMailboxDrawer(mail);
                    } else {
                      setEditing(hook);
                      setEditingAdvanced(false);
                      setDrawerOpen(true);
                    }
                  };
                  const problem = mail?.lastPollStatus === 'error';
                  const identity = mail
                    ? mailboxListIdentity(mail)
                    : { primary: item.name, customName: null };
                  const readOnly = loading || (!!mail && !mailAvailable);
                  return (
                    <div
                      key={ref}
                      className={rowLayout + ' py-2 transition-colors hover:bg-subtle/50'}
                    >
                      <button
                        type="button"
                        className="flex max-w-full min-w-0 items-center gap-2 justify-self-start rounded-md text-left focus-visible:outline-accent"
                        disabled={readOnly}
                        onClick={edit}
                      >
                        <Icon className="size-4 shrink-0 text-fg-muted" />
                        <span className="min-w-0">
                          <span
                            className="block truncate text-[13px] font-medium hover:text-accent"
                            title={
                              mail?.lastPolledAt
                                ? t('hub.sources.internal.lastPolled', {
                                    time: formatTimestamp(mail.lastPolledAt, locale),
                                  })
                                : identity.primary
                            }
                          >
                            {identity.primary}
                          </span>
                          {mail ? (
                            identity.customName || mail.enabled ? (
                              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
                                {identity.customName ? (
                                  <span className="truncate" title={identity.customName}>
                                    {identity.customName}
                                  </span>
                                ) : null}
                                {mail.enabled ? (
                                  <MonitoringBadge
                                    status={mailboxes?.monitoring[mail.id] ?? 'waiting'}
                                  />
                                ) : null}
                              </span>
                            ) : null
                          ) : (
                            <WebhookSubtitle source={hook} />
                          )}
                          {!item.enabled || problem ? (
                            <span className="block truncate text-xs text-warning">
                              {!item.enabled
                                ? t('common.status.disabled')
                                : t('hub.home.pollFailed')}
                            </span>
                          ) : null}
                        </span>
                      </button>
                      <SourceRuleLinks
                        sourceRef={ref}
                        linkedRules={linkedByRef.get(ref) ?? []}
                        className="col-span-full @min-[48rem]/sources:col-span-1"
                      />
                      <div className="col-start-2 row-start-1 justify-self-end @min-[48rem]/sources:col-start-3">
                        <SourceActions
                          row={row}
                          mailAvailable={mailAvailable}
                          onReset={resetCursorsConfirm.request}
                          onQr={setQrSource}
                          onOpenShoutrrr={(target) => {
                            setEditing(target);
                            setEditingAdvanced(true);
                            setDrawerOpen(true);
                          }}
                          onUpdate={(saved) =>
                            setSources((prev) => prev.map((s) => (s.id === saved.id ? saved : s)))
                          }
                          onPoll={refreshMailboxes}
                        />
                      </div>
                    </div>
                  );
                })}
              </ScrollArea>
            </div>
          </section>
        ) : null}
        {!empty && (recent.length || summaryError) ? (
          <RecentMessagesSection
            recent={recent}
            sources={sources}
            summaryError={summaryError}
            collapsed={recentCollapsed}
            onToggleCollapsed={toggleRecentCollapsed}
            onViewAll={() => onNavigate?.('audits')}
          />
        ) : null}
        <SourcesDialogs
          drawerOpen={drawerOpen}
          editing={editing}
          openAdvanced={editingAdvanced}
          rules={rules}
          linkContext={linkContext}
          linkedByRef={linkedByRef}
          onDrawerOpenChange={(open) => {
            setDrawerOpen(open);
            if (!open) setEditingAdvanced(false);
          }}
          onSourceCommitted={syncSavedSource}
          onSourceSaved={() => {
            setDrawerOpen(false);
            setEditingAdvanced(false);
          }}
          onRequestDeleteSource={(source) => {
            setDrawerOpen(false);
            setEditingAdvanced(false);
            deleteSourceConfirm.request(source);
          }}
          mailboxDrawer={mailboxDrawer}
          mailAvailable={mailAvailable}
          onCloseMailboxDrawer={() => setMailboxDrawer(null)}
          onRequestDeleteMailbox={(account) => {
            setMailboxDrawer(null);
            deleteMailboxConfirm.request(account);
          }}
          onMailboxSaved={() => refreshMailboxes().then(loadRulesAndPaused)}
          resettingAccount={resetCursorsConfirm.target}
          resetting={resetCursorsConfirm.busy}
          onCancelReset={resetCursorsConfirm.cancel}
          onConfirmReset={() => void resetCursorsConfirm.confirm()}
          deletingMailbox={deleteMailboxConfirm.target}
          mailboxDeleteBusy={deleteMailboxConfirm.busy}
          onCancelDeleteMailbox={deleteMailboxConfirm.cancel}
          onConfirmDeleteMailbox={() => void deleteMailboxConfirm.confirm()}
          qrSource={qrSource}
          onCloseQr={() => setQrSource(null)}
          deleting={deleteSourceConfirm.target}
          deleteBusy={deleteSourceConfirm.busy}
          onCancelDelete={deleteSourceConfirm.cancel}
          onConfirmDelete={() => void deleteSourceConfirm.confirm()}
        />
      </div>
    </SourceRuleContext>
  );
}
