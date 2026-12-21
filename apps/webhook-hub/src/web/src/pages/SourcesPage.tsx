import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  ListItem,
  ListPresence,
  PageHeader,
  ScrollArea,
  Skeleton,
  useI18n,
  useToast,
} from '@mg/ui';
import { ArrowUpRight, ChevronDown, Mail, Plus, RefreshCw, Webhook } from 'lucide-react';
import { ActionMenu } from '../components/source/ActionMenu';
import { mailboxListIdentity } from '../components/routing/selection';
import {
  RecentMessageRow,
  RecentMessagesSection,
} from '../components/source/RecentMessagesSection';
import { SourceActions } from '../components/source/SourceActions';
import { SourceRuleLinks } from '../components/source/SourceRuleLinks';
import { SourcesDialogs } from '../components/source/SourcesDialogs';
import {
  SourceRuleContext,
  linkedRulesForSource,
  makeSourceRef,
  type SourceRuleLinkContext,
} from '../components/source/rules';
import {
  formatTimestamp,
  hubApi,
  type AdminSource,
  type AuditListItem,
  type OverviewResponse,
  type PausedSourceNotification,
  type RoutingRule,
} from '../api';
import { useIngressBaseUrl } from '../components/network/model';
import { WebhookSubtitle } from '../components/source/AdapterSection';
import {
  collectorApi,
  type MailAccount,
  type MailAccountSnapshot,
  type MailProviderPreset,
} from '../mail/api';
import { MonitoringBadge } from '../mail/AccountDrawer';

