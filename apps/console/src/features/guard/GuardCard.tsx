import { Button, Skeleton, useI18n } from '@mg/ui';
import { RefreshCw } from 'lucide-react';
import { useGuardLifecycle } from './use-guard-lifecycle';
import { GuardCardView } from './GuardCardView';
import { GuardTestPanel } from './GuardTestPanel';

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
