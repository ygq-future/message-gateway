import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  ConfirmDialog,
  PageHeader,
  ResponsiveTable,
  Switch,
  openModule,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import { Copy, ExternalLink, Pencil, Plus, QrCode, RefreshCw, Trash2 } from 'lucide-react';
import { hubApi, formatTimestamp, type AdminSource, type MailboxDiscovery } from '../api';
import { copyText, publicHookUrl } from '../presentation';
import { IngressQrDialog } from '../components/network/IngressQr';
import { useIngressBaseUrl } from '../components/network/model';
import { SourceDrawer } from '../components/SourceDrawer';

export function SourcesPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [sources, setSources] = useState<AdminSource[]>([]);
  const [mailboxes, setMailboxes] = useState<MailboxDiscovery | null>(null);
  const [mailboxLoading, setMailboxLoading] = useState(true);
  const [mailboxError, setMailboxError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSource | null>(null);
  const [deleting, setDeleting] = useState<AdminSource | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [qrSource, setQrSource] = useState<AdminSource | null>(null);
  useIngressBaseUrl();

  useEffect(() => {
    let active = true;
    hubApi
      .listSources()
      .then((response) => {
        if (active) setSources(response.sources);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.sources.loadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    hubApi
      .listMailboxes()
      .then((response) => {
        if (active) setMailboxes(response);
      })
      .catch((err: unknown) => {
        if (active) {
          setMailboxes(null);
          setMailboxError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (active) setMailboxLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const refreshMailboxes = () => {
    setMailboxLoading(true);
    setMailboxError(null);
    void hubApi
      .listMailboxes(true)
      .then((response) => setMailboxes(response))
      .catch((err: unknown) => {
        setMailboxes(null);
        setMailboxError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setMailboxLoading(false));
  };

  const refreshAll = () => {
    setLoading(true);
    setError(null);
    refreshMailboxes();
    void hubApi
      .listSources()
      .then((response) => setSources(response.sources))
      .catch((err: unknown) =>
        setError(
          t('hub.sources.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        ),
      )
      .finally(() => setLoading(false));
  };

  const toggleSource = async (source: AdminSource, enabled: boolean) => {
    setBusyId(source.id);
    try {
      const response = await hubApi.updateSource(source.id, { enabled });
      setSources((prev) => prev.map((row) => (row.id === source.id ? response.source : row)));
      toast.notify({ tone: 'success', title: t('hub.sources.toggleToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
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

  const adapterLabels: Record<AdminSource['adapter']['type'], string> = {
    android_income_sms_gateway_webhook: t('hub.sources.adapter.android'),
    generic_json: t('hub.sources.adapter.genericJson'),
    generic_form: t('hub.sources.adapter.genericForm'),
    generic_text: t('hub.sources.adapter.genericText'),
  };
  const authLabels: Record<AdminSource['auth']['type'], string> = {
    none: t('hub.sources.auth.none'),
    bearer: t('hub.sources.auth.bearer'),
    header_token: t('hub.sources.auth.headerToken'),
    query_token: t('hub.sources.auth.queryToken'),
    hmac: t('hub.sources.auth.hmac'),
  };

  const columns: TableColumn<AdminSource>[] = [
    {
      key: 'name',
      header: t('hub.sources.col.name'),
      mobilePrimary: true,
      cell: (source) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[13px] font-medium text-fg">{source.name}</span>
          <span className="truncate font-mono text-[11px] text-fg-muted">{source.key}</span>
        </div>
      ),
    },
    {
      key: 'adapter',
      header: t('hub.sources.col.adapter'),
      cell: (source) => (
        <span className="text-xs text-fg">{adapterLabels[source.adapter.type]}</span>
      ),
    },
    {
      key: 'auth',
      header: t('hub.sources.col.auth'),
      cell: (source) => (
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-fg">{authLabels[source.auth.type]}</span>
          {source.hasAuthSecret ? (
            <Badge tone="success" dot>
              {t('hub.sources.auth.hasSecret')}
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: 'rateLimit',
      header: t('hub.sources.col.rateLimit'),
      mono: true,
      cell: (source) => `${source.rateLimit.limit} / ${source.rateLimit.windowSeconds}s`,
    },
    {
      key: 'status',
      header: t('hub.sources.col.status'),
      cell: (source) => (
        <Switch
          checked={source.enabled}
          disabled={busyId === source.id}
          onCheckedChange={(checked) => {
            void toggleSource(source, checked);
          }}
          aria-label={`${source.name} ${t('hub.sources.field.enabled')}`}
        />
      ),
    },
    {
      key: 'updated',
      header: t('hub.sources.col.updated'),
      cell: (source) => (
        <span className="text-xs text-fg-muted">{formatTimestamp(source.updatedAt, locale)}</span>
      ),
      hideOnMobile: true,
    },
    {
      key: 'actions',
      header: t('hub.sources.col.actions'),
      isAction: true,
      cell: (source) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('hub.sources.action.copyUrl')}
            onClick={() => {
              void copyText(publicHookUrl(source.key)).then((copied) => {
                if (copied) toast.notify({ tone: 'success', title: t('hub.sources.urlCopied') });
              });
            }}
          >
            <Copy className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('hub.network.qr')}
            onClick={() => setQrSource(source)}
          >
            <QrCode className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.edit')}
            onClick={() => {
              setEditing(source);
              setDrawerOpen(true);
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            onClick={() => setDeleting(source)}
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
        title={t('hub.sources.title')}
        meta={
          <Badge tone="neutral" mono>
            {t('hub.sources.count', { count: sources.length })}
          </Badge>
        }
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              onClick={refreshAll}
            >
              {t('common.action.refresh')}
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
              {t('hub.sources.add')}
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

      <section
        className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
        aria-labelledby="hub-internal-sources-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="hub-internal-sources-title" className="text-sm font-semibold text-fg">
                {t('hub.sources.internal.title')}
              </h2>
              <Badge tone={mailboxes?.paired ? 'success' : 'neutral'} dot>
                {mailboxes?.paired
                  ? t('hub.sources.internal.paired')
                  : t('hub.sources.internal.unpaired')}
              </Badge>
              <Badge tone="neutral" mono>
                {t('hub.sources.count', { count: mailboxes?.mailboxes.length ?? 0 })}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-fg-muted">{t('hub.sources.internal.desc')}</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<ExternalLink className="size-3.5" />}
            disabled={!mailboxes?.paired}
            onClick={() => openModule('mail-collector')}
          >
            {t('hub.sources.internal.manage')}
          </Button>
        </div>

        {mailboxError || mailboxes?.error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger">
            <span>
              {t('hub.sources.internal.loadFailed', {
                message: mailboxError ?? mailboxes?.error ?? '',
              })}
            </span>
            <Button size="sm" variant="ghost" onClick={refreshMailboxes}>
              {t('hub.sources.internal.retry')}
            </Button>
          </div>
        ) : null}

        {mailboxLoading ? (
          <p className="text-xs text-fg-muted">{t('hub.sources.internal.loading')}</p>
        ) : !mailboxes?.paired ? (
          mailboxError ? null : (
            <p className="text-xs text-fg-muted">{t('hub.sources.internal.unpairedHint')}</p>
          )
        ) : mailboxes.mailboxes.length === 0 ? (
          <p className="text-xs text-fg-muted">{t('hub.sources.internal.empty')}</p>
        ) : (
          <ul className="flex flex-col">
            {mailboxes.mailboxes.map((mailbox) => (
              <li
                key={mailbox.id}
                className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 py-2 first:border-t-0 first:pt-0"
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-fg">{mailbox.name}</span>
                    <Badge tone="neutral" mono>
                      {t('hub.sources.internal.readOnly')}
                    </Badge>
                    {!mailbox.enabled ? (
                      <Badge tone="warning">{t('hub.sources.field.enabled')}</Badge>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-fg-muted">
                    <span className="truncate font-mono">{mailbox.emailAddress}</span>
                    <span>·</span>
                    <span>
                      {t('hub.sources.internal.folders', { count: mailbox.folders.length })}
                    </span>
                    {mailbox.lastPolledAt ? (
                      <>
                        <span>·</span>
                        <span>
                          {t('hub.sources.internal.lastPolled', {
                            time: formatTimestamp(mailbox.lastPolledAt, locale),
                          })}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>
                <Badge
                  tone={
                    !mailbox.lastPollStatus
                      ? 'neutral'
                      : mailbox.lastPollStatus === 'error'
                        ? 'warning'
                        : 'success'
                  }
                  dot
                >
                  {mailbox.lastPollStatus ?? t('hub.sources.internal.neverPolled')}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold text-fg">{t('hub.sources.external.title')}</h2>
        <p className="text-xs text-fg-muted">{t('hub.sources.external.desc')}</p>
      </div>

      <ResponsiveTable
        columns={columns}
        rows={sources}
        getRowKey={(source) => source.id}
        caption={t('hub.sources.title')}
        loading={loading}
        emptyTitle={t('hub.sources.emptyTitle')}
        emptyDescription={t('hub.sources.emptyDesc')}
        emptyAction={
          <Button
            variant="primary"
            leadingIcon={<Plus className="size-3.5" />}
            onClick={() => {
              setEditing(null);
              setDrawerOpen(true);
            }}
          >
            {t('hub.sources.add')}
          </Button>
        }
        mobileStatusKey="status"
      />

      {drawerOpen ? (
        <SourceDrawer
          key={editing?.id ?? 'new'}
          open={drawerOpen}
          source={editing}
          onOpenChange={setDrawerOpen}
          onSaved={(saved) => {
            setSources((prev) => {
              const index = prev.findIndex((row) => row.id === saved.id);
              if (index === -1) return [...prev, saved];
              return prev.map((row) => (row.id === saved.id ? saved : row));
            });
            setDrawerOpen(false);
          }}
        />
      ) : null}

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
