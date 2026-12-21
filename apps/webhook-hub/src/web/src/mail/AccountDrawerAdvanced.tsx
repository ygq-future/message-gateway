import { FormField, Input, Switch, useI18n } from '@mg/ui';
import { ProxyFields } from '../components/ProxyFields';
import type { AccountFormState } from './presentation';

export interface AccountDrawerAdvancedProps {
  open: boolean;
  onToggle: (open: boolean) => void;
  form: AccountFormState;
  globalProxyUrl: string | null;
  onChange: (updater: (prev: AccountFormState) => AccountFormState) => void;
}

export function AccountDrawerAdvanced({
  open,
  onToggle,
  form,
  globalProxyUrl,
  onChange,
}: AccountDrawerAdvancedProps) {
  const { t } = useI18n();
  return (
    <details
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
      className="rounded-md border border-border bg-canvas/40"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 [&::-webkit-details-marker]:hidden">
        <span className="text-xs font-medium text-fg">{t('collector.accounts.form.advanced')}</span>
        <span className="text-[11px] text-fg-muted">
          {t('collector.accounts.form.advancedHint')}
        </span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-border p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            label={t('collector.accounts.form.name')}
            htmlFor="account-name"
            hint={t('collector.accounts.form.nameHint')}
          >
            {({ id }) => (
              <Input
                id={id}
                value={form.name}
                onChange={(event) => onChange((prev) => ({ ...prev, name: event.target.value }))}
              />
            )}
          </FormField>
          <FormField
            label={t('collector.accounts.form.username')}
            htmlFor="account-username"
            hint={t('collector.accounts.form.usernameHint')}
          >
            {({ id }) => (
              <Input
                id={id}
                autoComplete="off"
                data-bwignore="true"
                data-1p-ignore="true"
                data-lpignore="true"
                value={form.username}
                mono
                onChange={(event) =>
                  onChange((prev) => ({ ...prev, username: event.target.value }))
                }
              />
            )}
          </FormField>
        </div>

        <FormField
          label={t('collector.accounts.form.imapHost')}
          htmlFor="account-imap-host"
          required={form.providerPreset === 'custom'}
          hint={t('collector.accounts.form.imapHostHint')}
        >
          {({ id }) => (
            <Input
              id={id}
              value={form.imapHost}
              mono
              onChange={(event) => onChange((prev) => ({ ...prev, imapHost: event.target.value }))}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[120px_1fr]">
          <FormField
            label={t('collector.accounts.form.imapPort')}
            htmlFor="account-imap-port"
            required
          >
            {({ id }) => (
              <Input
                id={id}
                value={form.imapPort}
                inputMode="numeric"
                mono
                onChange={(event) =>
                  onChange((prev) => ({ ...prev, imapPort: event.target.value }))
                }
              />
            )}
          </FormField>
          <div className="flex min-h-8 items-center pb-0.5">
            <Switch
              checked={form.imapSecure}
              label={t('collector.accounts.form.imapSecure')}
              onCheckedChange={(checked) => onChange((prev) => ({ ...prev, imapSecure: checked }))}
            />
          </div>
        </div>

        <ProxyFields
          mode={form.proxyMode}
          url={form.proxyUrl}
          onModeChange={(proxyMode) => onChange((prev) => ({ ...prev, proxyMode }))}
          onUrlChange={(proxyUrl) => onChange((prev) => ({ ...prev, proxyUrl }))}
          globalUrl={globalProxyUrl}
          fieldId="account-proxy-url"
        />
      </div>
    </details>
  );
}
