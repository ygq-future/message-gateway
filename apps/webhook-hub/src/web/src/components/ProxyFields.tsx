import type { ProxyMode } from '@mg/shared';
import { FormField, Input, RadioGroup, useI18n } from '@mg/ui';
import { redactProxyUrlCredentials } from '../mail/presentation';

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
        <span className="truncate font-mono text-xs text-fg-muted">
          {redactProxyUrlCredentials(globalUrl)}
        </span>
      ) : null}
      {mode === 'custom' ? (
        <FormField label={t('gateway.providers.field.proxyUrl')} htmlFor={fieldId} required>
          {({ id }) => (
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
            />
          )}
        </FormField>
      ) : null}
    </div>
  );
}
