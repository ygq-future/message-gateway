import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, type TranslateFn } from '../i18n';
import { useToast } from '../components/feedback';
import { clearDrawerDrafts, confirmDiscardDrawerDrafts } from '../components/drawer-drafts';
import type { ModuleLink } from '../components/shell';
import {
  ModuleDirectoryError,
  createPairingInvite,
  fetchModuleDirectory,
  pairWithInvite,
  restoreLocalDefaults as restoreLocalDefaultsRequest,
  revokeModulePeer,
  signOutEverywhere,
  type SsoLogoutResult,
} from './client';
import {
  UntrustedModuleHandoffError,
  navigationAdminUrl,
  setModuleDirectory,
  setModuleNavigationErrorHandler,
  subscribeModuleDirectoryRefresh,
} from './registry';
import type { ModuleDirectory, ModuleInvite, ModulePeer } from './types';

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const STARTUP_SYNC_DELAY_MS = 1_500;

const KNOWN_MODULE_LABELS = {
  'mail-collector': 'common.module.collector',
  'webhook-hub': 'common.module.hub',
  'chat-gateway': 'common.module.gateway',
} as const;

type BusyAction = 'invite' | 'pair' | 'revoke' | 'restore' | 'sign-out';

export interface ModuleConnectionsController {
  directory: ModuleDirectory | null;
  modules: ModuleLink[];
  loading: boolean;
  error: string | null;
  actionError: string | null;
  notice: string | null;
  busy: BusyAction | null;
  invite: ModuleInvite | null;
  refresh: () => Promise<void>;
  /** Reads the current snapshot without a server sync or loading indicator. */
  refreshQuick: () => Promise<void>;
  createInvite: () => Promise<ModuleInvite | null>;
  connect: (code: string) => Promise<boolean>;
  revoke: (id: string) => Promise<boolean>;
  restoreLocalDefaults: () => Promise<boolean>;
  signOutAll: () => Promise<void>;
}

export interface UseModuleConnectionsOptions {
  currentId: string;
  enabled?: boolean;
  pollIntervalMs?: number;
  onSignedOut?: (result: SsoLogoutResult) => void;
  /** Keeps the caller in sync when a directory request is rejected as unauthenticated. */
  onUnauthorized?: () => void;
}

export function moduleLabel(peer: ModulePeer, t: TranslateFn): string {
  if (peer.label && peer.label.trim().length > 0) return peer.label;
  const key = KNOWN_MODULE_LABELS[peer.id as keyof typeof KNOWN_MODULE_LABELS];
  return key ? t(key) : peer.id;
}

