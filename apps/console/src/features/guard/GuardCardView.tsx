import type { ReactNode } from 'react';
import { useId } from 'react';
import {
  AutoHeight,
  Badge,
  Button,
  ConfirmDialog,
  Input,
  Skeleton,
  Switch,
  cn,
  useI18n,
} from '@mg/ui';
import { CheckCircle2, FlaskConical, Globe, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import type { GuardInstallation, GuardRemoteProbeResult, GuardStatus } from '@mg/shared/contracts';
import {
  GUARD_STATE_LABELS,
  GUARD_STATE_TONES,
  downloadPercent,
  formatBytes,
  guardDisplayState,
  guardRetryAvailable,
  type GuardBusy,
  type GuardDraft,
} from './guard-model';
import { GuardAdvancedSettings } from './GuardAdvancedSettings';
import { GuardInstallationPanel } from './GuardInstallationPanel';
import { GuardTestPanel } from './GuardTestPanel';
import { useGuardLifecycle } from './use-guard-lifecycle';

export interface GuardCardHandlers {
  refresh: () => void;
  toggleEnabled: (enabled: boolean) => void;
  changeDraft: (patch: Partial<GuardDraft>) => void;
  save: () => void;
  probeRemote?: () => void;
  enableRemote?: () => void;
  clearRemote?: () => void;
  download: () => void;
  install: () => void;
  retry: () => void;
  copyDirectory: () => void;
  setTestOpen: (open: boolean) => void;
  requestDelete: () => void;
  cancelDelete: () => void;
  confirmDelete: () => void;
  retryDelete: () => void;
}

export interface GuardCardViewProps {
  status: GuardStatus;
  draft: GuardDraft;
  dirty?: boolean;
  installation: GuardInstallation | null;
  installationError: string | null;
  probeResult?: GuardRemoteProbeResult | null;
  busy: GuardBusy;
  refreshing: boolean;
  loadError: string | null;
  draftError: string | null;
  deleting: boolean;
  testOpen: boolean;
  testPanel: ReactNode;
  handlers: GuardCardHandlers;
}

/**
 * Presentational Guard card. Every lifecycle value and action arrives from the container so each
 * state can be rendered (and statically tested) without a live Webhook Hub.
 */
export function GuardCardView({
  status,
  draft,
  dirty = true,
  installation,
  installationError,
  probeResult = null,
  busy,
  refreshing,
  loadError,
  draftError,
  deleting,
  testOpen,
  testPanel,
  handlers,
}: GuardCardViewProps) {
  const { t } = useI18n();
  const headingId = useId();
  const remoteInputId = useId();
  const displayState = guardDisplayState(status);
  const progress = downloadPercent(status.receivedBytes, status.totalBytes);
  const downloading = status.state === 'downloading';
  const hasRemote = Boolean(status.settings.remoteUrl);
  const actionsDisabled = busy !== null;
  const switchLocked = !status.installed && !hasRemote && !status.settings.enabled;
  const canTest = status.settings.enabled && (status.installed || hasRemote);
  const installError = status.error === 'download' || status.error === 'verification';
  const showInstallOptions = !hasRemote && (!status.installed || installError) && !downloading;
  const totalLabel = status.totalBytes > 0 ? formatBytes(status.totalBytes) : '—';
  const trimmedRemote = draft.remoteUrl.trim();
  const remoteChanged = trimmedRemote !== (status.settings.remoteUrl ?? '');
  const canEnableRemote =
    Boolean(probeResult?.available) &&
    Boolean(trimmedRemote) &&
    (remoteChanged || !status.settings.enabled);

  return (
    <section
      aria-labelledby={headingId}
      className="mg-fade rounded-lg border border-border bg-surface p-3.5"
    >
      <AutoHeight className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted">
              <ShieldCheck className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={headingId} className="text-sm font-semibold text-fg">
                  {t('hub.redaction.guard.title')}
                </h2>
                <span aria-live="polite" className="inline-flex">
                  <Badge tone={GUARD_STATE_TONES[displayState]} dot>
                    {t(GUARD_STATE_LABELS[displayState])}
                  </Badge>
                </span>
                <Badge tone={hasRemote ? 'info' : 'neutral'} mono>
                  {t(hasRemote ? 'hub.redaction.guard.remoteBadge' : 'hub.redaction.guard.size')}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-fg-muted">{t('hub.redaction.guard.desc')}</p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<RefreshCw className="size-3.5" />}
            loading={refreshing}
            disabled={actionsDisabled}
            onClick={handlers.refresh}
          >
            {t('common.action.refresh')}
          </Button>
        </div>

        <Switch
          checked={status.settings.enabled}
          disabled={actionsDisabled || switchLocked}
          onCheckedChange={handlers.toggleEnabled}
          label={t('hub.redaction.guard.enabled')}
          description={t(
            hasRemote
              ? 'hub.redaction.guard.remoteEnabledHint'
              : status.installed
                ? 'hub.redaction.guard.enabledHint'
                : 'hub.redaction.guard.missingHint',
          )}
        />

        <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={remoteInputId}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-fg"
            >
              <Globe className="size-3.5 text-fg-muted" aria-hidden="true" />
              {t('hub.redaction.guard.remote.label')}
            </label>
            {hasRemote ? (
              <Badge tone="info" mono>
                {status.settings.remoteUrl}
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={remoteInputId}
              type="url"
              mono
              spellCheck={false}
              autoComplete="off"
              placeholder={t('hub.redaction.guard.remote.placeholder')}
              value={draft.remoteUrl}
              disabled={actionsDisabled}
              className="min-w-48 flex-1"
              onChange={(event) => handlers.changeDraft({ remoteUrl: event.target.value })}
            />
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'probe'}
              disabled={actionsDisabled || trimmedRemote.length === 0 || !handlers.probeRemote}
              onClick={() => handlers.probeRemote?.()}
            >
              {t('hub.redaction.guard.remote.probe')}
            </Button>
            {canEnableRemote && handlers.enableRemote ? (
              <Button
                size="sm"
                variant="primary"
                loading={busy === 'save'}
                disabled={actionsDisabled}
                onClick={handlers.enableRemote}
              >
                {t('hub.redaction.guard.remote.enable')}
              </Button>
            ) : remoteChanged && trimmedRemote.length > 0 ? (
              <Button
                size="sm"
                variant="outline"
                loading={busy === 'save'}
                disabled={actionsDisabled}
                onClick={handlers.save}
              >
                {t('hub.redaction.guard.remote.save')}
              </Button>
            ) : null}
            {hasRemote && handlers.clearRemote ? (
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<X className="size-3.5" />}
                disabled={actionsDisabled}
                onClick={handlers.clearRemote}
              >
                {t('hub.redaction.guard.remote.clear')}
              </Button>
            ) : null}
          </div>
          {probeResult ? (
            probeResult.available ? (
              <p
                role="status"
                className="inline-flex flex-wrap items-center gap-1.5 text-xs text-success"
              >
                <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {t('hub.redaction.guard.remote.probeOk', {
                    ms: probeResult.latencyMs,
                    model: probeResult.model
                      ? probeResult.variant
                        ? `${probeResult.model} (${probeResult.variant})`
                        : probeResult.model
                      : 'AstrLink Guard',
                  })}
                </span>
              </p>
            ) : (
              <p role="alert" className="text-xs text-danger">
                {t('hub.redaction.guard.remote.probeFailed', {
                  message: probeResult.error ?? 'Unavailable',
                })}
              </p>
            )
          ) : (
            <p className="text-[11px] leading-snug text-fg-muted">
              {t('hub.redaction.guard.remote.hint')}
            </p>
          )}
        </div>

        {loadError ? (
          <p role="alert" className="text-xs text-danger">
            {loadError}
          </p>
        ) : null}

        {downloading ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
              <span>{t('hub.redaction.guard.state.downloading')}</span>
              <span className="font-mono tabular-nums">
                {t('hub.redaction.guard.downloadProgress', {
                  received: formatBytes(status.receivedBytes),
                  total: totalLabel,
                })}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={t('hub.redaction.guard.progressLabel')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress ?? undefined}
              className="h-1.5 w-full overflow-hidden rounded-full bg-subtle"
            >
              <div
                className={cn(
                  'h-full rounded-full bg-accent transition-[width] duration-200 motion-reduce:transition-none',
                  progress === null && 'w-1/3 animate-pulse',
                )}
                style={progress === null ? undefined : { width: `${progress}%` }}
              />
            </div>
          </div>
        ) : null}

        {showInstallOptions ? (
          <GuardInstallationPanel
            installation={installation}
            installationError={installationError}
            busy={busy}
            onDownload={handlers.download}
            onInstall={handlers.install}
            onCopyDirectory={handlers.copyDirectory}
          />
        ) : null}

        {status.error ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-xs text-danger">
              {t(`hub.redaction.guard.error.${status.error}`)}
            </p>
            {status.error === 'delete' ? (
              <Button
                size="sm"
                variant="outline"
                loading={busy === 'delete'}
                disabled={actionsDisabled}
                onClick={handlers.retryDelete}
              >
                {t('hub.redaction.guard.deleteRetry')}
              </Button>
            ) : guardRetryAvailable(status) ? (
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<RefreshCw className="size-3.5" />}
                loading={busy === 'retry'}
                disabled={actionsDisabled}
                onClick={handlers.retry}
              >
                {t('hub.redaction.guard.retry')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <p className="text-xs text-fg-muted">{t('hub.redaction.guard.fallback')}</p>

        {canTest || status.installed ? (
          <div className="flex flex-wrap items-center gap-2">
            {canTest ? (
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<FlaskConical className="size-3.5" />}
                aria-expanded={testOpen}
                disabled={actionsDisabled}
                onClick={() => handlers.setTestOpen(!testOpen)}
              >
                {t(testOpen ? 'hub.redaction.guard.test.close' : 'hub.redaction.guard.test.title')}
              </Button>
            ) : null}
            {status.installed ? (
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<Trash2 className="size-3.5" />}
                disabled={actionsDisabled}
                onClick={handlers.requestDelete}
              >
                {t('hub.redaction.guard.delete')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {canTest && testOpen ? testPanel : null}

        <GuardAdvancedSettings
          draft={draft}
          dirty={dirty}
          busy={busy}
          error={draftError}
          remoteMode={hasRemote}
          onChange={handlers.changeDraft}
          onSave={handlers.save}
        />
      </AutoHeight>
      <ConfirmDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open) handlers.cancelDelete();
        }}
        title={t('hub.redaction.guard.deleteTitle')}
        description={t('hub.redaction.guard.deleteConfirm')}
        variant="danger"
        loading={busy === 'delete'}
        onConfirm={handlers.confirmDelete}
      />
    </section>
  );
}

/** Container: loads the Guard lifecycle and composes its presentational card and test panel. */
export function GuardCard() {
  const { t } = useI18n();
  const guard = useGuardLifecycle();
  const { status } = guard;

  if (!status) {
    return (
      <section
        aria-label={t('hub.redaction.guard.title')}
        className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5"
      >
        {guard.loadError ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-xs text-danger">
              {guard.loadError}
            </p>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={guard.loading}
              onClick={guard.refresh}
            >
              {t('common.action.retry')}
            </Button>
          </div>
        ) : (
          <Skeleton className="h-28 w-full" />
        )}
      </section>
    );
  }

  const canTest =
    status.settings.enabled && (status.installed || Boolean(status.settings.remoteUrl));

  return (
    <GuardCardView
      status={status}
      draft={guard.draft}
      dirty={guard.dirty}
      installation={guard.installation}
      installationError={guard.installationError}
      probeResult={guard.probeResult}
      busy={guard.busy}
      refreshing={guard.loading}
      loadError={guard.loadError}
      draftError={guard.draftError}
      deleting={guard.deleting}
      testOpen={guard.testOpen}
      testPanel={
        canTest && guard.testOpen ? (
          <GuardTestPanel onClose={() => guard.setTestOpen(false)} />
        ) : null
      }
      handlers={{
        refresh: guard.refresh,
        toggleEnabled: guard.toggleEnabled,
        changeDraft: guard.changeDraft,
        save: guard.saveSettings,
        probeRemote: guard.probeRemote,
        enableRemote: guard.enableRemote,
        clearRemote: guard.clearRemote,
        download: guard.downloadModel,
        install: guard.installModel,
        retry: guard.retryModel,
        copyDirectory: guard.copyDirectory,
        setTestOpen: guard.setTestOpen,
        requestDelete: guard.requestDelete,
        cancelDelete: guard.cancelDelete,
        confirmDelete: guard.confirmDelete,
        retryDelete: guard.retryDelete,
      }}
    />
  );
}
