import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n, useToast } from '@mg/ui';
import {
  normalizeGuardRemoteUrl,
  type GuardInstallation,
  type GuardRemoteProbeResult,
  type GuardSettings,
  type GuardStatus,
} from '@mg/webhook-hub/guard';
import { hubApi } from '../../api';
import {
  EMPTY_GUARD_DRAFT,
  GUARD_DRAFT_ERROR_KEYS,
  guardDraftFromSettings,
  guardPollInterval,
  guardRetryToastKey,
  guardSettingsFromDraft,
  type GuardBusy,
  type GuardDraft,
} from './guard-model';
import { copyText } from '../../shared/presentation';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface GuardLifecycle {
  status: GuardStatus | null;
  draft: GuardDraft;
  loading: boolean;
  loadError: string | null;
  draftError: string | null;
  busy: GuardBusy;
  deleting: boolean;
  installation: GuardInstallation | null;
  installationError: string | null;
  probeResult: GuardRemoteProbeResult | null;
  testOpen: boolean;
  refresh: () => void;
  changeDraft: (patch: Partial<GuardDraft>) => void;
  toggleEnabled: (enabled: boolean) => void;
  saveSettings: () => void;
  probeRemote: () => void;
  enableRemote: () => void;
  clearRemote: () => void;
  downloadModel: () => void;
  installModel: () => void;
  retryModel: () => void;
  copyDirectory: () => void;
  setTestOpen: (open: boolean) => void;
  requestDelete: () => void;
  cancelDelete: () => void;
  confirmDelete: () => void;
  retryDelete: () => void;
}

/**
 * Owns the AstrLink Guard lifecycle: persisted status, installation details, editable settings,
 * polling and every mutating action. The card only renders the returned state.
 *
 * Status reads carry a request id and mutations invalidate it, so a slow poll can never replace
 * a newer mutation response (for example, an older `installed` status must not hide `ready` after
 * enabling and stop the fast poll). Polls never overlap and pause while a mutation is in flight.
 */