/** Projects a directory snapshot into the module-switcher link model. Pure for tests. */
export function toModuleLinks(directory: ModuleDirectory | null, t: TranslateFn): ModuleLink[] {
  if (!directory) return [];
  const direct = directory.peers.filter((peer) => peer.id !== directory.self.id);
  const directIds = new Set(direct.map((peer) => peer.id));
  const mediated = (directory.mediated ?? []).filter(
    (peer) => peer.id !== directory.self.id && !directIds.has(peer.id),
  );
  return [directory.self, ...direct, ...mediated].map((peer) => ({
    id: peer.id,
    label: moduleLabel(peer, t),
    href: navigationAdminUrl(peer),
    status: peer.status ?? 'unknown',
    ...(peer.source ? { source: peer.source } : {}),
    ...(peer.via ? { viaLabel: moduleLabel({ id: peer.via, url: '', adminUrl: '' }, t) } : {}),
  }));
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

interface DirectoryLoadOptions {
  sync?: boolean;
  force?: boolean;
  quiet?: boolean;
}

/**
 * Loads the trusted module directory, keeps it fresh while the console is open and
 * exposes the pairing/revocation/global-logout actions used by the connection dialog.
 */
export function useModuleConnections(
  options: UseModuleConnectionsOptions,
): ModuleConnectionsController {
  const { currentId, enabled = true, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS } = options;
  const { t } = useI18n();
  const toast = useToast();
  const [directory, setDirectory] = useState<ModuleDirectory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [invite, setInvite] = useState<ModuleInvite | null>(null);
  const requestId = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const session = useRef(0);
  const translate = useRef(t);

  useEffect(() => {
    translate.current = t;
  }, [t]);

  const callbacksRef = useRef({
    onSignedOut: options.onSignedOut,
    onUnauthorized: options.onUnauthorized,
  });
  useEffect(() => {
    callbacksRef.current = {
      onSignedOut: options.onSignedOut,
      onUnauthorized: options.onUnauthorized,
    };
  }, [options.onSignedOut, options.onUnauthorized]);

  const applyDirectory = useCallback((next: ModuleDirectory | null) => {
    setDirectory(next);
    setModuleDirectory(next);
  }, []);

  const handleRequestError = useCallback((cause: unknown, fallback: string) => {
    if (cause instanceof ModuleDirectoryError && cause.status === 401) {
      clearDrawerDrafts();
      callbacksRef.current.onUnauthorized?.();
    }
    return describeError(cause, fallback);
  }, []);

  const cancelLoad = useCallback(() => {
    requestId.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);

  const load = useCallback(
    async ({
      sync = false,
      force = false,
      quiet = false,
    }: DirectoryLoadOptions = {}): Promise<void> => {
      if (!enabled) return;
      if (inFlight.current) {
        if (!force) return;
        inFlight.current.abort();
        inFlight.current = null;
      }

      const request = ++requestId.current;
      const controller = new AbortController();
      inFlight.current = controller;
      if (!quiet) {
        setLoading(true);
        setError(null);
      }
      try {
        const next = await fetchModuleDirectory(sync, { signal: controller.signal });
        if (request === requestId.current) {
          applyDirectory(next);
          if (quiet) setError(null);
        }
      } catch (cause) {
        if (controller.signal.aborted || request !== requestId.current) return;
        if (!quiet) {
          setError(handleRequestError(cause, translate.current('common.shell.loadFailed')));
        }
      } finally {
        if (request === requestId.current) {
          if (!quiet) setLoading(false);
          if (inFlight.current === controller) inFlight.current = null;
        }
      }
    },
    [applyDirectory, enabled, handleRequestError],
  );

  const refresh = useCallback(() => load({ sync: true, force: true }), [load]);
  const refreshQuick = useCallback(() => load({ quiet: true }), [load]);

  useEffect(() => {
    if (!enabled) {
      cancelLoad();
      setModuleDirectory(null);
      const reset = setTimeout(() => {
        setDirectory(null);
        setLoading(false);
        setError(null);
        setInvite(null);
        setNotice(null);
        setActionError(null);
      }, 0);
      return () => clearTimeout(reset);
    }

    let active = true;
    const initial = setTimeout(() => {
      // Paint the current snapshot immediately, then sync so peers added after this
      // console opened (including one-hop mediated targets) appear without a reload.
      if (active) void load();
    }, 0);
    const startupSync = setTimeout(() => {
      if (active) void load({ sync: true, force: true });
    }, STARTUP_SYNC_DELAY_MS);
    const poll =
      pollIntervalMs > 0
        ? setInterval(() => {
            if (!active) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void load({ sync: true });
          }, pollIntervalMs)
        : undefined;

    const onFocus = () => {
      if (active) void load({ sync: true });
    };
    const onVisibilityChange = () => {
      if (!active) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void load({ sync: true });
    };

    if (typeof window !== 'undefined') window.addEventListener('focus', onFocus);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      active = false;
      if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      clearTimeout(initial);
      clearTimeout(startupSync);
      clearInterval(poll);
      cancelLoad();
    };
  }, [applyDirectory, cancelLoad, enabled, load, pollIntervalMs]);

  useEffect(() => {
    if (!enabled) return;
    return subscribeModuleDirectoryRefresh(() => {
      void refreshQuick();
    });
  }, [enabled, refreshQuick]);

  useEffect(
    () => () => {
      session.current++;
      setModuleDirectory(null);
    },
    [enabled],
  );

  useEffect(() => {
    setModuleNavigationErrorHandler(({ peer, cause }) => {
      if (cause instanceof ModuleDirectoryError && cause.status === 401) {
        clearDrawerDrafts();
        callbacksRef.current.onUnauthorized?.();
      }
      const description =
        cause instanceof UntrustedModuleHandoffError
          ? t('common.shell.handoffUnsafe')
          : t('common.shell.openFailedHint');
      setActionError(description);
      toast.notify({
        title: t('common.shell.openFailed', { name: moduleLabel(peer, t) }),
        description,
        tone: 'error',
      });
    });
    return () => {
      setModuleNavigationErrorHandler(null);
    };
  }, [toast, t]);

  const createInvite = useCallback(async () => {
    const owner = session.current;
    setBusy('invite');
    setActionError(null);
    setNotice(null);
    try {
      const next = await createPairingInvite();
      if (owner !== session.current) return null;
      setInvite(next);
      return next;
    } catch (cause) {
      setActionError(handleRequestError(cause, t('common.shell.actionFailed')));
      return null;
    } finally {
      setBusy(null);
    }
  }, [handleRequestError, t]);

  const connect = useCallback(
    async (code: string) => {
      const trimmed = code.trim();
      if (trimmed.length === 0) {
        setActionError(t('common.shell.pair.invalid'));
        return false;
      }
      setBusy('pair');
      setActionError(null);
      setNotice(null);
      try {
        const { peer } = await pairWithInvite(trimmed);
        setNotice(
          t('common.shell.pair.connected', {
            name: moduleLabel(peer, t),
          }),
        );
        setInvite(null);
        await refresh();
        return true;
      } catch (cause) {
        setActionError(handleRequestError(cause, t('common.shell.actionFailed')));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [handleRequestError, refresh, t],
  );

  const revoke = useCallback(
    async (id: string) => {
      setBusy('revoke');
      setActionError(null);
      setNotice(null);
      try {
        const target = directory?.peers.find((peer) => peer.id === id) ?? {
          id,
          url: '',
          adminUrl: '',
        };
        const { remoteNotified } = await revokeModulePeer(id);
        setNotice(
          target.source === 'pair'
            ? remoteNotified
              ? t('common.shell.revoked', { name: moduleLabel(target, t) })
              : t('common.shell.revokedRemotePending', { name: moduleLabel(target, t) })
            : t('common.shell.revokedLocal', { name: moduleLabel(target, t) }),
        );
        await refresh();
        return true;
      } catch (cause) {
        setActionError(handleRequestError(cause, t('common.shell.actionFailed')));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [directory, handleRequestError, refresh, t],
  );

  const restoreLocalDefaults = useCallback(async () => {
    setBusy('restore');
    setError(null);
    setActionError(null);
    setNotice(null);
    try {
      await restoreLocalDefaultsRequest();
      await refresh();
      setNotice(t('common.shell.restoreLocal.done'));
      return true;
    } catch (cause) {
      setActionError(handleRequestError(cause, t('common.shell.actionFailed')));
      return false;
    } finally {
      setBusy(null);
    }
  }, [handleRequestError, refresh, t]);

  const signOutAll = useCallback(async () => {
    const allowed = await confirmDiscardDrawerDrafts();
    if (!allowed) return;
    setBusy('sign-out');
    setActionError(null);
    setNotice(null);
    try {
      const { unreachable } = await signOutEverywhere();
      clearDrawerDrafts();
      cancelLoad();
      setLoading(false);
      setError(null);
      applyDirectory(null);
      setInvite(null);
      setNotice(
        unreachable.length > 0
          ? t('common.shell.signedOutPartial', { count: unreachable.length })
          : t('common.shell.signedOutAll'),
      );
      callbacksRef.current.onSignedOut?.({ unreachable });
    } catch (cause) {
      setActionError(handleRequestError(cause, t('common.shell.actionFailed')));
    } finally {
      setBusy(null);
    }
  }, [applyDirectory, cancelLoad, handleRequestError, t]);

  const modules = useMemo(() => {
    const links = toModuleLinks(directory, t);
    const current = links.find((link) => link.id === currentId);
    return current ? [current, ...links.filter((link) => link.id !== currentId)] : links;
  }, [currentId, directory, t]);

  return {
    directory,
    modules,
    loading,
    error,
    actionError,
    notice,
    busy,
    invite,
    refresh,
    refreshQuick,
    createInvite,
    connect,
    revoke,
    restoreLocalDefaults,
    signOutAll,
  };
}
