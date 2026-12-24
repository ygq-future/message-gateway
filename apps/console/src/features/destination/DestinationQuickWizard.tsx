import type {
  BindingSessionSnapshot,
  ChannelAliasSummary,
  ProviderAccount,
  ProxyMode,
  PushTargetType,
} from '@mg/shared/contracts';
import { normalizeHttpProxyUrl } from '@mg/shared/proxy';
import {
  Button,
  Drawer,
  DrawerPresence,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api, buildProviderProxyPayload } from '../../api';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import { errorMessage } from '../../shared/error-message';
import { useAsyncResource } from '../../shared/use-async-resource';
import { DestinationCredentialSection } from './DestinationCredentialSection';
import { DestinationTargetSection } from './DestinationTargetSection';
import {
  deriveDestinationName,
  inferManualTarget,
  resolveCapturedTarget,
  resolvePlatformDefaults,
  validateDestinationDraft,
  type WizardPlatform,
  type WizardTargetDraft,
} from './destination-model';

export const DESTINATION_DRAFT_KEY = 'hub:destination:wizard';

export interface DestinationQuickWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted?: (destination: ChannelAliasSummary) => void;
  initialProviderId?: string;
}

interface DestinationQuickDraft {
  platform: WizardPlatform;
  mode: 'reuse' | 'new';
  selectedProviderId: string;
  botToken: string;
  qqAppId: string;
  qqAppSecret: string;
  qqSandbox: boolean;
  proxyMode: ProxyMode;
  proxyUrlInput: string;
  captureMode: 'auto' | 'manual';
  target: WizardTargetDraft | null;
  groupConfirmed: boolean;
  destName: string;
  manualType: PushTargetType;
  manualId: string;
  manualLabel: string;
}

function createInitialDraft(
  platform: WizardPlatform,
  mode: 'reuse' | 'new',
  selectedProviderId: string,
): DestinationQuickDraft {
  return {
    platform,
    mode,
    selectedProviderId,
    botToken: '',
    qqAppId: '',
    qqAppSecret: '',
    qqSandbox: false,
    proxyMode: 'inherit',
    proxyUrlInput: '',
    captureMode: 'auto',
    target: null,
    groupConfirmed: false,
    destName: '',
    manualType: platform === 'telegram' ? 'chat' : 'c2c',
    manualId: '',
    manualLabel: '',
  };
}

function WizardDrawerHost({
  title,
  onOpenChange,
  onCompleted,
  initialProviderId,
}: {
  title: string;
  onOpenChange: (open: boolean) => void;
  onCompleted?: (destination: ChannelAliasSummary) => void;
  initialProviderId?: string;
}) {
  const [busy, setBusy] = useState(false);
  const close = useDrawerCloseGuard({
    isDirty: () => false,
    saving: busy,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onClose: () => onOpenChange(false),
  });
  return (
    <Drawer
      open
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={busy}
      title={title}
    >
      <DestinationQuickForm
        initialProviderId={initialProviderId}
        onBusyChange={setBusy}
        onCancel={() => onOpenChange(false)}
        onCompleted={(destination) => {
          onCompleted?.(destination);
          onOpenChange(false);
        }}
      />
    </Drawer>
  );
}

export function DestinationQuickWizard({
  open,
  onOpenChange,
  onCompleted,
  initialProviderId,
}: DestinationQuickWizardProps) {
  const { t } = useI18n();
  return (
    <DrawerPresence>
      {open && (
        <WizardDrawerHost
          title={t('hub.dest.wizard.title')}
          onOpenChange={onOpenChange}
          onCompleted={onCompleted}
          initialProviderId={initialProviderId}
        />
      )}
    </DrawerPresence>
  );
}

export interface DestinationQuickFormProps {
  onCompleted?: (destination: ChannelAliasSummary) => void;
  onCancel?: () => void;
  onBusyChange?: (busy: boolean) => void;
  /** Preloaded providers (tests or callers that already fetched them). */
  initialProviders?: ProviderAccount[];
  initialProviderId?: string;
  className?: string;
}

/**
 * Compact single-form destination creation: verify credential once, guided bind,
 * auto-name, then save & select. Rendered inline inside parent forms, so it never
 * emits a nested <form> and guards Enter against submitting the parent form.
 */
