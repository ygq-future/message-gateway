import { Badge, Button, Checkbox, useI18n } from '@mg/ui';
import { PlugZap, X } from 'lucide-react';
import type { MailMonitoring, ProbeFolder } from './api';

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
