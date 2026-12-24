import { errorMessage } from '../../shared/error-message';
import { api } from '../../api';
import { useCallback, useEffect, useRef, useState } from 'react';
import { drawerDraftsEqual, useI18n, useToast } from '@mg/ui';
import {
  normalizeGuardRemoteUrl,
  type GuardInstallation,
  type GuardRemoteProbeResult,
  type GuardSettings,
  type GuardStatus,
} from '@mg/shared/contracts';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import {
  EMPTY_GUARD_DRAFT,
  GUARD_DRAFT_ERROR_KEYS,
  guardDraftFromSettings,
  guardRetryToastKey,
  guardSettingsFromDraft,
  type GuardBusy,
  type GuardDraft,
} from './guard-model';
import { copyText } from '../../shared/presentation';
import { useConfirmAction } from '../../shared/use-confirm-action';

export interface GuardLifecycle {
  status: GuardStatus | null;
  draft: GuardDraft;
  dirty: boolean;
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
 * SSE status updates and every mutating action. The card only renders the returned state.
 *
 * Status reads carry a request id and mutations/SSE events invalidate it, so a slow read can never
 * replace a newer mutation or pushed status.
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
  const [installation, setInstallation] = useState<GuardInstallation | null>(null);
  const [installationError, setInstallationError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<GuardRemoteProbeResult | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const dirty =
    status !== null && !drawerDraftsEqual(draft, guardDraftFromSettings(status.settings));
  const draftDirtyRef = useRef(false);
  useEffect(() => {
    draftDirtyRef.current = dirty;
  }, [dirty]);
  const busyRef = useRef<GuardBusy>(null);
  const statusRequestId = useRef(0);
  const statusInFlight = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      statusRequestId.current += 1;
    };
  }, []);

  const changeBusy = useCallback((next: GuardBusy) => {
    busyRef.current = next;
    if (mountedRef.current) setBusy(next);
  }, []);

  const applyStatus = useCallback((next: GuardStatus) => {
    if (!mountedRef.current) return;
    setStatus(next);
    if (!draftDirtyRef.current) setDraft(guardDraftFromSettings(next.settings));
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
      setInstallation(await api.guard.getInstallation());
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
        const next = await api.guard.get();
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
    const requestId = ++statusRequestId.current;
    statusInFlight.current += 1;
    api.guard
      .get()
      .then((next) => {
        if (!active || requestId !== statusRequestId.current || busyRef.current !== null) return;
        applyStatus(next);
        if (!next.installed && next.state !== 'downloading') void loadInstallation();
      })
      .catch((err: unknown) => {
        if (active && requestId === statusRequestId.current) handleLoadError(err);
      })
      .finally(() => {
        statusInFlight.current -= 1;
        if (active && mountedRef.current) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyStatus, handleLoadError, loadInstallation]);

  const invalidateStatusReads = () => {
    statusRequestId.current += 1;
  };

  useServerEvent('guard.status', ({ status: next }) => {
    if (busyRef.current !== null) return;
    invalidateStatusReads();
    applyStatus(next);
    if (!next.installed && next.state !== 'downloading') void loadInstallation();
  });

  useServerReconnect(() => {
    if (busyRef.current !== null) return;
    void loadStatus();
  });

  const persistSettings = async (settings: GuardSettings) => {
    invalidateStatusReads();
    changeBusy('save');
    try {
      const next = await api.guard.update(settings);
      draftDirtyRef.current = false;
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
    setDraft((prev) => {
      const next = { ...prev, ...patch };
      if (status) {
        draftDirtyRef.current = !drawerDraftsEqual(next, guardDraftFromSettings(status.settings));
      }
      return next;
    });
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
        const next = await api.guard.update({ ...status.settings, enabled });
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
    if (!status || busyRef.current !== null) return;
    if (drawerDraftsEqual(draft, guardDraftFromSettings(status.settings))) return;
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
        const result = await api.guard.probeRemote(normalized);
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
        const next = await api.guard.download();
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
        const next = await api.guard.install();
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
        const next = await api.guard.retry();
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

  const executeDeleteModel = async () => {
    if (busyRef.current !== null) return;
    invalidateStatusReads();
    changeBusy('delete');
    try {
      const next = await api.guard.delete();
      commitStatus(next);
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
  };

  const deleteConfirm = useConfirmAction<true>({
    closeOnError: true,
    onConfirm: executeDeleteModel,
  });

  return {
    status,
    draft,
    dirty,
    loading,
    loadError,
    draftError,
    busy,
    deleting: deleteConfirm.target !== null,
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
    requestDelete: () => deleteConfirm.request(true),
    cancelDelete: deleteConfirm.cancel,
    confirmDelete: () => {
      void deleteConfirm.confirm();
    },
    retryDelete: () => {
      void executeDeleteModel();
    },
  };
}