export function DestinationQuickForm({
  onCompleted,
  onCancel,
  onBusyChange,
  initialProviders,
  initialProviderId,
  className,
}: DestinationQuickFormProps) {
  const { t } = useI18n();
  const toast = useToast();

  const initialPreferred = initialProviders?.find((item) => item.id === initialProviderId);
  const initialPlatform: WizardPlatform =
    initialPreferred?.providerType === 'qq_official' ? 'qq_official' : 'telegram';
  const initialDefaults = resolvePlatformDefaults(initialPlatform, initialProviders ?? []);
  const initialMode: 'reuse' | 'new' = initialPreferred ? 'reuse' : initialDefaults.mode;
  const initialSelectedProviderId = initialPreferred?.id ?? initialDefaults.defaultProviderId;

  const [draft, setDraft] = useState<DestinationQuickDraft>(() =>
    createInitialDraft(initialPlatform, initialMode, initialSelectedProviderId),
  );
  const [draftBaseline, setDraftBaseline] = useState<DestinationQuickDraft>(() =>
    createInitialDraft(initialPlatform, initialMode, initialSelectedProviderId),
  );
  const platformRef = useRef<WizardPlatform>(initialPlatform);
  const [providers, setProviders] = useState<ProviderAccount[]>(initialProviders ?? []);
  const [providersLoaded, setProvidersLoaded] = useState(Boolean(initialProviders));
  const [session, setSession] = useState<BindingSessionSnapshot | null>(null);
  const mounted = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const nameTouchedRef = useRef(false);
  const [busy, setBusy] = useState<'verify' | 'bind' | 'save' | null>(null);
  const busyRef = useRef<'verify' | 'bind' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    onBusyChange?.(busy !== null);
  }, [busy, onBusyChange]);

  const updateDraft = useCallback((patch: Partial<DestinationQuickDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const formDraft = useDrawerDraft({
    key: DESTINATION_DRAFT_KEY,
    baseline: draftBaseline,
    value: draft,
  });
  const close = useDrawerCloseGuard({
    isDirty: formDraft.isDirty,
    saving: busy !== null,
    onClose: () => onCancel?.(),
    onDiscard: formDraft.discard,
    onRetain: formDraft.retain,
  });
  const [restoredApplied, setRestoredApplied] = useState(false);
  if (providersLoaded && !restoredApplied && formDraft.restoredValue) {
    setRestoredApplied(true);
    setDraft(formDraft.restoredValue);
  }
  useEffect(() => {
    if (restoredApplied && formDraft.restoredValue) {
      platformRef.current = formDraft.restoredValue.platform;
      nameTouchedRef.current = Boolean(formDraft.restoredValue.destName);
    }
  }, [restoredApplied, formDraft.restoredValue]);

  const stopSession = useCallback(
    async (sessionId: string | null) => {
      if (!sessionId) return;
      activeSessionIdRef.current = null;
      try {
        await api.chat.cancelBindingSession(sessionId);
      } catch (err) {
        toast.notify({ tone: 'error', title: errorMessage(err) });
      }
    },
    [toast],
  );

  const settingsResource = useAsyncResource<string | null>(
    async () => {
      const res = await api.settings.get();
      return res.defaultProxyUrl ?? null;
    },
    {
      onError: (err) => {
        const message = errorMessage(err);
        setError(message);
        return message;
      },
    },
  );
  const globalProxyUrl = settingsResource.data ?? null;

  useEffect(() => {
    if (initialProviders) return;
    let active = true;
    void api.chat
      .listProviders()
      .then((res) => {
        if (!active) return;
        const list = res.accounts ?? [];
        setProviders(list);
        const preferred = initialProviderId
          ? list.find((item) => item.id === initialProviderId)
          : undefined;
        if (preferred) {
          const preferredPlatform: WizardPlatform =
            preferred.providerType === 'qq_official' ? 'qq_official' : 'telegram';
          const preferredManualType: PushTargetType =
            preferredPlatform === 'telegram' ? 'chat' : 'c2c';
          platformRef.current = preferredPlatform;
          updateDraft({
            platform: preferredPlatform,
            mode: 'reuse',
            selectedProviderId: preferred.id,
            manualType: preferredManualType,
          });
          setDraftBaseline((baseline) => ({
            ...baseline,
            platform: preferredPlatform,
            mode: 'reuse',
            selectedProviderId: preferred.id,
            manualType: preferredManualType,
          }));
          return;
        }
        const defaults = resolvePlatformDefaults(platformRef.current, list);
        const nextPlatform = platformRef.current;
        const nextManualType: PushTargetType = nextPlatform === 'telegram' ? 'chat' : 'c2c';
        updateDraft({
          mode: defaults.mode,
          selectedProviderId: defaults.defaultProviderId,
          manualType: nextManualType,
        });
        setDraftBaseline((baseline) => ({
          ...baseline,
          platform: nextPlatform,
          mode: defaults.mode,
          selectedProviderId: defaults.defaultProviderId,
          manualType: nextManualType,
        }));
      })
      .catch((err: unknown) => {
        if (active) setError(errorMessage(err));
      })
      .finally(() => {
        if (active) setProvidersLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [initialProviderId, initialProviders, updateDraft]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const sid = activeSessionIdRef.current;
      if (sid) void stopSession(sid);
    };
  }, [stopSession]);

  const sessionRunning = session?.status === 'starting' || session?.status === 'listening';

  useEffect(() => {
    if (!sessionRunning) return;
    const timer = window.setInterval(() => setClockMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [sessionRunning, session?.id, session?.expiresAt]);

  const syncBindingSession = useCallback(
    (sessionId: string) => {
      void api.chat
        .getBindingSession(sessionId)
        .then((res) => {
          if (!mounted.current || activeSessionIdRef.current !== sessionId) return;
          const next = res.session;
          setSession(next);
          if (next.status === 'matched' && next.matchedTarget?.targetId) {
            activeSessionIdRef.current = null;
            const captured = resolveCapturedTarget(next, platformRef.current);
            if (captured) {
              updateDraft({
                target: captured,
                groupConfirmed: false,
                ...(!nameTouchedRef.current
                  ? {
                      destName: deriveDestinationName({
                        platform: platformRef.current,
                        targetId: captured.targetId,
                        targetLabel: captured.targetLabel,
                        chatKind: captured.chatKind,
                      }),
                    }
                  : {}),
              });
            }
          }
        })
        .catch((err: unknown) => {
          if (mounted.current && activeSessionIdRef.current === sessionId) {
            setError(errorMessage(err));
            setSession(null);
            void stopSession(sessionId);
          }
        });
    },
    [stopSession, updateDraft],
  );

  useServerEvent(
    'binding.session',
    (event) => {
      if (session && event.sessionId === session.id) syncBindingSession(event.sessionId);
    },
    Boolean(session && sessionRunning),
  );

  useServerReconnect(
    () => {
      if (session) syncBindingSession(session.id);
    },
    Boolean(session && sessionRunning),
  );

  const resetTarget = (extraPatch: Partial<DestinationQuickDraft> = {}) => {
    const sid = activeSessionIdRef.current;
    if (sid) void stopSession(sid);
    setSession(null);
    nameTouchedRef.current = false;
    updateDraft({
      groupConfirmed: false,
      destName: '',
      target: null,
      manualId: '',
      manualLabel: '',
      ...extraPatch,
    });
    setError(null);
  };

  const handlePlatformChange = (nextPlatform: WizardPlatform) => {
    platformRef.current = nextPlatform;
    const defaults = resolvePlatformDefaults(nextPlatform, providers);
    resetTarget({
      platform: nextPlatform,
      captureMode: 'auto',
      manualType: nextPlatform === 'telegram' ? 'chat' : 'c2c',
      mode: defaults.mode,
      selectedProviderId: defaults.matching.some((m) => m.id === draft.selectedProviderId)
        ? draft.selectedProviderId
        : defaults.defaultProviderId,
    });
  };

  const handleProviderChange = (providerId: string) => {
    resetTarget({ selectedProviderId: providerId, mode: 'reuse' });
  };

  const startListener = async (providerId: string) => {
    if (busyRef.current !== null) return;
    busyRef.current = 'bind';
    setBusy('bind');
    setError(null);
    try {
      const res = await api.chat.createBindingSession(providerId);
      if (!mounted.current) {
        await stopSession(res.session.id);
        return;
      }
      activeSessionIdRef.current = res.session.id;
      setClockMs(Date.now());
      setSession(res.session);
    } catch (err) {
      if (mounted.current) setError(errorMessage(err));
    } finally {
      busyRef.current = null;
      if (mounted.current) setBusy(null);
    }
  };

  const ensureProvider = async (): Promise<string | null> => {
    if (busyRef.current !== null) return null;
    if (draft.mode === 'reuse') {
      if (!draft.selectedProviderId) {
        setError(t('hub.dest.wizard.providerRequired'));
        return null;
      }
      return draft.selectedProviderId;
    }
    if (draft.platform === 'telegram') {
      if (!draft.botToken.trim()) {
        setError(t('hub.dest.wizard.credentialRequired'));
        return null;
      }
    } else if (!draft.qqAppId.trim() || !draft.qqAppSecret.trim()) {
      setError(t('hub.dest.wizard.credentialRequired'));
      return null;
    }
    if (draft.proxyMode === 'custom' && normalizeHttpProxyUrl(draft.proxyUrlInput) === null) {
      setError(t('gateway.providers.proxyUrlInvalid'));
      return null;
    }
    setBusy('verify');
    busyRef.current = 'verify';
    try {
      const config =
        draft.platform === 'qq_official'
          ? { appId: draft.qqAppId.trim(), sandbox: draft.qqSandbox }
          : {};
      const secret =
        draft.platform === 'qq_official'
          ? { appSecret: draft.qqAppSecret.trim() }
          : { botToken: draft.botToken.trim() };
      const proxy = buildProviderProxyPayload(draft.proxyMode, draft.proxyUrlInput);
      const verifyRes = await api.chat.verifyProvider({
        providerType: draft.platform,
        config,
        secret,
        ...proxy,
      });
      if (!mounted.current) return null;
      if (!verifyRes.ok) {
        setError(verifyRes.error ?? t('hub.dest.wizard.credentialRequired'));
        return null;
      }
      const telegramUsername = verifyRes.result?.identity?.username?.trim();
      const telegramName = verifyRes.result?.identity?.name?.trim();
      const telegramUserId = verifyRes.result?.identity?.id?.trim();
      const fallbackName =
        draft.platform === 'telegram'
          ? telegramUsername
            ? `@${telegramUsername}`
            : telegramName || `TG Bot${telegramUserId ? ` (${telegramUserId})` : ''}`
          : `QQ Bot (${draft.qqAppId.trim().slice(0, 8)})`;
      const created = await api.chat.createProvider({
        providerType: draft.platform,
        name: fallbackName,
        enabled: true,
        config,
        secret,
        ...proxy,
      });
      if (!mounted.current) return null;
      setProviders((prev) => [...prev, created.account]);
      updateDraft({ selectedProviderId: created.account.id, mode: 'reuse' });
      return created.account.id;
    } catch (err) {
      setError(errorMessage(err));
      return null;
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const handlePrimary = async () => {
    setError(null);
    const providerId = await ensureProvider();
    if (!mounted.current || !providerId) return;
    await startListener(providerId);
  };

  const handleManualApply = async () => {
    const next = inferManualTarget(
      draft.platform,
      draft.manualType,
      draft.manualId,
      draft.manualLabel,
    );
    if (!next) {
      setError(t('hub.dest.wizard.manualRequired'));
      return;
    }
    if (!(await ensureProvider()) || !mounted.current) return;
    resetTarget({
      target: next,
      groupConfirmed: false,
      destName: deriveDestinationName({
        platform: draft.platform,
        targetId: next.targetId,
        targetLabel: next.targetLabel,
        chatKind: next.chatKind,
      }),
    });
  };

  const handleSave = async () => {
    if (busyRef.current !== null) return;
    const issue = validateDestinationDraft({
      providerAccountId: draft.selectedProviderId,
      target: draft.target,
      groupConfirmed: draft.groupConfirmed,
    });
    if (issue || !draft.target) {
      setError(
        issue === 'provider'
          ? t('hub.dest.wizard.providerRequired')
          : issue === 'group'
            ? t('hub.dest.wizard.groupRequired')
            : t('hub.dest.wizard.targetRequired'),
      );
      return;
    }
    const finalName =
      draft.destName.trim() ||
      deriveDestinationName({
        platform: draft.platform,
        targetId: draft.target.targetId,
        targetLabel: draft.target.targetLabel,
        chatKind: draft.target.chatKind,
      });
    setBusy('save');
    busyRef.current = 'save';
    setError(null);
    try {
      const res = await api.chat.createDestination({
        providerAccountId: draft.selectedProviderId,
        targetType: draft.target.targetType,
        targetId: draft.target.targetId.trim(),
        targetLabel: draft.target.targetLabel.trim() || finalName,
        chatKind: draft.target.chatKind,
        displayName: finalName,
        enabled: true,
        reuseExisting: true,
      });
      formDraft.markSaved();
      toast.notify({ tone: 'success', title: t('hub.dest.wizard.savedNotice') });
      onCompleted?.(res.destination);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const guardParentSubmit = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter') return;
    const el = event.target as HTMLElement;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'BUTTON') return;
    // The inline form lives inside a parent <form>: never let Enter submit it.
    event.preventDefault();
    event.stopPropagation();
  };

  const matchingProviders = providers.filter((p) => p.providerType === draft.platform && p.enabled);
  const listening = sessionRunning;
  const countdownSeconds = session
    ? Math.max(0, Math.ceil((Date.parse(session.expiresAt) - clockMs) / 1000))
    : 0;
  const countdownTtl = session
    ? (session.ttlSeconds ??
      Math.max(1, Math.ceil((session.remainingMs ?? session.remainingSeconds * 1000) / 1000)))
    : 1;
  const countdownPercent = Math.min(100, Math.max(0, (countdownSeconds / countdownTtl) * 100));
  const nameValue =
    draft.destName ||
    (draft.target
      ? deriveDestinationName({
          platform: draft.platform,
          targetId: draft.target.targetId,
          targetLabel: draft.target.targetLabel,
          chatKind: draft.target.chatKind,
        })
      : '');

  return (
    <div className={className ?? 'flex flex-col gap-3'} onKeyDown={guardParentSubmit}>
      <div
        inert={busy !== null || !providersLoaded}
        className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5"
      >
        <DestinationCredentialSection
          platform={draft.platform}
          matchingProviders={matchingProviders}
          mode={draft.mode}
          selectedProviderId={draft.selectedProviderId}
          botToken={draft.botToken}
          qqAppId={draft.qqAppId}
          qqAppSecret={draft.qqAppSecret}
          qqSandbox={draft.qqSandbox}
          proxyMode={draft.proxyMode}
          proxyUrlInput={draft.proxyUrlInput}
          globalProxyUrl={globalProxyUrl}
          onPlatformChange={handlePlatformChange}
          onModeChange={(val) => {
            const nextProviderId =
              val === 'reuse'
                ? matchingProviders.some((m) => m.id === draft.selectedProviderId)
                  ? draft.selectedProviderId
                  : (matchingProviders[0]?.id ?? '')
                : draft.selectedProviderId;
            resetTarget({ mode: val, selectedProviderId: nextProviderId });
          }}
          onProviderChange={handleProviderChange}
          onBotTokenChange={(botToken) => updateDraft({ botToken })}
          onQqAppIdChange={(qqAppId) => updateDraft({ qqAppId })}
          onQqAppSecretChange={(qqAppSecret) => updateDraft({ qqAppSecret })}
          onQqSandboxChange={(qqSandbox) => updateDraft({ qqSandbox })}
          onProxyModeChange={(proxyMode) => updateDraft({ proxyMode })}
          onProxyUrlChange={(proxyUrlInput) => updateDraft({ proxyUrlInput })}
        />
      </div>

      <div
        inert={busy !== null || !providersLoaded}
        className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5"
      >
        <DestinationTargetSection
          platform={draft.platform}
          target={draft.target}
          groupConfirmed={draft.groupConfirmed}
          nameValue={nameValue}
          captureMode={draft.captureMode}
          manualType={draft.manualType}
          manualId={draft.manualId}
          manualLabel={draft.manualLabel}
          busy={busy}
          listening={listening}
          session={session}
          countdownSeconds={countdownSeconds}
          countdownTtl={countdownTtl}
          countdownPercent={countdownPercent}
          onResetTarget={() => resetTarget()}
          onGroupConfirmedChange={(groupConfirmed) => updateDraft({ groupConfirmed })}
          onNameChange={(destName) => {
            nameTouchedRef.current = true;
            updateDraft({ destName });
          }}
          onCaptureModeChange={(captureMode) => resetTarget({ captureMode })}
          onManualTypeChange={(manualType) => updateDraft({ manualType })}
          onManualIdChange={(manualId) => updateDraft({ manualId })}
          onManualLabelChange={(manualLabel) => updateDraft({ manualLabel })}
          onManualApply={() => void handleManualApply()}
          onStopSession={(sessionId) => {
            void stopSession(sessionId);
            setSession(null);
          }}
        />
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={close}>
            {t('common.action.cancel')}
          </Button>
        ) : null}
        {draft.target ? (
          <Button
            type="button"
            variant="primary"
            loading={busy === 'save'}
            onClick={() => {
              void handleSave();
            }}
          >
            {t('hub.dest.wizard.saveAndUse')}
          </Button>
        ) : listening || draft.captureMode !== 'auto' ? null : (
          <Button
            type="button"
            variant="primary"
            loading={busy === 'verify' || busy === 'bind'}
            disabled={!providersLoaded || busy !== null}
            onClick={() => {
              void handlePrimary();
            }}
          >
            {draft.mode === 'new'
              ? t('hub.dest.wizard.verifyAndBind')
              : t('hub.dest.wizard.startBind')}
          </Button>
        )}
      </div>
    </div>
  );
}
