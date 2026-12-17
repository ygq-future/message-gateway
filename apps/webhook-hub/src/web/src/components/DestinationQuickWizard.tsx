import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Checkbox,
  Drawer,
  FormField,
  Input,
  RadioGroup,
  SecretInput,
  Select,
  Switch,
  useI18n,
  useToast,
} from '@mg/ui';
import {
  hubApi,
  type BindingSessionSnapshot,
  type GatewayProviderAccount,
  type PushTargetType,
} from '../api';

export interface DestinationQuickWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompleted?: (destination: ChannelAliasSummary) => void;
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
const DEFAULT_POLL_INTERVAL_MS = 1200;

export function DestinationQuickWizard({
  open,
  onOpenChange,
  onCompleted,
}: DestinationQuickWizardProps) {
  const { t } = useI18n();
  if (!open) return null;
  return (
    <Drawer open onOpenChange={onOpenChange} title={t('hub.dest.wizard.title')}>
      <DestinationQuickForm
        onCancel={() => onOpenChange(false)}
        onCompleted={(destination) => {
          onCompleted?.(destination);
          onOpenChange(false);
        }}
      />
    </Drawer>
  );
}

export interface DestinationQuickFormProps {
  onCompleted?: (destination: ChannelAliasSummary) => void;
  onCancel?: () => void;
  /** Preloaded providers (tests or callers that already fetched them). */
  initialProviders?: GatewayProviderAccount[];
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
  className,
}: DestinationQuickFormProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [platform, setPlatform] = useState<WizardPlatform>('telegram');
  const platformRef = useRef<WizardPlatform>('telegram');
  const [providers, setProviders] = useState<GatewayProviderAccount[]>(initialProviders ?? []);
  const [providersLoaded, setProvidersLoaded] = useState(Boolean(initialProviders));
  const [mode, setMode] = useState<'reuse' | 'new'>(
    () => resolvePlatformDefaults('telegram', initialProviders ?? []).mode,
  );
  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    () => resolvePlatformDefaults('telegram', initialProviders ?? []).defaultProviderId,
  );

  const [botToken, setBotToken] = useState('');
  const [qqAppId, setQqAppId] = useState('');
  const [qqAppSecret, setQqAppSecret] = useState('');
  const [qqSandbox, setQqSandbox] = useState(false);

  const [session, setSession] = useState<BindingSessionSnapshot | null>(null);
  const mounted = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);

  const [target, setTarget] = useState<WizardTargetDraft | null>(null);
  const [groupConfirmed, setGroupConfirmed] = useState(false);
  const [destName, setDestName] = useState('');
  const nameTouchedRef = useRef(false);
  const [manualType, setManualType] = useState<PushTargetType>('c2c');
  const [manualId, setManualId] = useState('');
  const [manualLabel, setManualLabel] = useState('');

  const [busy, setBusy] = useState<'verify' | 'bind' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stopSession = useCallback(
    async (sessionId: string | null) => {
      if (!sessionId) return;
      activeSessionIdRef.current = null;
      try {
        await hubApi.cancelBindingSession(sessionId);
      } catch (err) {
        toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
      }
    },
    [toast],
  );

  useEffect(() => {
    if (initialProviders) return;
    let active = true;
    void hubApi
      .listGatewayProviders()
      .then((res) => {
        if (!active) return;
        const list = res.accounts ?? [];
        setProviders(list);
        const defaults = resolvePlatformDefaults(platformRef.current, list);
        setMode(defaults.mode);
        setSelectedProviderId((prev) =>
          defaults.matching.some((m) => m.id === prev) ? prev : defaults.defaultProviderId,
        );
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
  }, [initialProviders]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const sid = activeSessionIdRef.current;
      if (sid) void stopSession(sid);
    };
  }, [stopSession]);

  useEffect(() => {
    if (!session || session.status !== 'listening') return;
    let active = true;
    const timer = window.setTimeout(() => {
      void hubApi
        .getBindingSession(session.id)
        .then((res) => {
          if (!active) return;
          const next = res.session;
          setSession(next);
          if (next.status === 'matched' && next.capturedTargetId) {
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
          if (active) {
            setError(err instanceof Error ? err.message : String(err));
            setSession(null);
            void stopSession(session.id);
          }
        });
    }, DEFAULT_POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [session, stopSession]);

  const resetTarget = () => {
    resetTarget();
    setManualId('');
    setManualLabel('');
    setError(null);
  };

  const handlePlatformChange = (nextPlatform: WizardPlatform) => {
    const sid = activeSessionIdRef.current;
    if (sid) void stopSession(sid);
    platformRef.current = nextPlatform;
    setPlatform(nextPlatform);
    setSession(null);
    setTarget(null);
    setGroupConfirmed(false);
    setDestName('');
    nameTouchedRef.current = false;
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
      const res = await hubApi.createBindingSession(providerId);
      if (!mounted.current) {
        await stopSession(res.session.id);
        return;
      }
      activeSessionIdRef.current = res.session.id;
      setSession(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const ensureProvider = async (): Promise<string | null> => {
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
    setBusy('verify');
    try {
      const config =
        platform === 'qq_official' ? { appId: qqAppId.trim(), sandbox: qqSandbox } : {};
      const secret =
        platform === 'qq_official'
          ? { appSecret: qqAppSecret.trim() }
          : { botToken: botToken.trim() };
      const verifyRes = await hubApi.verifyGatewayProvider({
        providerType: platform,
        config,
        secret,
      });
      if (!mounted.current) return null;
      if (!verifyRes.ok) {
        setError(verifyRes.error ?? t('hub.dest.wizard.credentialRequired'));
        return null;
      }
      const fallbackName =
        platform === 'telegram' ? 'Telegram Bot' : `QQ Bot (${qqAppId.trim().slice(0, 8)})`;
      const created = await hubApi.createGatewayProvider({
        providerType: platform,
        name: fallbackName,
        enabled: true,
        config,
        secret,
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
    const issue = validateDestinationDraft({
      providerAccountId: mode === 'reuse' ? selectedProviderId : '',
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
    setError(null);
    try {
      const res = await hubApi.createDestination({
        providerAccountId: selectedProviderId,
        targetType: target.targetType,
        targetId: target.targetId.trim(),
        targetLabel: target.targetLabel.trim() || finalName,
        chatKind: target.chatKind,
        displayName: finalName,
        enabled: true,
        reuseExisting: true,
      });
      toast.notify({ tone: 'success', title: t('hub.dest.wizard.savedNotice') });
      onCompleted?.(res.destination);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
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
  const listening = session?.status === 'listening';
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <RadioGroup
            value={platform}
            aria-label={t('hub.dest.wizard.platform')}
            options={[
              { value: 'telegram', label: t('hub.dest.wizard.platform.telegram') },
              { value: 'qq_official', label: t('hub.dest.wizard.platform.qq_official') },
            ]}
            onValueChange={(val) => handlePlatformChange(val)}
          />
          {matchingProviders.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                resetTarget();
                if (mode === 'reuse') {
                  setMode('new');
                  return;
                }
                setMode('reuse');
                setSelectedProviderId(
                  (prev) =>
                    (matchingProviders.some((m) => m.id === prev) ? prev : '') ||
                    matchingProviders[0]!.id,
                );
              }}
            >
              {mode === 'reuse' ? t('hub.dest.wizard.botNew') : t('hub.dest.wizard.botReuse')}
            </Button>
          ) : null}
        </div>

        {mode === 'reuse' && matchingProviders.length > 0 ? (
          <FormField label={t('hub.dest.col.bot')}>
            {({ id }) => (
              <Select
                id={id}
                value={selectedProviderId || null}
                options={matchingProviders.map((p) => ({ value: p.id, label: p.name }))}
                onValueChange={handleProviderChange}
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
                    onChange={(e) => setBotToken(e.target.value)}
                  />
                )}
              </FormField>
            ) : (
              <>
                <FormField label={t('hub.dest.wizard.appId')} required>
                  {({ id }) => (
                    <Input id={id} value={qqAppId} onChange={(e) => setQqAppId(e.target.value)} />
                  )}
                </FormField>
                <FormField label={t('hub.dest.wizard.appSecret')} required>
                  {({ id }) => (
                    <SecretInput
                      id={id}
                      value={qqAppSecret}
                      onChange={(e) => setQqAppSecret(e.target.value)}
                    />
                  )}
                </FormField>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-fg">{t('hub.dest.wizard.sandbox')}</span>
                  <Switch checked={qqSandbox} onCheckedChange={setQqSandbox} />
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <div
        inert={busy !== null || !providersLoaded}
        className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5"
      >
        {target ? (
          <div className="flex flex-col gap-2">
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
                <Button type="button" size="sm" variant="ghost" onClick={resetTarget}>
                  {t('hub.dest.wizard.rebind')}
                </Button>
              </span>
            </div>
            {target.chatKind === 'group' ? (
              <Checkbox
                checked={groupConfirmed}
                onCheckedChange={setGroupConfirmed}
                label={t('hub.routing.destGroupConfirm')}
                description={t('hub.routing.destGroupWarning')}
              />
            ) : null}
            <FormField label={t('hub.dest.wizard.name')} hint={t('hub.dest.wizard.autoNamed')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={nameValue}
                  onChange={(e) => {
                    nameTouchedRef.current = true;
                    setDestName(e.target.value);
                  }}
                />
              )}
            </FormField>
          </div>
        ) : listening && session ? (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] text-fg-muted">{t('hub.dest.wizard.bindCodeHint')}</p>
            <div className="flex items-center justify-between gap-2 rounded border border-border bg-surface px-2.5 py-1.5">
              <code className="truncate font-mono text-sm font-semibold text-fg">
                {session.command}
              </code>
              <Badge tone="accent" mono>
                {t('hub.dest.wizard.bindCountdown', { seconds: session.remainingSeconds })}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-fg-muted">{t('hub.dest.wizard.waiting')}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void stopSession(session.id);
                  setSession(null);
                }}
              >
                {t('hub.dest.wizard.stopBind')}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-fg-muted">{t('hub.dest.wizard.bindModeAuto')}</p>
        )}

        <details className="group">
          <summary className="cursor-pointer text-[11px] font-medium text-fg-muted select-none hover:text-fg">
            {t('hub.dest.wizard.bindModeManual')}
          </summary>
          <div className="mt-2 flex flex-col gap-2">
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
                    onValueChange={(val) => setManualType(val)}
                  />
                )}
              </FormField>
            ) : null}
            <FormField label={t('hub.dest.wizard.manualId')} required>
              {({ id }) => (
                <Input
                  id={id}
                  value={manualId}
                  onChange={(e) => setManualId(e.target.value)}
                  placeholder={platform === 'telegram' ? '123456789 or -100...' : 'OpenID'}
                />
              )}
            </FormField>
            <FormField label={t('hub.dest.wizard.manualLabel')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={manualLabel}
                  onChange={(e) => setManualLabel(e.target.value)}
                />
              )}
            </FormField>
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleManualApply()}
              >
                {t('hub.dest.wizard.useManual')}
              </Button>
            </div>
          </div>
        </details>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        {onCancel ? (
          <Button type="button" variant="ghost" onClick={onCancel}>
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
        ) : listening ? null : (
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