export function useGuardLifecycle(): GuardLifecycle {
  const { t } = useI18n();
  const toast = useToast();
  const [status, setStatus] = useState<GuardStatus | null>(null);
  const [draft, setDraft] = useState<GuardDraft>(EMPTY_GUARD_DRAFT);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [busy, setBusy] = useState<GuardBusy>(null);
  const [deleting, setDeleting] = useState(false);
  const [installation, setInstallation] = useState<GuardInstallation | null>(null);
  const [installationError, setInstallationError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<GuardRemoteProbeResult | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const draftDirty = useRef(false);
  const busyRef = useRef<GuardBusy>(null);
  const statusRequestId = useRef(0);
  const statusInFlight = useRef(0);

  const changeBusy = useCallback((next: GuardBusy) => {
    busyRef.current = next;
    setBusy(next);
  }, []);

  const applyStatus = useCallback((next: GuardStatus) => {
    setStatus(next);
    if (!draftDirty.current) setDraft(guardDraftFromSettings(next.settings));
    setLoadError(null);
    if (!next.settings.enabled || (!next.installed && !next.settings.remoteUrl)) {
      setTestOpen(false);
    }
  }, []);

  /** Applies a mutation response and invalidates every status read that started before it. */
  const commitStatus = useCallback(
    (next: GuardStatus) => {
      statusRequestId.current += 1;
      applyStatus(next);
    },
    [applyStatus],
  );

  const handleLoadError = useCallback(
    (err: unknown) => {
      setLoadError(t('hub.redaction.guard.loadFailed', { message: errorMessage(err) }));
    },
    [t],
  );

  const loadInstallation = useCallback(async () => {
    try {
      setInstallation(await hubApi.getGuardInstallation());
      setInstallationError(null);
    } catch (err) {
      setInstallationError(
        t('hub.redaction.guard.install.loadFailed', { message: errorMessage(err) }),
      );
    }
  }, [t]);

  const loadStatus = useCallback(
    async (force = false) => {
      if (statusInFlight.current > 0 && !force) return;
      if (!force && busyRef.current !== null) return;

      statusInFlight.current += 1;
      const requestId = ++statusRequestId.current;
      try {
        const next = await hubApi.getGuard();
        if (requestId !== statusRequestId.current) return;
        applyStatus(next);
        if (!next.installed && next.state !== 'downloading') await loadInstallation();
      } catch (err) {
        if (requestId === statusRequestId.current) handleLoadError(err);
      } finally {
        statusInFlight.current -= 1;
      }
    },
    [applyStatus, handleLoadError, loadInstallation],
  );

  const refresh = useCallback(() => {
    if (busyRef.current !== null) return;
    setLoading(true);
    void loadStatus().finally(() => setLoading(false));
  }, [loadStatus]);

  useEffect(() => {
    let active = true;
    hubApi
      .getGuard()
      .then((next) => {
        if (!active) return;
        applyStatus(next);
        if (!next.installed) void loadInstallation();
      })
      .catch((err: unknown) => {
        if (active) handleLoadError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyStatus, handleLoadError, loadInstallation]);

  const pollInterval = guardPollInterval(status);
  useEffect(() => {
    if (pollInterval === null || busy !== null) return;
    const timer = window.setInterval(() => {
      if (busyRef.current !== null) return;
      void loadStatus();
    }, pollInterval);
    return () => window.clearInterval(timer);
  }, [pollInterval, busy, loadStatus]);

  const invalidateStatusReads = () => {
    statusRequestId.current += 1;
  };

  const persistSettings = async (settings: GuardSettings) => {
    invalidateStatusReads();
    changeBusy('save');
    try {
      const next = await hubApi.updateGuard(settings);
      draftDirty.current = false;
      commitStatus(next);
      setDraftError(null);
      toast.notify({ tone: 'success', title: t('hub.redaction.guard.savedToast') });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.redaction.guard.actionFailed', { message: errorMessage(err) }),
      });
    } finally {
      changeBusy(null);
    }
  };

  const changeDraft = (patch: Partial<GuardDraft>) => {
    draftDirty.current = true;
    setDraft((prev) => ({ ...prev, ...patch }));
    setDraftError(null);
    if (patch.remoteUrl !== undefined) setProbeResult(null);
  };

  /** Toggle persists only the stored settings plus the switch, leaving unsaved draft edits alone. */
  const toggleEnabled = (enabled: boolean) => {
    if (!status || busyRef.current !== null) return;
    invalidateStatusReads();
    changeBusy('save');
    void (async () => {
      try {
        const next = await hubApi.updateGuard({ ...status.settings, enabled });
        commitStatus(next);
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.guard.actionFailed', { message: errorMessage(err) }),
        });
        // The server may have deleted the weights or reset the switch; resync instead of keeping
        // the optimistic toggle position.
        void loadStatus(true);
      } finally {
        changeBusy(null);
      }
    })();
  };

  const saveSettings = () => {
    if (!status) return;
    const nextEnabled =
      draft.remoteUrl.trim() === '' && !status.installed ? false : status.settings.enabled;
    const parsed = guardSettingsFromDraft(draft, nextEnabled);
    if (!parsed.ok) {
      setDraftError(t(GUARD_DRAFT_ERROR_KEYS[parsed.error]));
      return;
    }
    setDraftError(null);
    void persistSettings(parsed.settings);
  };

  const probeRemote = () => {
    if (busyRef.current !== null) return;
    const normalized = normalizeGuardRemoteUrl(draft.remoteUrl);
    if (!normalized) {
      setProbeResult(null);
      setDraftError(t(GUARD_DRAFT_ERROR_KEYS.remoteUrl));
      return;
    }
    setDraftError(null);
    changeBusy('probe');
    void (async () => {
      try {
        const result = await hubApi.probeGuardRemote(normalized);
        setProbeResult(result);
        setDraft((prev) => ({ ...prev, remoteUrl: result.url }));
        toast.notify({
          tone: result.available ? 'success' : 'error',
          title: result.available
            ? t('hub.redaction.guard.remote.probeOkToast', { ms: result.latencyMs })
            : t('hub.redaction.guard.remote.probeFailedToast', {
                message: result.error ?? 'Unavailable',
              }),
        });
      } catch (err) {
        const message = errorMessage(err);
        setProbeResult({ available: false, url: normalized, latencyMs: 0, error: message });
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.guard.remote.probeFailedToast', { message }),
        });
      } finally {
        changeBusy(null);
      }
    })();
  };

  const enableRemote = () => {
    if (!status || busyRef.current !== null) return;
    const parsed = guardSettingsFromDraft(draft, true);
    if (!parsed.ok || !parsed.settings.remoteUrl) {
      setDraftError(t(GUARD_DRAFT_ERROR_KEYS.remoteUrl));
      return;
    }
    setDraftError(null);
    void persistSettings(parsed.settings);
  };

  const clearRemote = () => {
    if (!status || busyRef.current !== null) return;
    setProbeResult(null);
    setDraftError(null);
    const nextDraft: GuardDraft = { ...draft, remoteUrl: '' };
    setDraft(nextDraft);
    const nextEnabled = status.installed ? status.settings.enabled : false;
    const parsed = guardSettingsFromDraft(nextDraft, nextEnabled);
    if (!parsed.ok) return;
    void persistSettings(parsed.settings);
  };

  /** Automatic installation streams the pinned model from the official source. */
  const downloadModel = () => {
    if (busyRef.current !== null) return;
    invalidateStatusReads();
    changeBusy('download');
    void (async () => {
      try {
        const next = await hubApi.downloadGuard();
        commitStatus(next);
        if (!next.installed && next.state !== 'downloading') void loadInstallation();
        toast.notify(
          next.error
            ? { tone: 'error', title: t(`hub.redaction.guard.error.${next.error}`) }
            : next.installed
              ? { tone: 'success', title: t('hub.redaction.guard.installedToast') }
              : { tone: 'success', title: t('hub.redaction.guard.downloadStartedToast') },
        );
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.guard.actionFailed', { message: errorMessage(err) }),
        });
        void loadStatus(true);
      } finally {
        changeBusy(null);
      }
    })();
  };

  /** Manual installation only verifies files already placed in the server directory. */
  const installModel = () => {
    if (busyRef.current !== null) return;
    invalidateStatusReads();
    changeBusy('install');
    void (async () => {
      try {
        const next = await hubApi.installGuard();
        commitStatus(next);
        if (!next.installed) void loadInstallation();
        toast.notify(
          next.error
            ? { tone: 'error', title: t(`hub.redaction.guard.error.${next.error}`) }
            : next.installed
              ? { tone: 'success', title: t('hub.redaction.guard.installedToast') }
              : { tone: 'error', title: t('hub.redaction.guard.install.incompleteToast') },
        );
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.guard.actionFailed', { message: errorMessage(err) }),
        });
        void loadStatus(true);
      } finally {
        changeBusy(null);
      }
    })();
  };

  const retryModel = () => {
    if (busyRef.current !== null) return;
    invalidateStatusReads();
    changeBusy('retry');
    void (async () => {
      try {
        const next = await hubApi.retryGuard();
        commitStatus(next);
        if (!next.installed && next.state !== 'downloading') void loadInstallation();
        toast.notify({
          tone: next.error ? 'error' : 'success',
          title: t(guardRetryToastKey(next)),
        });
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.guard.actionFailed', { message: errorMessage(err) }),
        });
        void loadStatus(true);
      } finally {
        changeBusy(null);
      }
    })();
  };

  const copyDirectory = () => {
    if (!installation) return;
    void (async () => {
      const copied = await copyText(installation.directory);
      toast.notify({
        tone: copied ? 'success' : 'error',
        title: t(
          copied
            ? 'hub.redaction.guard.install.copiedToast'
            : 'hub.redaction.guard.install.copyFailed',
        ),
      });
    })();
  };

  const deleteModel = () => {
    if (busyRef.current !== null) return;
    invalidateStatusReads();
    changeBusy('delete');
    void (async () => {
      try {
        const next = await hubApi.deleteGuard();
        commitStatus(next);
        setDeleting(false);
        if (next.error === 'delete') {
          toast.notify({
            tone: 'error',
            title: t('hub.redaction.guard.error.delete'),
          });
        } else {
          toast.notify({ tone: 'success', title: t('hub.redaction.guard.deletedToast') });
          if (!next.installed) void loadInstallation();
        }
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.guard.actionFailed', { message: errorMessage(err) }),
        });
        void loadStatus(true);
      } finally {
        changeBusy(null);
      }
    })();
  };

  return {
    status,
    draft,
    loading,
    loadError,
    draftError,
    busy,
    deleting,
    installation,
    installationError,
    probeResult,
    testOpen,
    refresh,
    changeDraft,
    toggleEnabled,
    saveSettings,
    probeRemote,
    enableRemote,
    clearRemote,
    downloadModel,
    installModel,
    retryModel,
    copyDirectory,
    setTestOpen,
    requestDelete: () => setDeleting(true),
    cancelDelete: () => setDeleting(false),
    confirmDelete: deleteModel,
    retryDelete: deleteModel,
  };
}
