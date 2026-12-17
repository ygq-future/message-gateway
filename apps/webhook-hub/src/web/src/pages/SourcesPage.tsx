import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { Badge, Button, ConfirmDialog, PageHeader, Skeleton, useI18n, useToast } from '@mg/ui';
import { ArrowUpRight, ChevronDown, Mail, Plus, RefreshCw, Webhook } from 'lucide-react';
import { ActionMenu } from '../components/source/ActionMenu';
import { mailboxListIdentity } from '../components/routing/selection';
import { SourceActions } from '../components/source/SourceActions';
import {
  hubApi,
  formatTimestamp,
  type AdminSource,
  type AuditListItem,
  type InternalMailbox,
  type OverviewResponse,
  type SourceNotificationSummary,
} from '../api';
import { auditOutcome, OUTCOME_TONE, publicHookUrl } from '../presentation';
import { MailboxDrawer } from '../components/MailboxDrawer';
import { IngressQrDialog } from '../components/network/IngressQr';
import { useIngressBaseUrl } from '../components/network/model';
import { SourceNotificationControls } from '../components/source/SourceNotificationControls';
import { SourceDrawer } from '../components/SourceDrawer';

import {
  collectorApi,
  type MailAccount,
  type MailAccountSnapshot,
  type MailProviderPreset,
} from '../mail/api';
import { AccountDrawer, MonitoringBadge } from '../mail/AccountDrawer';
const rowLayout =
  'grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_2.5rem_2rem] items-center gap-1 px-2 sm:px-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.3fr)_4rem_2rem] md:gap-3';