export { RecentMessageRow, RecentMessagesSection };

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
  const mailboxMonitoringSnapshot = useRef('{}');
  const [mailboxes, setMailboxes] = useState<MailAccountSnapshot | null>(null);
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [pausedSources, setPausedSources] = useState<PausedSourceNotification[]>([]);
  const [mailboxLoading, setMailboxLoading] = useState(true);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [resumingRef, setResumingRef] = useState<string | null>(null);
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
  const [mailboxDrawer, setMailboxDrawer] = useState<{
    account: MailAccount | null;
    presets: MailProviderPreset[];
    proxy: string | null;
  } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resettingAccount, setResettingAccount] = useState<MailAccount | null>(null);
  const [deletingMailbox, setDeletingMailbox] = useState<MailAccount | null>(null);
  const [mailboxDeleteBusy, setMailboxDeleteBusy] = useState(false);
  const [deleting, setDeleting] = useState<AdminSource | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [qrSource, setQrSource] = useState<AdminSource | null>(null);
  useIngressBaseUrl();

  const [savingRule, setSavingRule] = useState(false);
  const [destinationNames, setDestinationNames] = useState(new Map<string, string>());
  const rulesRequest = useRef(0);
  const mailRequest = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const loadRulesAndPaused = useCallback(() => {
    const id = ++rulesRequest.current;
    return Promise.allSettled([
      hubApi.listRoutingRules(),
      hubApi.listPausedSourceNotifications(),
      hubApi.listDestinations(),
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

    return collectorApi
      .listAccounts()
      .then((result) => {
        if (id === mailRequest.current) {
          setMailboxError(null);
          mailboxMonitoringSnapshot.current = JSON.stringify(result.monitoring);
          setMailboxes(result);
        }
      })
      .catch((err: unknown) => {
        if (id === mailRequest.current)
          setMailboxError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (id === mailRequest.current) setMailboxLoading(false);
      });
  }, []);
  useEffect(() => {
    let active = true;

    void refreshMailboxes();
    void Promise.all([
      hubApi
        .listSources()
        .then((result) => {
          if (active) {
            setSources(result.sources);
            setError(null);
          }
        })
        .catch((err: unknown) => {
          if (active) setError(err instanceof Error ? err.message : String(err));
        }),
      loadRulesAndPaused(),
    ]).finally(() => {
      if (active) setLoading(false);
    });
    void Promise.allSettled([hubApi.getOverview(), hubApi.listAudits({ limit: 5 })]).then(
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

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    const listen = async () => {
      while (active) {
        const result = await collectorApi.waitForMonitoring(
          mailboxMonitoringSnapshot.current,
          controller.signal,
        );
        if (!active) return;
        if (result.changed) {
          mailboxMonitoringSnapshot.current = JSON.stringify(result.monitoring);
          setMailboxes((current) =>
            current ? { ...current, monitoring: result.monitoring } : current,
          );
        }
      }
    };

    void listen().catch((err: unknown) => {
      if (active && !(err instanceof DOMException && err.name === 'AbortError'))
        setMailboxError(err instanceof Error ? err.message : String(err));
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const handleDeleteMailbox = async () => {
    if (!deletingMailbox) return;
    setMailboxDeleteBusy(true);
    try {
      await hubApi.deleteMailbox(deletingMailbox.id);
      setDeletingMailbox(null);
      void refreshMailboxes().then(loadRulesAndPaused);
      toast.notify({ tone: 'success', title: t('hub.sources.deletedToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setMailboxDeleteBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await hubApi.deleteSource(deleting.id);
      setSources((prev) => prev.filter((row) => row.id !== deleting.id));
      toast.notify({ tone: 'success', title: t('hub.sources.deletedToast') });
      setDeleting(null);
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setDeleteBusy(false);
    }
  };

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
  const linkContext: SourceRuleLinkContext = new Map(sources.map((s) => [s.key, s.sourceType]));
  const linkedByRef = new Map(
    rows.map((row) => [row.ref, linkedRulesForSource(rules, row.ref, linkContext)]),
  );
  async function saveRuleSource(rule: RoutingRule, conditions: RoutingRule['conditions']) {
    setSavingRule(true);
    try {
      const { rule: saved } = await hubApi.updateRoutingRule(rule.id, {
        conditions,
        expectedVersion: rule.version,
      });
      setRules((current) =>
        current.map((r) => (r.id === saved.id && r.version < saved.version ? saved : r)),
      );
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.sources.rules.failed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
      await loadRulesAndPaused();
    } finally {
      setSavingRule(false);
    }
  }
  const sourceLabelForRef = (sourceRef: string) => {
    const row = rows.find((item) => item.ref === sourceRef);
    return row ? (row.mail?.name ?? row.hook?.name ?? sourceRef) : sourceRef;
  };
  const empty = !loading && !mailboxLoading && !error && !rows.length;
  const openMailboxDrawer = (account: MailAccount | null) => {
    void Promise.all([collectorApi.listPresets(), collectorApi.getSettings()])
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
          title: err instanceof Error ? err.message : String(err),
        }),
      );
  };
  const addMailbox = () => {
    openMailboxDrawer(null);
  };
  const addWebhook = () => {
    setEditing(null);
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
  const handleResetCursors = async () => {
    if (!resettingAccount) return;
    setResetting(true);
    try {
      const result = await collectorApi.resetCursors(resettingAccount.id);
      toast.notify({
        tone: 'success',
        title: t('collector.accounts.resetCursorsDone', { count: result.deletedCount }),
      });
      setResettingAccount(null);
      await refreshMailboxes();
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('collector.accounts.resetCursorsFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setResetting(false);
    }
  };
  const handleResume = async (sourceRef: string) => {
    setResumingRef(sourceRef);
    try {
      await hubApi.resumeSourceNotification(sourceRef);
      setPausedSources((prev) => prev.filter((item) => item.sourceRef !== sourceRef));
      toast.notify({
        tone: 'success',
        title: t('hub.sources.paused.resumedToast', { name: sourceLabelForRef(sourceRef) }),
      });
      void loadRulesAndPaused();
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setResumingRef(null);
    }
  };
  return (
    <SourceRuleContext
      value={{
        rules,
        destinations: destinationNames,
        sourceTypes: linkContext,
        busy: savingRule || loading || !!rulesError,
        save: (rule, conditions) => void saveRuleSource(rule, conditions),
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
                      loading={resumingRef === item.sourceRef}
                      disabled={resumingRef !== null}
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
        {loading && !rows.length ? <Skeleton className="mg-fade h-32 w-full" /> : null}
        {rows.length ? (
          <section
            aria-label={t('hub.nav.sources')}
            className="@container/sources flex min-h-0 min-w-0 flex-initial flex-col"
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
            <div className="mg-enter flex min-h-0 flex-initial flex-col overflow-hidden rounded-lg border border-border bg-surface">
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
                <ListPresence>
                  {rows.map((row) => {
                    const { mail, hook, ref } = row;
                    const item = mail ?? hook;
                    const Icon = mail ? Mail : Webhook;
                    const edit = () => {
                      if (mail) {
                        openMailboxDrawer(mail);
                      } else {
                        setEditing(hook);
                        setDrawerOpen(true);
                      }
                    };
                    const problem = mail?.lastPollStatus === 'error';
                    const identity = mail
                      ? mailboxListIdentity(mail)
                      : { primary: item.name, customName: null };
                    const readOnly = loading || (!!mail && !mailAvailable);
                    return (
                      <ListItem
                        as="div"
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
                            onReset={setResettingAccount}
                            onQr={setQrSource}
                            onUpdate={(saved) =>
                              setSources((prev) => prev.map((s) => (s.id === saved.id ? saved : s)))
                            }
                            onPoll={refreshMailboxes}
                          />
                        </div>
                      </ListItem>
                    );
                  })}
                </ListPresence>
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
          rules={rules}
          linkContext={linkContext}
          linkedByRef={linkedByRef}
          onDrawerOpenChange={setDrawerOpen}
          onSourceSaved={(saved) => {
            setSources((prev) => {
              const index = prev.findIndex((row) => row.id === saved.id);
              if (index === -1) return [...prev, saved];
              return prev.map((row) => (row.id === saved.id ? saved : row));
            });
            void loadRulesAndPaused();
            setDrawerOpen(false);
          }}
          onRequestDeleteSource={(source) => {
            setDrawerOpen(false);
            setDeleting(source);
          }}
          mailboxDrawer={mailboxDrawer}
          mailAvailable={mailAvailable}
          onCloseMailboxDrawer={() => setMailboxDrawer(null)}
          onRequestDeleteMailbox={(account) => {
            setMailboxDrawer(null);
            setDeletingMailbox(account);
          }}
          onMailboxSaved={() => refreshMailboxes().then(loadRulesAndPaused)}
          resettingAccount={resettingAccount}
          resetting={resetting}
          onCancelReset={() => setResettingAccount(null)}
          onConfirmReset={() => void handleResetCursors()}
          deletingMailbox={deletingMailbox}
          mailboxDeleteBusy={mailboxDeleteBusy}
          onCancelDeleteMailbox={() => setDeletingMailbox(null)}
          onConfirmDeleteMailbox={() => void handleDeleteMailbox()}
          qrSource={qrSource}
          onCloseQr={() => setQrSource(null)}
          deleting={deleting}
          deleteBusy={deleteBusy}
          onCancelDelete={() => setDeleting(null)}
          onConfirmDelete={() => void handleDelete()}
        />
      </div>
    </SourceRuleContext>
  );
}
