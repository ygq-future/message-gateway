import type {
  BindingSessionSnapshot,
  ChannelAliasSummary,
  ProviderAccount,
  ProxyMode,
  PushProviderType,
  PushTargetType,
} from '@mg/shared/contracts';
import { normalizeHttpProxyUrl } from '@mg/shared/proxy';
import { api, buildProviderProxyPayload } from '../../api';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  DrawerPresence,
  Badge,
  Button,
  Checkbox,
  Drawer,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  RadioGroup,
  SecretInput,
  Select,
  Switch,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../../shared/presentation';
import { useServerEvent, useServerReconnect } from '../../api/events-context';
import { ProxyFields } from '../../shared/ProxyFields';

export const DESTINATION_DRAFT_KEY = 'hub:destination:wizard';

export interface DestinationQuickWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted?: (destination: ChannelAliasSummary) => void;
  initialProviderId?: string;
}

import {
  type WizardPlatform,
  type WizardTargetDraft,
  resolvePlatformDefaults,
  resolveCapturedTarget,
  inferManualTarget,
  deriveDestinationName,
  validateDestinationDraft,
} from './destination-model';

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
  const close = useDrawerCloseGuard({
    isDirty: () => false,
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
      title={title}
    >
      <DestinationQuickForm
        initialProviderId={initialProviderId}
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
  const initialManualType: PushTargetType = initialPlatform === 'telegram' ? 'chat' : 'c2c';
  const [platform, setPlatform] = useState<WizardPlatform>(initialPlatform);
  const platformRef = useRef<WizardPlatform>(initialPlatform);
  const [providers, setProviders] = useState<ProviderAccount[]>(initialProviders ?? []);
  const [providersLoaded, setProvidersLoaded] = useState(Boolean(initialProviders));
  const [mode, setMode] = useState<'reuse' | 'new'>(initialMode);
  const [selectedProviderId, setSelectedProviderId] = useState<string>(initialSelectedProviderId);

  const [botToken, setBotToken] = useState('');
  const [qqAppId, setQqAppId] = useState('');
  const [qqAppSecret, setQqAppSecret] = useState('');
  const [qqSandbox, setQqSandbox] = useState(false);
  const [proxyMode, setProxyMode] = useState<ProxyMode>('inherit');
  const [proxyUrlInput, setProxyUrlInput] = useState('');
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [captureMode, setCaptureMode] = useState<'auto' | 'manual'>('auto');

  const [session, setSession] = useState<BindingSessionSnapshot | null>(null);
  const mounted = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);

  const [target, setTarget] = useState<WizardTargetDraft | null>(null);
  const [groupConfirmed, setGroupConfirmed] = useState(false);
  const [destName, setDestName] = useState('');
  const nameTouchedRef = useRef(false);
  const [manualType, setManualType] = useState<PushTargetType>(initialManualType);
  const [manualId, setManualId] = useState('');
  const [manualLabel, setManualLabel] = useState('');

  const [busy, setBusy] = useState<'verify' | 'bind' | 'save' | null>(null);
  const busyRef = useRef<'verify' | 'bind' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clockMs, setClockMs] = useState(() => Date.now());

  const [draftBaseline, setDraftBaseline] = useState<DestinationQuickDraft>(() => ({
    platform: initialPlatform,
    mode: initialMode,
    selectedProviderId: initialSelectedProviderId,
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
    manualType: initialManualType,
    manualId: '',
    manualLabel: '',
  }));
  const formDraft = useDrawerDraft({
    key: DESTINATION_DRAFT_KEY,
    baseline: draftBaseline,
    value: {
      platform,
      mode,
      selectedProviderId,
      botToken,
      qqAppId,
      qqAppSecret,
      qqSandbox,
      proxyMode,
      proxyUrlInput,
      captureMode,
      target,
      groupConfirmed,
      destName,
      manualType,
      manualId,
      manualLabel,
    },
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
    const restored = formDraft.restoredValue;
    setPlatform(restored.platform);
    setMode(restored.mode);
    setSelectedProviderId(restored.selectedProviderId);
    setBotToken(restored.botToken);
    setQqAppId(restored.qqAppId);
    setQqAppSecret(restored.qqAppSecret);
    setQqSandbox(restored.qqSandbox);
    setProxyMode(restored.proxyMode);
    setProxyUrlInput(restored.proxyUrlInput);
    setCaptureMode(restored.captureMode);
    setTarget(restored.target);
    setGroupConfirmed(restored.groupConfirmed);
    setDestName(restored.destName);
    setManualType(restored.manualType);
    setManualId(restored.manualId);
    setManualLabel(restored.manualLabel);
  }
  useEffect(() => {
    if (restoredApplied && formDraft.restoredValue) {
      platformRef.current = formDraft.restoredValue.platform;
      nameTouchedRef.current = !!formDraft.restoredValue.destName;
    }
  }, [restoredApplied, formDraft.restoredValue]);

  const stopSession = useCallback(
    async (sessionId: string | null) => {
      if (!sessionId) return;
      activeSessionIdRef.current = null;
      try {
        await api.chat.cancelBindingSession(sessionId);
      } catch (err) {
        toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
      }
    },
    [toast],
  );

  useEffect(() => {
    let active = true;
    void api.settings
      .get()
      .then((res) => {
        if (active) setGlobalProxyUrl(res.defaultProxyUrl ?? null);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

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
          setPlatform(preferredPlatform);
          setMode('reuse');
          setSelectedProviderId(preferred.id);
          setManualType(preferredManualType);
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
        setMode(defaults.mode);
        setSelectedProviderId(defaults.defaultProviderId);
        setManualType(nextManualType);
        setDraftBaseline((baseline) => ({
          ...baseline,
          platform: nextPlatform,
          mode: defaults.mode,
          selectedProviderId: defaults.defaultProviderId,
          manualType: nextManualType,
        }));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setProvidersLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [initialProviderId, initialProviders]);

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
              setTarget(captured);
              setGroupConfirmed(false);
              if (!nameTouchedRef.current) {
                setDestName(
                  deriveDestinationName({
                    platform: platformRef.current,
                    targetId: captured.targetId,
                    targetLabel: captured.targetLabel,
                    chatKind: captured.chatKind,
                  }),
                );
              }
            }
          }
        })
        .catch((err: unknown) => {
          if (mounted.current && activeSessionIdRef.current === sessionId) {
            setError(err instanceof Error ? err.message : String(err));
            setSession(null);
            void stopSession(sessionId);
          }
        });
    },
    [stopSession],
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

  const resetTarget = () => {
    const sid = activeSessionIdRef.current;
    if (sid) void stopSession(sid);
    setSession(null);
    setGroupConfirmed(false);
    setDestName('');
    nameTouchedRef.current = false;
    setTarget(null);
    setManualId('');
    setManualLabel('');
    setError(null);
  };

  const handlePlatformChange = (nextPlatform: WizardPlatform) => {
    resetTarget();
    platformRef.current = nextPlatform;
    setPlatform(nextPlatform);
    setCaptureMode('auto');
    setManualType(nextPlatform === 'telegram' ? 'chat' : 'c2c');
    setError(null);
    const defaults = resolvePlatformDefaults(nextPlatform, providers);
    setMode(defaults.mode);
    setSelectedProviderId((prev) =>
      defaults.matching.some((m) => m.id === prev) ? prev : defaults.defaultProviderId,
    );
  };

  const handleProviderChange = (providerId: string) => {
    resetTarget();
    setSelectedProviderId(providerId);
    setMode('reuse');
    setError(null);
  };

  const startListener = async (providerId: string) => {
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const ensureProvider = async (): Promise<string | null> => {
    if (busyRef.current !== null) return null;
    if (mode === 'reuse') {
      if (!selectedProviderId) {
        setError(t('hub.dest.wizard.providerRequired'));
        return null;
      }
      return selectedProviderId;
    }
    if (platform === 'telegram') {
      if (!botToken.trim()) {
        setError(t('hub.dest.wizard.credentialRequired'));
        return null;
      }
    } else if (!qqAppId.trim() || !qqAppSecret.trim()) {
      setError(t('hub.dest.wizard.credentialRequired'));
      return null;
    }
    if (proxyMode === 'custom' && normalizeHttpProxyUrl(proxyUrlInput) === null) {
      setError(t('gateway.providers.proxyUrlInvalid'));
      return null;
    }
    setBusy('verify');
    busyRef.current = 'verify';
    try {
      const config =
        platform === 'qq_official' ? { appId: qqAppId.trim(), sandbox: qqSandbox } : {};
      const secret =
        platform === 'qq_official'
          ? { appSecret: qqAppSecret.trim() }
          : { botToken: botToken.trim() };
      const proxy = buildProviderProxyPayload(proxyMode, proxyUrlInput);
      const verifyRes = await api.chat.verifyProvider({
        providerType: platform,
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
        platform === 'telegram'
          ? telegramUsername
            ? `@${telegramUsername}`
            : telegramName || `TG Bot${telegramUserId ? ` (${telegramUserId})` : ''}`
          : `QQ Bot (${qqAppId.trim().slice(0, 8)})`;
      const created = await api.chat.createProvider({
        providerType: platform,
        name: fallbackName,
        enabled: true,
        config,
        secret,
        ...proxy,
      });
      if (!mounted.current) return null;
      setProviders((prev) => [...prev, created.account]);
      setSelectedProviderId(created.account.id);
      setMode('reuse');
      return created.account.id;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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

  const applyTarget = (next: WizardTargetDraft) => {
    setTarget(next);
    setGroupConfirmed(false);
    setError(null);
    if (!nameTouchedRef.current) {
      setDestName(
        deriveDestinationName({
          platform,
          targetId: next.targetId,
          targetLabel: next.targetLabel,
          chatKind: next.chatKind,
        }),
      );
    }
  };

  const handleManualApply = async () => {
    const next = inferManualTarget(platform, manualType, manualId, manualLabel);
    if (!next) {
      setError(t('hub.dest.wizard.manualRequired'));
      return;
    }
    if (!(await ensureProvider()) || !mounted.current) return;
    resetTarget();
    applyTarget(next);
  };

  const handleSave = async () => {
    if (busyRef.current !== null) return;
    const issue = validateDestinationDraft({
      providerAccountId: selectedProviderId,
      target,
      groupConfirmed,
    });
    if (issue || !target) {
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
      destName.trim() ||
      deriveDestinationName({
        platform,
        targetId: target.targetId,
        targetLabel: target.targetLabel,
        chatKind: target.chatKind,
      });
    setBusy('save');
    busyRef.current = 'save';
    setError(null);
    try {
      const res = await api.chat.createDestination({
        providerAccountId: selectedProviderId,
        targetType: target.targetType,
        targetId: target.targetId.trim(),
        targetLabel: target.targetLabel.trim() || finalName,
        chatKind: target.chatKind,
        displayName: finalName,
        enabled: true,
        reuseExisting: true,
      });
      formDraft.markSaved();
      toast.notify({ tone: 'success', title: t('hub.dest.wizard.savedNotice') });
      onCompleted?.(res.destination);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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

  const matchingProviders = providers.filter((p) => p.providerType === platform && p.enabled);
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
    destName ||
    (target
      ? deriveDestinationName({
          platform,
          targetId: target.targetId,
          targetLabel: target.targetLabel,
          chatKind: target.chatKind,
        })
      : '');

  return (
    <div className={className ?? 'flex flex-col gap-3'} onKeyDown={guardParentSubmit}>
      <div
        inert={busy !== null || !providersLoaded}
        className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5"
      >
        <DestinationCredentialSection
          platform={platform}
          matchingProviders={matchingProviders}
          mode={mode}
          selectedProviderId={selectedProviderId}
          botToken={botToken}
          qqAppId={qqAppId}
          qqAppSecret={qqAppSecret}
          qqSandbox={qqSandbox}
          proxyMode={proxyMode}
          proxyUrlInput={proxyUrlInput}
          globalProxyUrl={globalProxyUrl}
          onPlatformChange={handlePlatformChange}
          onModeChange={(val) => {
            resetTarget();
            setMode(val);
            setError(null);
            if (val === 'reuse') {
              setSelectedProviderId((prev) =>
                matchingProviders.some((m) => m.id === prev)
                  ? prev
                  : (matchingProviders[0]?.id ?? ''),
              );
            }
          }}
          onProviderChange={handleProviderChange}
          onBotTokenChange={setBotToken}
          onQqAppIdChange={setQqAppId}
          onQqAppSecretChange={setQqAppSecret}
          onQqSandboxChange={setQqSandbox}
          onProxyModeChange={setProxyMode}
          onProxyUrlChange={setProxyUrlInput}
        />
      </div>

      <div
        inert={busy !== null || !providersLoaded}
        className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5"
      >
        <DestinationTargetSection
          platform={platform}
          target={target}
          groupConfirmed={groupConfirmed}
          nameValue={nameValue}
          captureMode={captureMode}
          manualType={manualType}
          manualId={manualId}
          manualLabel={manualLabel}
          busy={busy}
          listening={listening}
          session={session}
          countdownSeconds={countdownSeconds}
          countdownTtl={countdownTtl}
          countdownPercent={countdownPercent}
          onResetTarget={resetTarget}
          onGroupConfirmedChange={setGroupConfirmed}
          onNameChange={(value) => {
            nameTouchedRef.current = true;
            setDestName(value);
          }}
          onCaptureModeChange={(val) => {
            resetTarget();
            setCaptureMode(val);
          }}
          onManualTypeChange={setManualType}
          onManualIdChange={setManualId}
          onManualLabelChange={setManualLabel}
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
        {target ? (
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
        ) : listening || captureMode !== 'auto' ? null : (
          <Button
            type="button"
            variant="primary"
            loading={busy === 'verify' || busy === 'bind'}
            disabled={!providersLoaded || busy !== null}
            onClick={() => {
              void handlePrimary();
            }}
          >
            {mode === 'new' ? t('hub.dest.wizard.verifyAndBind') : t('hub.dest.wizard.startBind')}
          </Button>
        )}
      </div>
    </div>
  );
}

interface DestinationCredentialSectionProps {
  platform: WizardPlatform;
  matchingProviders: ProviderAccount[];
  mode: 'new' | 'reuse';
  selectedProviderId: string;
  botToken: string;
  qqAppId: string;
  qqAppSecret: string;
  qqSandbox: boolean;
  proxyMode: ProxyMode;
  proxyUrlInput: string;
  globalProxyUrl: string | null;
  onPlatformChange: (platform: WizardPlatform) => void;
  onModeChange: (mode: 'new' | 'reuse') => void;
  onProviderChange: (providerId: string) => void;
  onBotTokenChange: (value: string) => void;
  onQqAppIdChange: (value: string) => void;
  onQqAppSecretChange: (value: string) => void;
  onQqSandboxChange: (checked: boolean) => void;
  onProxyModeChange: (mode: ProxyMode) => void;
  onProxyUrlChange: (url: string) => void;
}

function DestinationCredentialSection({
  platform,
  matchingProviders,
  mode,
  selectedProviderId,
  botToken,
  qqAppId,
  qqAppSecret,
  qqSandbox,
  proxyMode,
  proxyUrlInput,
  globalProxyUrl,
  onPlatformChange,
  onModeChange,
  onProviderChange,
  onBotTokenChange,
  onQqAppIdChange,
  onQqAppSecretChange,
  onQqSandboxChange,
  onProxyModeChange,
  onProxyUrlChange,
}: DestinationCredentialSectionProps) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <RadioGroup
          value={platform}
          aria-label={t('hub.dest.wizard.platform')}
          options={[
            { value: 'telegram', label: t('hub.dest.wizard.platform.telegram') },
            { value: 'qq_official', label: t('hub.dest.wizard.platform.qq_official') },
          ]}
          onValueChange={onPlatformChange}
        />
      </div>

      {matchingProviders.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-fg">{t('hub.dest.wizard.credentialMode')}</span>
          <RadioGroup<'new' | 'reuse'>
            value={mode}
            aria-label={t('hub.dest.wizard.credentialMode')}
            options={[
              { value: 'new', label: t('hub.dest.wizard.botNew') },
              { value: 'reuse', label: t('hub.dest.wizard.botReuse') },
            ]}
            onValueChange={onModeChange}
          />
        </div>
      ) : null}

      {mode === 'reuse' && matchingProviders.length > 0 ? (
        <FormField label={t('hub.dest.col.bot')}>
          {({ id }) => (
            <Select
              id={id}
              value={selectedProviderId || null}
              options={matchingProviders.map((p) => {
                const suffix =
                  p.providerType === 'qq_official' &&
                  typeof p.config.appId === 'string' &&
                  p.config.appId
                    ? ` (AppID ${p.config.appId})`
                    : '';
                return { value: p.id, label: `${p.name}${suffix}` };
              })}
              onValueChange={onProviderChange}
            />
          )}
        </FormField>
      ) : (
        <div className="flex flex-col gap-2">
          {platform === 'telegram' ? (
            <FormField label={t('hub.dest.wizard.botToken')} required>
              {({ id }) => (
                <SecretInput
                  id={id}
                  value={botToken}
                  onChange={(e) => onBotTokenChange(e.target.value)}
                />
              )}
            </FormField>
          ) : (
            <>
              <FormField label={t('hub.dest.wizard.appId')} required>
                {({ id }) => (
                  <Input
                    id={id}
                    inputMode="numeric"
                    {...PASSWORD_MANAGER_IGNORE}
                    value={qqAppId}
                    onChange={(e) => onQqAppIdChange(e.target.value)}
                  />
                )}
              </FormField>
              <FormField label={t('hub.dest.wizard.appSecret')} required>
                {({ id }) => (
                  <SecretInput
                    id={id}
                    value={qqAppSecret}
                    onChange={(e) => onQqAppSecretChange(e.target.value)}
                  />
                )}
              </FormField>
              <div className="flex items-center justify-between">
                <span className="text-xs text-fg">{t('hub.dest.wizard.sandbox')}</span>
                <Switch checked={qqSandbox} onCheckedChange={onQqSandboxChange} />
              </div>
            </>
          )}
          <ProxyFields
            mode={proxyMode}
            url={proxyUrlInput}
            onModeChange={onProxyModeChange}
            onUrlChange={onProxyUrlChange}
            globalUrl={globalProxyUrl}
          />
        </div>
      )}
    </>
  );
}

interface DestinationTargetSectionProps {
  platform: PushProviderType;
  target: WizardTargetDraft | null;
  groupConfirmed: boolean;
  nameValue: string;
  captureMode: 'auto' | 'manual';
  manualType: 'chat' | 'c2c' | 'group';
  manualId: string;
  manualLabel: string;
  busy: 'verify' | 'bind' | 'save' | null;
  listening: boolean;
  session: BindingSessionSnapshot | null;
  countdownSeconds: number;
  countdownTtl: number;
  countdownPercent: number;
  onResetTarget: () => void;
  onGroupConfirmedChange: (checked: boolean) => void;
  onNameChange: (value: string) => void;
  onCaptureModeChange: (mode: 'auto' | 'manual') => void;
  onManualTypeChange: (type: 'chat' | 'c2c' | 'group') => void;
  onManualIdChange: (id: string) => void;
  onManualLabelChange: (label: string) => void;
  onManualApply: () => void;
  onStopSession: (sessionId: string) => void;
}

function DestinationTargetSection({
  platform,
  target,
  groupConfirmed,
  nameValue,
  captureMode,
  manualType,
  manualId,
  manualLabel,
  busy,
  listening,
  session,
  countdownSeconds,
  countdownTtl,
  countdownPercent,
  onResetTarget,
  onGroupConfirmedChange,
  onNameChange,
  onCaptureModeChange,
  onManualTypeChange,
  onManualIdChange,
  onManualLabelChange,
  onManualApply,
  onStopSession,
}: DestinationTargetSectionProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [copiedCode, setCopiedCode] = useState(false);
  const bindCommand = session ? (session.command || session.commandText || '').trim() : '';

  const handleCopyCommand = () => {
    if (!bindCommand) return;
    void copyText(bindCommand).then((ok) => {
      if (ok) {
        setCopiedCode(true);
        toast.notify({ tone: 'success', title: t('hub.dest.wizard.bindCodeCopied') });
        window.setTimeout(() => setCopiedCode(false), 1800);
      } else {
        toast.notify({ tone: 'error', title: t('hub.dest.wizard.bindCodeCopyFailed') });
      }
    });
  };

  if (target) {
    return (
      <div className="mg-enter flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-fg">
            <span className="truncate">
              {target.targetLabel || `${target.targetType}:${target.targetId}`}
            </span>
            {target.targetLabel ? (
              <span className="truncate font-mono text-[11px] text-fg-subtle">
                {target.targetId}
              </span>
            ) : null}
          </span>
          <span className="flex items-center gap-1.5">
            <Badge tone={target.chatKind === 'group' ? 'warning' : 'neutral'}>
              {target.chatKind === 'group'
                ? t('hub.routing.destKindGroup')
                : t('hub.routing.destKindPersonal')}
            </Badge>
            <Button type="button" size="sm" variant="ghost" onClick={onResetTarget}>
              {t('hub.dest.wizard.rebind')}
            </Button>
          </span>
        </div>
        {target.chatKind === 'group' ? (
          <Checkbox
            checked={groupConfirmed}
            onCheckedChange={onGroupConfirmedChange}
            label={t('hub.routing.destGroupConfirm')}
            description={t('hub.routing.destGroupWarning')}
          />
        ) : null}
        <FormField label={t('hub.dest.wizard.name')} hint={t('hub.dest.wizard.autoNamed')}>
          {({ id }) => (
            <Input id={id} value={nameValue} onChange={(e) => onNameChange(e.target.value)} />
          )}
        </FormField>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <RadioGroup<'auto' | 'manual'>
        value={captureMode}
        aria-label={t('hub.dest.wizard.bindMode')}
        options={[
          {
            value: 'auto',
            label: t('hub.dest.wizard.bindModeAuto'),
            description: t('hub.dest.wizard.bindModeAutoHint'),
          },
          {
            value: 'manual',
            label: t('hub.dest.wizard.bindModeManual'),
            description: t('hub.dest.wizard.bindModeManualHint'),
          },
        ]}
        onValueChange={onCaptureModeChange}
      />

      {captureMode === 'manual' ? (
        <div className="mg-enter flex flex-col gap-2">
          <p className="text-[11px] text-fg-muted">
            {platform === 'telegram'
              ? t('hub.dest.wizard.manualHintTelegram')
              : t('hub.dest.wizard.manualHintQq')}
          </p>
          {platform === 'qq_official' ? (
            <FormField label={t('hub.dest.wizard.manualType')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={manualType}
                  options={[
                    { value: 'c2c', label: t('hub.routing.destKindPersonal') },
                    { value: 'group', label: t('hub.routing.destKindGroup') },
                  ]}
                  onValueChange={onManualTypeChange}
                />
              )}
            </FormField>
          ) : null}
          <FormField
            label={
              platform === 'telegram'
                ? t('hub.dest.wizard.manualIdTelegram')
                : t('hub.dest.wizard.manualIdQq')
            }
            required
          >
            {({ id }) => (
              <Input
                id={id}
                inputMode={platform === 'telegram' ? 'numeric' : undefined}
                signed={platform === 'telegram'}
                value={manualId}
                onChange={(e) => onManualIdChange(e.target.value)}
                placeholder={
                  platform === 'telegram' ? '123456789 / -100...' : 'user_openid / group_openid'
                }
              />
            )}
          </FormField>
          <FormField label={t('hub.dest.wizard.manualLabel')}>
            {({ id }) => (
              <Input
                id={id}
                value={manualLabel}
                onChange={(e) => onManualLabelChange(e.target.value)}
              />
            )}
          </FormField>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={busy === 'verify'}
              onClick={onManualApply}
            >
              {t('hub.dest.wizard.useManual')}
            </Button>
          </div>
        </div>
      ) : listening && session ? (
        <div className="mg-enter flex flex-col gap-2">
          <p className="text-[11px] text-fg-muted">{t('hub.dest.wizard.bindCodeHint')}</p>
          <div className="flex items-center justify-between gap-2 rounded border border-border bg-surface px-2.5 py-1.5">
            <code className="truncate font-mono text-sm font-semibold text-fg select-all">
              {bindCommand || '—'}
            </code>
            <div className="flex shrink-0 items-center gap-1.5">
              {bindCommand ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('common.action.copy')}
                  title={t('common.action.copy')}
                  onClick={handleCopyCommand}
                  leadingIcon={
                    copiedCode ? (
                      <Check className="size-3.5 text-success" />
                    ) : (
                      <Copy className="size-3.5" />
                    )
                  }
                />
              ) : null}
              <Badge tone="accent" mono>
                {t('hub.dest.wizard.bindCountdown', { seconds: countdownSeconds })}
              </Badge>
            </div>
          </div>
          <div
            role="progressbar"
            aria-label={t('hub.dest.wizard.bindCountdown', { seconds: countdownSeconds })}
            aria-valuemin={0}
            aria-valuemax={countdownTtl}
            aria-valuenow={countdownSeconds}
            className="h-1.5 w-full overflow-hidden rounded-full bg-subtle"
          >
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out"
              style={{ width: `${countdownPercent}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-fg-muted">{t('hub.dest.wizard.waiting')}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onStopSession(session.id)}
            >
              {t('hub.dest.wizard.stopBind')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