export function SourcesPage({
  onOpenRule,
  onNavigate,
}: {
  onOpenRule?: (ruleId: string) => void;
  onNavigate?: (target: 'audits' | 'settings' | 'destinations') => void;
} = {}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [sources, setSources] = useState<AdminSource[]>([]);
  const [mailboxes, setMailboxes] = useState<MailAccountSnapshot | null>(null);
  const [destinations, setDestinations] = useState<ChannelAliasSummary[]>([]);
  const [notifications, setNotifications] = useState<Record<string, SourceNotificationSummary>>({});
  const [mailboxLoading, setMailboxLoading] = useState(true);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [recent, setRecent] = useState<AuditListItem[]>([]);
  const [summaryError, setSummaryError] = useState(false);
  const [notificationsReady, setNotificationsReady] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSource | null>(null);
  const [mailboxDrawerOpen, setMailboxDrawerOpen] = useState(false);
  const [editingMailbox, setEditingMailbox] = useState<{
    account: MailAccount;
    presets: MailProviderPreset[];
    proxy: string | null;
  } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resettingAccount, setResettingAccount] = useState<MailAccount | null>(null);
  const [deletingMailbox, setDeletingMailbox] = useState<InternalMailbox | null>(null);
  const [mailboxDeleteBusy, setMailboxDeleteBusy] = useState(false);
  const [deleting, setDeleting] = useState<AdminSource | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [qrSource, setQrSource] = useState<AdminSource | null>(null);
  useIngressBaseUrl();

  const notifyRequest = useRef(0);
  const mailRequest = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const loadNotificationsAndDestinations = useCallback(() => {
    const id = ++notifyRequest.current;
    return Promise.allSettled([hubApi.listSourceNotifications(), hubApi.listDestinations()]).then(
      ([rules, targets]) => {
        if (id !== notifyRequest.current) return;
        setNotificationsReady(rules.status === 'fulfilled');
        setNotifications(rules.status === 'fulfilled' ? rules.value.notifications : {});
        setDestinations(targets.status === 'fulfilled' ? (targets.value.destinations ?? []) : []);
      },
    );
  }, []);
  const refreshMailboxes = useCallback(() => {
    const id = ++mailRequest.current;

    return collectorApi
      .listAccounts()
      .then((result) => {
        if (id === mailRequest.current) {
          setMailboxError(null);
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
      loadNotificationsAndDestinations(),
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
  }, [loadNotificationsAndDestinations, refreshMailboxes, refresh]);

  const handleDeleteMailbox = async () => {
    if (!deletingMailbox) return;
    setMailboxDeleteBusy(true);
    try {
      await hubApi.deleteMailbox(deletingMailbox.id);
      setDeletingMailbox(null);
      void refreshMailboxes().then(loadNotificationsAndDestinations);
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
      ref: 'mailbox:' + mail.id,
      mail,
      hook: null,
    })),
    ...sources.map((hook) => ({ ref: 'webhook:' + hook.key, mail: null, hook })),
  ];
  const empty = !loading && !mailboxLoading && !error && !rows.length;
  const addMailbox = () => {
    setEditingMailbox(null);
    setMailboxDrawerOpen(true);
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
  const addDestination = (created: ChannelAliasSummary) =>
    setDestinations((prev) => [...prev.filter((d) => d.id !== created.id), created]);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('hub.nav.sources')}
        sticky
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
      {error || mailboxError ? (
        <p role="alert" className="text-xs text-danger">
          {error ?? mailboxError}
        </p>
      ) : null}
      {!loading && !notificationsReady ? (
        <p role="alert" className="text-xs text-danger">
          {t('hub.home.unavailable')}
        </p>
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
      {loading && !rows.length ? <Skeleton className="h-32 w-full" /> : null}
      {rows.length ? (
        <section aria-label={t('hub.nav.sources')} className="min-w-0">
          {overview ? (
            <p className="mb-3 text-xs text-fg-muted tabular-nums">
              {t('hub.home.stats', {
                hours: overview.hours,
                received: overview.audits.ingress,
                sent: overview.audits.dispatched,
                filtered: overview.audits.filtered,
              })}
            </p>
          ) : null}
          <div className="divide-y divide-border rounded-lg border border-border bg-surface">
            <div
              className={
                rowLayout + ' hidden rounded-t-lg bg-subtle/60 py-2 text-xs text-fg-muted md:grid'
              }
            >
              <span>{t('hub.home.inbox')}</span>
              <span className="px-1.5">{t('hub.home.mode')}</span>
              <span className="px-1.5">{t('hub.home.target')}</span>
              <span className="text-center">{t('hub.home.active')}</span>
            </div>
            {rows.map((row) => {
              const { mail, hook, ref } = row;
              const item = mail ?? hook;
              const name = item.name;
              const Icon = mail ? Mail : Webhook;
              const edit = () => {
                if (mail) {
                  void Promise.all([collectorApi.listPresets(), collectorApi.getSettings()])
                    .then(([p, s]) => {
                      setEditingMailbox({
                        account: mail,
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
                } else {
                  setEditing(hook);
                  setDrawerOpen(true);
                }
              };
              const problem = mail?.lastPollStatus === 'error';
              const summary = notifications[ref];
              const identity = mail
                ? mailboxListIdentity(mail)
                : { primary: item.name, customName: null };
              const readOnly = !notificationsReady || loading || (!!mail && !mailAvailable);
              return (
                <div key={ref} className={rowLayout + ' py-3 hover:bg-subtle/30'}>
                  <button
                    type="button"
                    className="col-span-full flex min-w-0 items-center gap-2 rounded-md py-1 text-left focus-visible:outline-accent md:col-span-1"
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
                        <span className="block truncate text-xs text-fg-muted" title="Webhook">
                          Webhook
                        </span>
                      )}
                      {!item.enabled || problem ? (
                        <span className="block truncate text-xs text-warning">
                          {!item.enabled ? t('common.status.disabled') : t('hub.home.pollFailed')}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <SourceNotificationControls
                    sourceRef={ref}
                    sourceLabel={name}
                    summary={summary}
                    destinations={destinations}
                    onOpenRule={onOpenRule}
                    onDestinationCreated={addDestination}
                    onRefresh={loadNotificationsAndDestinations}
                  />
                  <SourceActions
                    row={row}
                    readOnly={readOnly}
                    mailAvailable={mailAvailable}
                    onEdit={edit}
                    onReset={setResettingAccount}
                    onDelete={() => {
                      if (mail) setDeletingMailbox(mail);
                      else setDeleting(hook);
                    }}
                    onQr={setQrSource}
                    onUpdate={(saved) =>
                      setSources((prev) => prev.map((s) => (s.id === saved.id ? saved : s)))
                    }
                    onPoll={refreshMailboxes}
                  />
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
      {!empty && (recent.length || summaryError) ? (
        <section className="min-w-0">
          <div className="mb-1 flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t('hub.home.recent')}</h2>
            <Button
              size="sm"
              variant="ghost"
              className="text-accent"
              onClick={() => onNavigate?.('audits')}
            >
              {t('hub.home.all')}
            </Button>
          </div>
          {summaryError ? (
            <p role="alert" className="text-xs text-warning">
              {t('common.form.unavailable')}
            </p>
          ) : null}
          {recent.map((message) => {
            const outcome = auditOutcome(message);
            return (
              <div
                key={message.id}
                className="flex min-w-0 items-center gap-3 border-t border-border/70 py-2.5 text-xs"
              >
                <time
                  className="hidden shrink-0 text-fg-muted tabular-nums sm:block"
                  dateTime={message.receivedAt}
                >
                  {formatTimestamp(message.receivedAt, locale)}
                </time>
                <span className="w-1/5 truncate text-fg-muted">
                  {message.sourceMailbox ??
                    sources.find((s) => s.key === message.sourceKey)?.name ??
                    message.sourceKey}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {message.subject || t('hub.audits.noSubject')}
                </span>
                <Badge tone={OUTCOME_TONE[outcome]}>{t(`hub.audits.outcome.${outcome}`)}</Badge>
              </div>
            );
          })}
        </section>
      ) : null}
      {drawerOpen ? (
        <SourceDrawer
          key={editing?.id ?? 'new'}
          open={drawerOpen}
          source={editing}
          notificationSummary={editing ? notifications[`webhook:${editing.key}`] : undefined}
          destinations={destinations}
          onDestinationCreated={addDestination}
          onOpenChange={setDrawerOpen}
          onSaved={(saved) => {
            setSources((prev) => {
              const index = prev.findIndex((row) => row.id === saved.id);
              if (index === -1) return [...prev, saved];
              return prev.map((row) => (row.id === saved.id ? saved : row));
            });
            void loadNotificationsAndDestinations();
            setDrawerOpen(false);
          }}
        />
      ) : null}

      {editingMailbox && (
        <AccountDrawer
          open
          editingAccount={editingMailbox.account}
          presets={editingMailbox.presets}
          globalProxyUrl={editingMailbox.proxy}
          onOpenChange={(open) => {
            if (!open) setEditingMailbox(null);
          }}
          onSaved={refreshMailboxes}
        />
      )}
      <ConfirmDialog
        open={resettingAccount !== null}
        onOpenChange={(open) => {
          if (!open) setResettingAccount(null);
        }}
        title={t('collector.accounts.resetCursorsTitle')}
        description={
          resettingAccount?.firstSyncPolicy === 'latest_n'
            ? t('collector.accounts.resetCursorsLatest', {
                name: resettingAccount.name,
                count: resettingAccount.latestN,
              })
            : t('collector.accounts.resetCursorsDesc', { name: resettingAccount?.name ?? '' })
        }
        confirmLabel={t('collector.accounts.resetCursors')}
        loading={resetting}
        onConfirm={handleResetCursors}
      />
      {mailboxDrawerOpen ? (
        <MailboxDrawer
          open={mailboxDrawerOpen}
          mailbox={null}
          destinations={destinations}
          onDestinationCreated={addDestination}
          onOpenChange={setMailboxDrawerOpen}
          onSaved={() => {
            void refreshMailboxes().then(loadNotificationsAndDestinations);
            setMailboxDrawerOpen(false);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={deletingMailbox !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingMailbox(null);
        }}
        title={t('common.action.delete')}
        description={t('hub.sources.mailbox.deleteConfirm', { name: deletingMailbox?.name ?? '' })}
        variant="danger"
        loading={mailboxDeleteBusy}
        onConfirm={handleDeleteMailbox}
      />

      <IngressQrDialog
        open={qrSource !== null}
        onOpenChange={(open) => {
          if (!open) setQrSource(null);
        }}
        url={qrSource ? publicHookUrl(qrSource.key) : ''}
        title={t('hub.network.qrTitle')}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t('common.action.delete')}
        description={t('hub.sources.deleteConfirm', { name: deleting?.name ?? '' })}
        variant="danger"
        loading={deleteBusy}
        onConfirm={handleDelete}
      />
    </div>
  );
}
