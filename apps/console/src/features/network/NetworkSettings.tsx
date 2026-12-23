import type { HubNetworkState, NetworkMode, NetworkUpdateInput } from '@mg/shared/contracts';
import { api } from '../../api';
import { useCallback, useEffect, useMemo, useState, type SubmitEvent } from 'react';
import {
  Badge,
  Button,
  FormField,
  Input,
  RadioGroup,
  Select,
  Skeleton,
  drawerDraftsEqual,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import {
  ArrowUpRight,
  Copy,
  Globe,
  QrCode,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  Wifi,
} from 'lucide-react';
import { sectionPath } from '@mg/ui';
import { navigateAppPath } from '../../shared/navigation';
import { copyText, hookUrlFor, setIngressBaseUrl } from '../../shared/presentation';
import { IngressQrDialog } from './IngressQr';
import {
  decodeInterface,
  draftFromState,
  encodeInterface,
  previewIngressUrls,
  type NetworkDraft,
} from './model';

export function NetworkSettings() {
  const { t } = useI18n();
  const toast = useToast();
  const [state, setState] = useState<HubNetworkState | null>(null);
  const [draft, setDraft] = useState<NetworkDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [qrUrl, setQrUrl] = useState<string | null>(null);

  const dirty = useMemo(
    () => state !== null && draft !== null && !drawerDraftsEqual(draft, draftFromState(state)),
    [state, draft],
  );

  const applyState = useCallback((next: HubNetworkState) => {
    setState(next);
    setDraft(draftFromState(next));
    setIngressBaseUrl(next.publicBaseUrl);
  }, []);

  const saveForm = useFormSubmission<[], void>({
    isDirty: dirty,
    allowCleanSubmit: false,
    onSubmit: async () => {
      if (!state || !draft) return;
      const port = Number(draft.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        saveForm.setError(t('hub.network.error.port'));
        return;
      }
      const selected = draft.mode === 'lan' ? decodeInterface(draft.interfaceValue) : null;
      if (draft.mode === 'lan' && !selected) {
        saveForm.setError(t('hub.network.error.nicRequired'));
        return;
      }
      if (draft.mode === 'custom' && !draft.customBindHost.trim()) {
        saveForm.setError(t('hub.network.error.bindHostRequired'));
        return;
      }

      const payload: NetworkUpdateInput = {
        mode: draft.mode,
        port,
        interfaceName: selected?.interfaceName ?? null,
        address: selected?.address ?? null,
        customBindHost: draft.mode === 'custom' ? draft.customBindHost.trim() : null,
        externalBaseUrl: draft.externalBaseUrl.trim() || null,
      };
      const response = await api.network.update(payload);
      applyState(response.network);
      toast.notify({ tone: 'success', title: t('hub.network.saved') });
    },
    onError: (err) =>
      t('hub.network.saveFailed', {
        message: err instanceof Error ? err.message : String(err),
      }),
  });
  const saving = saveForm.submitting;
  const error = saveForm.error;
  const setError = saveForm.setError;

  useEffect(() => {
    let active = true;
    api.network
      .get()
      .then((response) => {
        if (active) applyState(response.network);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.network.loadFailed', {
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
    // The i18n translator identity changes with locale; reloading keeps error text localized.
  }, [t, applyState, setError]);

  const refreshInterfaces = async () => {
    setError(null);
    try {
      applyState((await api.network.get()).network);
      toast.notify({ tone: 'success', title: t('hub.network.refreshed') });
    } catch (err) {
      setError(
        t('hub.network.loadFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const patch = (next: Partial<NetworkDraft>) =>
    setDraft((prev) => (prev ? { ...prev, ...next } : prev));

  const save = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void saveForm.submit();
  };

  if (loading) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-24 w-full" />
      </section>
    );
  }

  if (!state || !draft) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Wifi className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('hub.network.title')}</h2>
        </div>
        <p role="alert" className="text-xs text-danger">
          {error ?? t('hub.network.loadFailed', { message: '' })}
        </p>
        <Button size="sm" variant="outline" onClick={() => void refreshInterfaces()}>
          {t('hub.network.retry')}
        </Button>
      </section>
    );
  }

  const previews = previewIngressUrls(state, draft);
  const previewBaseUrl = previews[0]?.baseUrl ?? '';
  const previewRows =
    previews.length > 1
      ? previews.map((preview) => ({
          key: preview.label,
          label: `${t('hub.network.sampleUrl')} · ${preview.label}`,
          value: hookUrlFor(preview.baseUrl, 'sample-source'),
        }))
      : [
          { key: 'base', label: t('hub.network.baseUrl'), value: previewBaseUrl },
          {
            key: 'sample',
            label: t('hub.network.sampleUrl'),
            value: hookUrlFor(previewBaseUrl, 'sample-source'),
          },
        ];
  const lanActive = draft.mode !== 'loopback';

  const copy = async (value: string) => {
    const copied = await copyText(value);
    toast.notify({
      tone: copied ? 'success' : 'error',
      title: copied ? t('hub.network.copied') : t('hub.network.copyFailed'),
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Wifi className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">{t('hub.network.title')}</h2>
            <p className="text-xs text-fg-muted">{t('hub.network.desc')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={state.stale ? 'warning' : 'success'} dot mono>
            {state.stale ? t('hub.network.staleBadge') : state.bindHost}
          </Badge>
          {state.restartRequired ? <Badge tone="warning">{t('hub.network.restart')}</Badge> : null}
        </div>
      </div>

      {state.stale ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft p-3 text-xs text-fg"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <span>{t('hub.network.stale')}</span>
            <div>
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<RefreshCw className="size-3.5" />}
                onClick={() => void refreshInterfaces()}
              >
                {t('hub.network.refresh')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {state.restartRequired ? (
        <p className="text-xs text-warning">{t('hub.network.restartHint')}</p>
      ) : null}

      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <FormField label={t('hub.network.mode')} asGroup>
          {() => (
            <RadioGroup<NetworkMode>
              value={draft.mode}
              options={[
                {
                  value: 'loopback',
                  label: t('hub.network.mode.loopback'),
                  description: t('hub.network.mode.loopbackDesc'),
                },
                {
                  value: 'lan',
                  label: t('hub.network.mode.lan'),
                  description: t('hub.network.mode.lanDesc'),
                },
                {
                  value: 'all',
                  label: t('hub.network.mode.all'),
                  description: t('hub.network.mode.allDesc'),
                },
                {
                  value: 'custom',
                  label: t('hub.network.mode.custom'),
                  description: t('hub.network.mode.customDesc'),
                },
              ]}
              onValueChange={(mode) =>
                patch({
                  mode,
                  externalBaseUrl: mode === 'loopback' ? '' : draft.externalBaseUrl,
                })
              }
              aria-label={t('hub.network.mode')}
            />
          )}
        </FormField>

        {draft.mode === 'lan' ? (
          <FormField label={t('hub.network.nic')} hint={t('hub.network.nicHint')}>
            {({ id }) => (
              <div className="flex flex-col gap-2">
                <Select
                  id={id}
                  value={draft.interfaceValue || null}
                  options={state.interfaces.map((item) => ({
                    value: encodeInterface(item),
                    label: `${item.name} · ${item.address}`,
                  }))}
                  placeholder={t('hub.network.nicPlaceholder')}
                  disabled={state.interfaces.length === 0}
                  onValueChange={(value) => patch({ interfaceValue: value })}
                />
                {state.interfaces.length === 0 ? (
                  <p className="text-xs text-warning">{t('hub.network.nicEmpty')}</p>
                ) : null}
              </div>
            )}
          </FormField>
        ) : null}

        {draft.mode === 'custom' ? (
          <FormField label={t('hub.network.bindHost')} hint={t('hub.network.bindHostHint')}>
            {({ id }) => (
              <Input
                id={id}
                value={draft.customBindHost}
                onChange={(event) => patch({ customBindHost: event.target.value })}
                placeholder={t('hub.network.bindHostPlaceholder')}
                className="font-mono"
              />
            )}
          </FormField>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('hub.network.port')} hint={t('hub.network.portHint')}>
            {({ id }) => (
              <Input
                id={id}
                value={draft.port}
                inputMode="numeric"
                onChange={(event) => patch({ port: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          {draft.mode !== 'loopback' ? (
            <FormField label={t('hub.network.externalUrl')} hint={t('hub.network.externalUrlHint')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.externalBaseUrl}
                  onChange={(event) => patch({ externalBaseUrl: event.target.value })}
                  placeholder={t('hub.network.externalUrlPlaceholder')}
                  className="font-mono"
                />
              )}
            </FormField>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" loading={saving} disabled={!saveForm.canSubmit}>
            {t('hub.network.save')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            leadingIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void refreshInterfaces()}
          >
            {t('hub.network.refresh')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            trailingIcon={<ArrowUpRight className="size-3.5" />}
            onClick={() => navigateAppPath(sectionPath('sources'))}
          >
            {t('hub.network.manageSources')}
          </Button>
        </div>
      </form>

      <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-3">
        <div className="flex items-center gap-2">
          <Globe className="size-4 text-fg-muted" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-fg">{t('hub.network.preview')}</h3>
        </div>
        {previews.length > 1 ? (
          <p className="text-[11px] text-fg-muted">{t('hub.network.allUrlsHint')}</p>
        ) : null}
        {previewRows.map((row) => (
          <div key={row.key} className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-fg-muted">{row.label}</span>
            <div className="flex items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate rounded border border-border bg-surface px-2 py-1.5 font-mono text-[11px] text-fg">
                {row.value}
              </code>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t('hub.network.copy')}
                onClick={() => void copy(row.value)}
              >
                <Copy className="size-3.5" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t('hub.network.qr')}
                onClick={() => setQrUrl(row.value)}
              >
                <QrCode className="size-3.5" />
              </Button>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="flex items-start gap-2 text-xs text-fg-muted">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{t('hub.network.isolation')}</span>
        </p>
        {lanActive ? (
          <p className="flex items-start gap-2 text-xs text-fg-muted">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
            <span>{t('hub.network.firewall', { port: draft.port })}</span>
          </p>
        ) : null}
        {draft.mode === 'all' ? (
          <p className="flex items-start gap-2 text-xs text-warning">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('hub.network.allExposure')}</span>
          </p>
        ) : null}
        {draft.mode === 'custom' ? (
          <p className="flex items-start gap-2 text-xs text-warning">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('hub.network.customExposure')}</span>
          </p>
        ) : null}
      </div>

      <IngressQrDialog
        open={qrUrl !== null}
        onOpenChange={(open) => {
          if (!open) setQrUrl(null);
        }}
        url={qrUrl ?? ''}
        title={t('hub.network.qrTitle')}
      />
    </section>
  );
}
