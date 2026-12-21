import { Button, Skeleton, useI18n } from '@mg/ui';
import { ChevronDown, Copy, Download, ExternalLink } from 'lucide-react';
import type { GuardInstallation } from '@mg/webhook-hub/guard';
import { formatBytes, type GuardBusy } from './guard-model';

export interface GuardInstallationPanelProps {
  installation: GuardInstallation | null;
  installationError: string | null;
  busy: GuardBusy;
  onDownload: () => void;
  onInstall: () => void;
  onCopyDirectory: () => void;
}

/**
 * Automatic download and manual file placement. Download streams the official source; install
 * only verifies files already present in the displayed server directory.
 */
export function GuardInstallationPanel({
  installation,
  installationError,
  busy,
  onDownload,
  onInstall,
  onCopyDirectory,
}: GuardInstallationPanelProps) {
  const { t } = useI18n();
  const actionsDisabled = busy !== null;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          leadingIcon={<Download className="size-3.5" />}
          loading={busy === 'download'}
          disabled={actionsDisabled}
          onClick={onDownload}
        >
          {t('hub.redaction.guard.install.auto')}
        </Button>
        <span className="text-[11px] leading-snug text-fg-muted">
          {t('hub.redaction.guard.install.autoHint')}
        </span>
      </div>

      <details className="group rounded-md border border-border bg-subtle/40">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
          {t('hub.redaction.guard.install.manual')}
          <ChevronDown
            className="size-3.5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="flex flex-col gap-3 border-t border-border px-3 py-3">
          <p className="text-[11px] leading-snug text-fg-muted">
            {t('hub.redaction.guard.install.manualHint')}
          </p>

          {installationError ? (
            <p role="alert" className="text-xs text-danger">
              {installationError}
            </p>
          ) : installation ? (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-fg">
                  {t('hub.redaction.guard.install.directory')}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 rounded border border-border bg-surface px-2 py-1 font-mono text-[11px] break-all text-fg-muted">
                    {installation.directory}
                  </code>
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<Copy className="size-3.5" />}
                    onClick={onCopyDirectory}
                  >
                    {t('hub.redaction.guard.install.copyDirectory')}
                  </Button>
                </div>
                <p className="text-[11px] leading-snug text-fg-muted">
                  {t('hub.redaction.guard.install.directoryHint')}
                </p>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-fg">
                  {t('hub.redaction.guard.install.files')}
                </span>
                <ul className="flex flex-col divide-y divide-border/70 overflow-hidden rounded-md border border-border bg-surface">
                  {installation.files.map((file) => (
                    <li
                      key={file.name}
                      className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                    >
                      <code className="min-w-0 font-mono break-all text-fg">{file.name}</code>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-fg-muted tabular-nums">
                          {formatBytes(file.size)}
                        </span>
                        <a
                          href={file.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium text-accent transition-colors hover:bg-subtle"
                        >
                          {t('hub.redaction.guard.install.download')}
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : (
            <Skeleton className="h-16 w-full" />
          )}

          <div>
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'install'}
              disabled={actionsDisabled}
              onClick={onInstall}
            >
              {t('hub.redaction.guard.install.detect')}
            </Button>
          </div>
        </div>
      </details>
    </div>
  );
}
