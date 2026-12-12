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
import { Copy, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { hubApi, formatTimestamp, type AdminSource } from '../api';
import { copyText, publicHookUrl } from '../presentation';
import { SourceDrawer } from '../components/SourceDrawer';

export function SourcesPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [sources, setSources] = useState<AdminSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminSource | null>(null);
  const [deleting, setDeleting] = useState<AdminSource | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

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
    return () => {
      active = false;
    };
  }, [t]);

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
    mail_collector: t('hub.sources.adapter.mailCollector'),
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
              onClick={() => {
                setLoading(true);
                setError(null);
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
              }}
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
