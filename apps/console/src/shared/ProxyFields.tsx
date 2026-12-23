import { api } from '../api';
import type { ProxyMode } from '@mg/shared';
import type { ProxyStatusEntry } from '@mg/shared/contracts';
import { redactProxyCredentials } from '@mg/shared/proxy';
import { Badge, Button, FormField, Input, RadioGroup, useI18n } from '@mg/ui';
import { Activity } from 'lucide-react';
import { useServerEvent } from '../api/events-context';
import { useAsyncResource } from './use-async-resource';
import { useProxyProbe } from './use-proxy-probe';

interface ProxyFieldsProps {
  mode: ProxyMode;
  url: string;
  onModeChange: (mode: ProxyMode) => void;
  onUrlChange: (url: string) => void;
  globalUrl?: string | null;
  fieldId?: string;
}

export function ProxyFields({
  mode,
  url,
  onModeChange,
  onUrlChange,
  globalUrl,
  fieldId,
}: ProxyFieldsProps) {
  const { t } = useI18n();
  const label = t('gateway.providers.field.proxyMode');
  const proxyProbe = useProxyProbe();

  const redactedGlobalUrl = globalUrl ? redactProxyCredentials(globalUrl) : null;

  const { data: globalEntry, setData: setGlobalEntry } = useAsyncResource<ProxyStatusEntry | null>(
    async () => {
      const snap = await api.network.getProxyStatus();
      return snap.entries.find((e) => e.proxyUrl === redactedGlobalUrl) ?? null;
    },
    {
      enabled: mode === 'inherit' && Boolean(redactedGlobalUrl),
      key: redactedGlobalUrl,
    },
  );

  useServerEvent('proxy.status', (event) => {
    if (mode !== 'inherit' || !redactedGlobalUrl) return;
    setGlobalEntry(event.snapshot.entries.find((e) => e.proxyUrl === redactedGlobalUrl) ?? null);
  });

  const activeGlobalEntry =
    mode === 'inherit' && redactedGlobalUrl && globalEntry?.proxyUrl === redactedGlobalUrl
      ? globalEntry
      : null;

  const activeResult = proxyProbe.resultFor(url);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-fg">{label}</span>
        <RadioGroup<ProxyMode>
          aria-label={label}
          value={mode}
          onValueChange={onModeChange}
          options={[
            { value: 'inherit', label: t('gateway.providers.proxyInherit') },
            { value: 'direct', label: t('gateway.providers.proxyDirect') },
            { value: 'custom', label: t('gateway.providers.proxyCustom') },
          ]}
        />
      </div>
      {mode === 'inherit' && globalUrl ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-mono text-xs text-fg-muted">
            {redactProxyCredentials(globalUrl)}
          </span>
          {activeGlobalEntry && activeGlobalEntry.state !== 'unknown' ? (
            <Badge tone={activeGlobalEntry.state === 'healthy' ? 'success' : 'danger'} dot>
              {activeGlobalEntry.state === 'healthy'
                ? t('gateway.providers.proxyGlobalHealthy', {
                    latencyMs: activeGlobalEntry.latencyMs,
                  })
                : t('gateway.providers.proxyGlobalUnhealthy', {
                    error: activeGlobalEntry.error ?? '',
                  })}
            </Badge>
          ) : null}
        </div>
      ) : null}
      {mode === 'custom' ? (
        <div className="flex flex-col gap-1.5">
          <FormField label={t('gateway.providers.field.proxyUrl')} htmlFor={fieldId} required>
            {({ id }) => (
              <div className="flex items-center gap-2">
                <Input
                  id={id}
                  type="url"
                  mono
                  required
                  value={url}
                  onChange={(event) => onUrlChange(event.target.value)}
                  placeholder={t('gateway.providers.field.proxyUrlPlaceholder')}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="min-w-0 flex-1"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={proxyProbe.testing}
                  disabled={!url.trim()}
                  leadingIcon={<Activity className="size-3.5" />}
                  onClick={() => void proxyProbe.probe(url)}
                >
                  {t('gateway.providers.action.testProxy')}
                </Button>
              </div>
            )}
          </FormField>
          {activeResult ? (
            <p
              role="status"
              className={activeResult.ok ? 'text-xs text-success' : 'text-xs text-danger'}
            >
              {activeResult.ok
                ? t('gateway.providers.proxyHealthy', { latencyMs: activeResult.latencyMs })
                : t('gateway.providers.proxyUnhealthy', { error: activeResult.error ?? '' })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
