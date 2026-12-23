import type { MailMonitoringSnapshot as MailMonitoring, ProbeFolder } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  Switch,
  useI18n,
} from '@mg/ui';
import { PlugZap, X } from 'lucide-react';
import { ProxyFields } from '../../shared/ProxyFields';
import type { AccountFormState } from '../../shared/mail-presentation';

export interface AccountDrawerFoldersProps {
  folders: string[];
  probing: boolean;
  probeLatency: number | null;
  probeFolders: ProbeFolder[] | null;
  probeError: string | null;
  onProbe: () => void;
  onRemoveFolder: (folder: string) => void;
  onToggleFolder: (folderPath: string, checked: boolean) => void;
}

export function AccountDrawerFolders({
  folders,
  probing,
  probeLatency,
  probeFolders,
  probeError,
  onProbe,
  onRemoveFolder,
  onToggleFolder,
}: AccountDrawerFoldersProps) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-2 rounded-md border border-border bg-canvas/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-fg">{t('collector.accounts.form.folders')}</span>
        <Button
          id="account-probe-folders"
          type="button"
          size="sm"
          variant="outline"
          leadingIcon={<PlugZap className="size-3.5" />}
          loading={probing}
          onClick={onProbe}
        >
          {probing ? t('collector.accounts.form.probing') : t('collector.accounts.form.probe')}
        </Button>
      </div>
      <p className="text-[11px] leading-snug text-fg-muted">
        {t('collector.accounts.form.foldersHint')}
      </p>

      <div className="flex flex-wrap gap-1.5">
        {folders.map((folder) => (
          <span
            key={folder}
            className="inline-flex items-center gap-1 rounded border border-border bg-surface py-0.5 pr-1 pl-2 font-mono text-[11px] text-fg"
          >
            {folder}
            <button
              type="button"
              aria-label={t('collector.accounts.form.removeFolder', { folder })}
              className="inline-flex size-4 items-center justify-center rounded text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
              onClick={() => onRemoveFolder(folder)}
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>

      {probeLatency !== null ? (
        <Badge tone="success" mono>
          {t('collector.accounts.form.probeLatency', { ms: probeLatency })}
        </Badge>
      ) : null}

      {probeFolders ? (
        probeFolders.length === 0 ? (
          <p className="text-xs text-fg-muted">{t('collector.accounts.form.probeEmpty')}</p>
        ) : (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium tracking-wide text-fg-muted uppercase">
              {t('collector.accounts.form.probeFolders')}
            </span>
            <div className="grid max-h-56 grid-cols-1 gap-0.5 overflow-y-auto sm:grid-cols-2">
              {probeFolders.map((folder) => (
                <Checkbox
                  key={folder.path}
                  checked={folders.includes(folder.path)}
                  label={folder.path}
                  description={t('collector.accounts.form.folderMeta', {
                    exists: folder.exists,
                    uidNext: folder.uidNext,
                  })}
                  onCheckedChange={(checked) => onToggleFolder(folder.path, checked)}
                />
              ))}
            </div>
          </div>
        )
      ) : null}

      {probeError ? (
        <p role="alert" className="text-xs text-danger">
          {probeError}
        </p>
      ) : null}
    </section>
  );
}

export function MonitoringBadge({
  status,
}: {
  status: MailMonitoring | 'disabled' | 'unavailable' | 'waiting';
}) {
  const { t } = useI18n();
  if (typeof status !== 'string' && status.mode === 'idle') {
    return (
      <span title={status.folders.join(', ')}>
        <Badge tone="success" dot>
          {status.total === 1
            ? t('collector.accounts.monitoring.idle')
            : t('collector.accounts.monitoring.coverage', {
                count: status.folders.length,
                total: status.total,
              })}
        </Badge>
      </span>
    );
  }
  const mode = typeof status === 'string' ? status : status.mode;
  const tone =
    mode === 'error'
      ? 'danger'
      : mode === 'reconnecting' || mode === 'unavailable'
        ? 'warning'
        : 'neutral';
  return (
    <Badge tone={tone} dot>
      {t(`collector.accounts.monitoring.${mode}`)}
    </Badge>
  );
}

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
                {...PASSWORD_MANAGER_IGNORE}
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
