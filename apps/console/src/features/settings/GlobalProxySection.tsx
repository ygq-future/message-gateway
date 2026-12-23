import type { HubSettings, ProxyHealthSnapshot } from '@mg/shared/contracts';
import { Badge, Button, FormField, Input, useFormSubmission, useI18n, useToast } from '@mg/ui';
import { Activity, Network } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { api, formatTimestamp } from '../../api';
import { useProxyProbe } from '../../shared/use-proxy-probe';

export interface GlobalProxySectionProps {
  settings: HubSettings | null;
  proxyStatus: ProxyHealthSnapshot | null;
  onSettingsChange: (next: HubSettings) => void;
  onProxyStatusChange: (next: ProxyHealthSnapshot) => void;
}

export function GlobalProxySection({
  settings,
  proxyStatus,
  onSettingsChange,
  onProxyStatusChange,
}: GlobalProxySectionProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [proxyUrlDraft, setProxyUrlDraft] = useState<string | null>(null);
  const proxyUrl = proxyUrlDraft ?? settings?.defaultProxyUrl ?? '';
  const proxyProbe = useProxyProbe();

  const proxyDirty =
    settings !== null && (proxyUrl.trim() || null) !== (settings.defaultProxyUrl ?? null);

  const proxyForm = useFormSubmission<[], void>({
    isDirty: proxyDirty,
    allowCleanSubmit: false,
    onSubmit: async () => {
      const trimmed = proxyUrl.trim() || null;
      if (trimmed) {
        const cachedOk = proxyProbe.resultFor(trimmed)?.ok === true;
        if (!cachedOk) {
          const check = await proxyProbe.probe(trimmed);
          if (!check) return;
          if (!check.ok) {
            proxyForm.setError(t('hub.settings.proxySaveWarn', { error: check.error ?? '' }));
            return;
          }
        }
      } else {
        proxyProbe.reset();
      }
      const response = await api.settings.update({ defaultProxyUrl: trimmed });
      onSettingsChange(response);
      setProxyUrlDraft(null);
      toast.notify({ tone: 'success', title: t('hub.settings.proxySaved') });
      const snap = await api.network.getProxyStatus().catch(() => null);
      if (snap) onProxyStatusChange(snap);
    },
  });

  const activeProbe = proxyProbe.resultFor(proxyUrl);

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void proxyForm.submit();
  };

  const handleTest = () => {
    proxyForm.setError(null);
    void proxyProbe.probe(proxyUrl);
  };

  const activeUrl = settings?.defaultProxyUrl;
  const statusEntry = activeUrl
    ? proxyStatus?.entries.find((e) => e.proxyUrl === activeUrl)
    : undefined;

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Network className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('hub.settings.proxyTitle')}</h2>
        </div>
        {!activeUrl ? (
          <Badge tone="neutral">{t('hub.settings.proxyDirect')}</Badge>
        ) : !statusEntry || statusEntry.state === 'unknown' ? (
          <Badge tone="neutral">{t('hub.settings.proxyUnknown')}</Badge>
        ) : (
          <Badge tone={statusEntry.state === 'healthy' ? 'success' : 'danger'} dot>
            {statusEntry.state === 'healthy'
              ? t('hub.settings.proxyHealthy', { latencyMs: statusEntry.latencyMs })
              : t('hub.settings.proxyUnhealthy', { error: statusEntry.error ?? '' })}
          </Badge>
        )}
      </div>
      <p className="text-xs text-fg-muted">{t('hub.settings.proxyDesc')}</p>
      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        <FormField label={t('hub.settings.proxyUrl')} hint={t('hub.settings.proxyHint')}>
          {({ id, describedBy }) => (
            <div className="flex items-center gap-2">
              <Input
                id={id}
                type="url"
                aria-describedby={describedBy}
                value={proxyUrl}
                onChange={(event) => {
                  setProxyUrlDraft(event.target.value);
                  proxyProbe.reset();
                }}
                placeholder={t('hub.settings.proxyUrlPlaceholder')}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="min-w-0 flex-1 font-mono"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={proxyProbe.testing}
                disabled={!proxyUrl.trim() || proxyForm.submitting}
                leadingIcon={<Activity className="size-3.5" />}
                onClick={handleTest}
              >
                {t('hub.settings.proxyTest')}
              </Button>
            </div>
          )}
        </FormField>
        {activeProbe ? (
          <p
            role="status"
            className={activeProbe.ok ? 'text-xs text-success' : 'text-xs text-danger'}
          >
            {activeProbe.ok
              ? t('hub.settings.proxyHealthy', { latencyMs: activeProbe.latencyMs })
              : t('hub.settings.proxyUnhealthy', { error: activeProbe.error ?? '' })}
          </p>
        ) : null}
        {proxyStatus?.checkedAt ? (
          <p className="text-[11px] text-fg-muted">
            {t('hub.settings.proxyLastChecked', {
              time: formatTimestamp(proxyStatus.checkedAt, locale),
            })}
          </p>
        ) : null}
        {proxyStatus?.lastAlert ? (
          <p className="text-[11px] text-fg-muted">
            {t(
              proxyStatus.lastAlert.usedDirectFallback
                ? 'hub.settings.proxyLastAlertDirect'
                : 'hub.settings.proxyLastAlert',
              {
                title: proxyStatus.lastAlert.title,
                ok: proxyStatus.lastAlert.deliveredCount,
                fail: proxyStatus.lastAlert.failedCount,
              },
            )}
          </p>
        ) : null}
        {proxyForm.error ? (
          <p role="alert" className="text-xs text-danger">
            {proxyForm.error}
          </p>
        ) : null}
        <div>
          <Button
            type="submit"
            size="sm"
            loading={proxyForm.submitting}
            disabled={!proxyForm.canSubmit || proxyProbe.testing}
          >
            {t('hub.settings.proxySave')}
          </Button>
        </div>
      </form>
    </section>
  );
}
