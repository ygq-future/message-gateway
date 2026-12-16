import { useCallback, useEffect, useRef, useState } from 'react';
import type { PushFormat, PushProviderType } from '@mg/shared/contracts';
import { Badge, Button, StepWizard, useI18n, useToast, type WizardStep } from '@mg/ui';
import { ArrowLeft } from 'lucide-react';
import {
  BINDING_DEFAULTS,
  PROVIDER_ACCOUNT_DEFAULTS,
  PROVIDER_SELECTION,
  RECORD_DEFAULTS,
  TEST_PUSH_DEFAULTS,
  UI_DEFAULTS,
} from '../../../defaults';
import {
  GatewayApiError,
  gatewayApi,
  type BindingSession,
  type ChannelAlias,
  type ProviderAccount,
  type ProviderProxyMode,
  type ProviderTargetType,
  type TestPushResponse,
  type VerifyCredentialsResponse,
} from '../api';
import { buildProviderProxyPayload, isValidProviderProxyUrl } from '../proxy';
import { Step3BindAliasPanel, Step4TestPushPanel } from './wizard/BindAndTestSteps';
import { Step1CredentialsPanel, Step2CapturePanel } from './wizard/CredentialsAndCaptureSteps';

export interface BindingWizardProps {
  accounts: ProviderAccount[];
  channels: ChannelAlias[];
  initialProviderType?: PushProviderType;
  initialAccount?: ProviderAccount;
  globalProxyUrl?: string | null;
  onAccountsChanged: () => Promise<void>;
  onChannelsChanged: () => Promise<void>;
  onClose: () => void;
}

export function BindingWizard({
  accounts,
  channels,
  initialProviderType = PROVIDER_SELECTION.providerType,
  initialAccount,
  globalProxyUrl = null,
  onAccountsChanged,
  onChannelsChanged,
  onClose,
}: BindingWizardProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [step, setStep] = useState(0);

  // Step 1 state
  const [accountMode, setAccountMode] = useState<'existing' | 'create'>(
    initialAccount || accounts.length > 0 ? 'existing' : 'create',
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    initialAccount?.id ?? accounts[0]?.id ?? '',
  );
  const [draftType, setDraftType] = useState<PushProviderType>(
    initialAccount?.providerType ?? initialProviderType,
  );
  const [draftName, setDraftName] = useState('');
  const [draftAppId, setDraftAppId] = useState('');
  const [draftAppSecret, setDraftAppSecret] = useState('');
  const [draftSandbox, setDraftSandbox] = useState(false);
  const [draftBotToken, setDraftBotToken] = useState('');
  const [draftProxyMode, setDraftProxyMode] = useState<ProviderProxyMode>(
    PROVIDER_ACCOUNT_DEFAULTS.proxyMode,
  );
  const [draftProxyUrl, setDraftProxyUrl] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyResp, setVerifyResp] = useState<VerifyCredentialsResponse | null>(null);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [activeAccount, setActiveAccount] = useState<ProviderAccount | null>(
    initialAccount ?? accounts[0] ?? null,
  );

  // Step 2 state
  const [captureMode, setCaptureMode] = useState<'auto' | 'manual'>('auto');
  const [session, setSession] = useState<BindingSession | null>(null);
  const [startingSession, setStartingSession] = useState(false);
  const [countdownSec, setCountdownSec] = useState(BINDING_DEFAULTS.ttlMs / 1000);
  const activeSessionIdRef = useRef<string | null>(null);
  const [targetType, setTargetType] = useState<ProviderTargetType>(
    (initialAccount?.providerType ?? initialProviderType) === 'telegram'
      ? PROVIDER_SELECTION.telegramTargetType
      : PROVIDER_SELECTION.qqTargetType,
  );
  const [targetId, setTargetId] = useState('');
  const [targetLabel, setTargetLabel] = useState('');

  // Step 3 state
  const [aliasMode, setAliasMode] = useState<'existing' | 'create'>(
    channels.length > 0 ? 'existing' : 'create',
  );
  const [selectedAliasId, setSelectedAliasId] = useState<string>(channels[0]?.id ?? '');
  const [newAliasSlug, setNewAliasSlug] = useState('');
  const [newAliasDisplayName, setNewAliasDisplayName] = useState('');
  const [newAliasDesc, setNewAliasDesc] = useState('');
  const [savingBinding, setSavingBinding] = useState(false);
  const [bindingSaved, setBindingSaved] = useState(false);
  const [step3Notice, setStep3Notice] = useState<string | null>(null);
  const [step3Error, setStep3Error] = useState<string | null>(null);

  // Step 4 state
  const [testTitle, setTestTitle] = useState<string>(TEST_PUSH_DEFAULTS.title);
  const [testContent, setTestContent] = useState<string>(TEST_PUSH_DEFAULTS.content);
  const [testFormat, setTestFormat] = useState<PushFormat>('markdown');
  const [sendingTest, setSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<TestPushResponse | null>(null);

  const resolvedAccount =
    accountMode === 'existing'
      ? (activeAccount ?? accounts.find((a) => a.id === selectedAccountId) ?? null)
      : null;
  const resolvedProviderType: PushProviderType =
    accountMode === 'create' ? draftType : (resolvedAccount?.providerType ?? draftType);

  const cancelRunningSession = useCallback(async () => {
    const sid = activeSessionIdRef.current;
    if (!sid) return;
    activeSessionIdRef.current = null;
    try {
      const res = await gatewayApi.cancelBindingSession(sid);
      setSession(res.session);
    } catch {
      // Session may already have expired or closed.
    }
  }, []);

  useEffect(() => {
    return () => {
      const sid = activeSessionIdRef.current;
      if (sid) {
        activeSessionIdRef.current = null;
        void gatewayApi.cancelBindingSession(sid).catch(() => {});
      }
    };
  }, []);

  const activeSessionId = session?.id ?? null;
  const activeSessionStatus = session?.status ?? null;
  const activeSessionExpiresAt = session?.expiresAt ?? null;
  const isSessionRunning =
    activeSessionStatus === 'starting' || activeSessionStatus === 'listening';

  const tRef = useRef(t);
  const toastRef = useRef(toast);
  useEffect(() => {
    tRef.current = t;
    toastRef.current = toast;
  }, [t, toast]);

  // Independent countdown ticker — never interrupts session status polling.
  useEffect(() => {
    if (!activeSessionId || !activeSessionExpiresAt || !isSessionRunning) {
      return;
    }
    const expiresAtMs = Date.parse(activeSessionExpiresAt);
    const tickCountdown = () => {
      setCountdownSec(Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)));
    };
    tickCountdown();
    const countdownTimer = window.setInterval(tickCountdown, UI_DEFAULTS.bindingCountdownTickMs);
    return () => {
      window.clearInterval(countdownTimer);
    };
  }, [activeSessionId, activeSessionExpiresAt, isSessionRunning]);

  // Independent binding session poller — fires fast initial check (300ms) then every 1000ms.
  useEffect(() => {
    if (!activeSessionId || !isSessionRunning) {
      return;
    }

    let cancelled = false;
    let inFlight = false;

    const pollOnce = () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      void gatewayApi
        .getBindingSession(activeSessionId)
        .then((res) => {
          if (cancelled) return;
          setSession(res.session);
          if (res.session.status === 'matched' && res.session.matchedTarget) {
            activeSessionIdRef.current = null;
            setTargetType(res.session.matchedTarget.targetType);
            setTargetId(res.session.matchedTarget.targetId);
            if (res.session.matchedTarget.senderName) {
              setTargetLabel(res.session.matchedTarget.senderName);
            }
            toastRef.current.notify({
              tone: 'success',
              title: tRef.current('gateway.wizard.capturedSuccess'),
              description: res.session.matchedTarget.targetId,
            });
          } else if (
            res.session.status === 'expired' ||
            res.session.status === 'failed' ||
            res.session.status === 'cancelled'
          ) {
            activeSessionIdRef.current = null;
          }
        })
        .catch(() => {
          // Transient poll failure; next 1s tick retries until TTL expiry or cancel.
        })
        .finally(() => {
          inFlight = false;
        });
    };

    const initialTimer = window.setTimeout(pollOnce, UI_DEFAULTS.bindingInitialPollDelayMs);
    const pollTimer = window.setInterval(pollOnce, UI_DEFAULTS.bindingPollIntervalMs);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(pollTimer);
    };
  }, [activeSessionId, isSessionRunning]);

  const handleVerifyStep1 = async () => {
    setStep1Error(null);
    setVerifyResp(null);
    setVerifying(true);
    try {
      if (accountMode === 'existing') {
        if (!selectedAccountId) {
          setStep1Error(t('gateway.wizard.selectAccount'));
          return;
        }
        const res = await gatewayApi.verifySavedProvider(selectedAccountId);
        setVerifyResp(res);
        if (res.ok) {
          setActiveAccount(accounts.find((a) => a.id === selectedAccountId) ?? null);
          toast.notify({
            tone: 'success',
            title: t('gateway.providers.verifySuccess', { latencyMs: res.result?.latencyMs ?? 0 }),
          });
        }
        return;
      }

      const trimmedName = draftName.trim();
      if (!trimmedName) {
        setStep1Error(t('gateway.providers.field.name'));
        return;
      }
      const config =
        draftType === 'qq_official' ? { appId: draftAppId.trim(), sandbox: draftSandbox } : {};
      const secret =
        draftType === 'qq_official'
          ? { appSecret: draftAppSecret.trim() }
          : { botToken: draftBotToken.trim() };
      if (draftProxyMode === 'custom' && !isValidProviderProxyUrl(draftProxyUrl)) {
        setStep1Error(t('gateway.providers.proxyUrlInvalid'));
        return;
      }
      const proxy = buildProviderProxyPayload(draftProxyMode, draftProxyUrl);

      const verify = await gatewayApi.verifyDraftProvider({
        providerType: draftType,
        config,
        secret,
        ...proxy,
      });
      setVerifyResp(verify);
      if (!verify.ok) return;

      const created = await gatewayApi.createProvider({
        providerType: draftType,
        name: trimmedName,
        enabled: RECORD_DEFAULTS.enabled,
        config,
        secret,
        ...proxy,
      });
      setActiveAccount(created.account);
      setSelectedAccountId(created.account.id);
      setAccountMode('existing');
      setTargetType(
        created.account.providerType === 'telegram'
          ? PROVIDER_SELECTION.telegramTargetType
          : PROVIDER_SELECTION.qqTargetType,
      );
      await onAccountsChanged();
      toast.notify({ tone: 'success', title: t('gateway.providers.savedToast') });
    } catch (err) {
      setStep1Error(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleStartBindingSession = async () => {
    if (!resolvedAccount) return;
    setStartingSession(true);
    try {
      await cancelRunningSession();
      const res = await gatewayApi.createBindingSession(resolvedAccount.id);
      activeSessionIdRef.current = res.session.id;
      setSession(res.session);
      setCountdownSec(res.session.ttlSeconds);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setStartingSession(false);
    }
  };

  const handleSaveBinding = async () => {
    if (!resolvedAccount || !targetId.trim()) return;
    setStep3Error(null);
    setStep3Notice(null);
    setSavingBinding(true);

    try {
      let channelId = selectedAliasId;
      if (aliasMode === 'create') {
        const created = await gatewayApi.createChannel({
          alias: newAliasSlug.trim(),
          displayName: newAliasDisplayName.trim() || newAliasSlug.trim(),
          description: newAliasDesc.trim() || null,
          enabled: RECORD_DEFAULTS.enabled,
        });
        channelId = created.channel.id;
        setSelectedAliasId(channelId);
        setAliasMode('existing');
      }

      if (!channelId) {
        setStep3Error(t('gateway.wizard.selectAlias'));
        return;
      }

      try {
        await gatewayApi.createBinding(channelId, {
          providerAccountId: resolvedAccount.id,
          targetType,
          targetId: targetId.trim(),
          targetLabel: targetLabel.trim() || null,
          enabled: RECORD_DEFAULTS.enabled,
        });
        setBindingSaved(true);
        setStep3Notice(t('gateway.wizard.bindingSaved'));
        await Promise.all([onChannelsChanged(), onAccountsChanged()]);
        toast.notify({ tone: 'success', title: t('gateway.wizard.bindingSaved') });
      } catch (err) {
        if (err instanceof GatewayApiError && err.status === 409) {
          setBindingSaved(true);
          setStep3Notice(t('gateway.wizard.bindingExists'));
          await onChannelsChanged();
        } else {
          throw err;
        }
      }
    } catch (err) {
      setStep3Error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingBinding(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!resolvedAccount || !targetId.trim()) return;
    setSendingTest(true);
    setTestResult(null);
    try {
      const res = await gatewayApi.testPush(resolvedAccount.id, {
        targetType,
        targetId: targetId.trim(),
        title: testTitle.trim() || undefined,
        content: testContent.trim() || undefined,
        format: testFormat,
      });
      setTestResult(res);
      if (res.ok) {
        toast.notify({
          tone: 'success',
          title: t('gateway.wizard.testPushSuccess', { latencyMs: res.latencyMs }),
        });
      }
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setSendingTest(false);
    }
  };

  const steps: WizardStep[] = [
    {
      id: 'credentials',
      title: t('gateway.wizard.step1.title'),
      summary: t('gateway.wizard.step1.summary'),
      canProceed: accountMode === 'existing' && Boolean(resolvedAccount),
      content: (
        <Step1CredentialsPanel
          accounts={accounts}
          accountMode={accountMode}
          selectedAccountId={selectedAccountId}
          draftType={draftType}
          draftName={draftName}
          draftAppId={draftAppId}
          draftAppSecret={draftAppSecret}
          draftSandbox={draftSandbox}
          draftBotToken={draftBotToken}
          draftProxyMode={draftProxyMode}
          draftProxyUrl={draftProxyUrl}
          globalProxyUrl={globalProxyUrl}
          verifying={verifying}
          verifyResp={verifyResp}
          error={step1Error}
          onAccountModeChange={(mode) => {
            setAccountMode(mode);
            setStep1Error(null);
            if (mode === 'create') setVerifyResp(null);
          }}
          onSelectAccount={(accountId) => {
            setSelectedAccountId(accountId);
            const found = accounts.find((a) => a.id === accountId) ?? null;
            setActiveAccount(found);
            setVerifyResp(null);
            setStep1Error(null);
            if (found) {
              setTargetType(
                found.providerType === 'telegram'
                  ? PROVIDER_SELECTION.telegramTargetType
                  : PROVIDER_SELECTION.qqTargetType,
              );
            }
          }}
          onDraftTypeChange={(type) => {
            setDraftType(type);
            setTargetType(
              type === 'telegram'
                ? PROVIDER_SELECTION.telegramTargetType
                : PROVIDER_SELECTION.qqTargetType,
            );
            setVerifyResp(null);
          }}
          onDraftNameChange={setDraftName}
          onDraftAppIdChange={setDraftAppId}
          onDraftAppSecretChange={setDraftAppSecret}
          onDraftSandboxChange={setDraftSandbox}
          onDraftBotTokenChange={setDraftBotToken}
          onDraftProxyModeChange={setDraftProxyMode}
          onDraftProxyUrlChange={setDraftProxyUrl}
          onVerify={() => {
            void handleVerifyStep1();
          }}
        />
      ),
    },
    {
      id: 'capture',
      title: t('gateway.wizard.step2.title'),
      summary: t('gateway.wizard.step2.summary'),
      canProceed: targetId.trim().length > 0,
      content: (
        <Step2CapturePanel
          providerType={resolvedProviderType}
          hasAccount={Boolean(resolvedAccount)}
          captureMode={captureMode}
          session={session}
          startingSession={startingSession}
          countdownSec={countdownSec}
          targetType={targetType}
          targetId={targetId}
          targetLabel={targetLabel}
          onCaptureModeChange={(mode) => {
            if (mode === 'manual') void cancelRunningSession();
            setCaptureMode(mode);
          }}
          onStartListener={() => {
            void handleStartBindingSession();
          }}
          onCancelListener={() => {
            void cancelRunningSession();
          }}
          onTargetTypeChange={setTargetType}
          onTargetIdChange={setTargetId}
          onTargetLabelChange={setTargetLabel}
        />
      ),
    },
    {
      id: 'bind',
      title: t('gateway.wizard.step3.title'),
      summary: t('gateway.wizard.step3.summary'),
      canProceed: bindingSaved,
      content: (
        <Step3BindAliasPanel
          accountName={resolvedAccount?.name ?? ''}
          targetType={targetType}
          targetId={targetId}
          targetLabel={targetLabel}
          channels={channels}
          aliasMode={aliasMode}
          selectedAliasId={selectedAliasId}
          newAliasSlug={newAliasSlug}
          newAliasDisplayName={newAliasDisplayName}
          newAliasDesc={newAliasDesc}
          saving={savingBinding}
          notice={step3Notice}
          error={step3Error}
          onAliasModeChange={(mode) => {
            setAliasMode(mode);
            setStep3Error(null);
          }}
          onSelectAlias={(id) => {
            setSelectedAliasId(id);
            setBindingSaved(false);
          }}
          onNewAliasSlugChange={setNewAliasSlug}
          onNewAliasDisplayNameChange={setNewAliasDisplayName}
          onNewAliasDescChange={setNewAliasDesc}
          onTargetLabelChange={setTargetLabel}
          onSaveBinding={() => {
            void handleSaveBinding();
          }}
        />
      ),
    },
    {
      id: 'test-push',
      title: t('gateway.wizard.step4.title'),
      summary: t('gateway.wizard.step4.summary'),
      canProceed: true,
      content: (
        <Step4TestPushPanel
          title={testTitle}
          content={testContent}
          format={testFormat}
          sending={sendingTest}
          result={testResult}
          onTitleChange={setTestTitle}
          onContentChange={setTestContent}
          onFormatChange={setTestFormat}
          onSend={() => {
            void handleSendTestPush();
          }}
        />
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<ArrowLeft className="size-3.5" />}
            onClick={() => {
              void cancelRunningSession();
              onClose();
            }}
          >
            {t('gateway.wizard.backToList')}
          </Button>
          <h2 className="text-sm font-semibold text-fg">{t('gateway.wizard.title')}</h2>
        </div>
        {resolvedAccount ? <Badge tone="accent">{resolvedAccount.name}</Badge> : null}
      </div>

      <div className="max-w-3xl">
        <StepWizard
          steps={steps}
          currentStep={step}
          onStepChange={(next) => {
            if (step === 1 && next !== 1) void cancelRunningSession();
            setStep(next);
          }}
          onComplete={() => {
            void cancelRunningSession();
            onClose();
          }}
        />
      </div>
    </div>
  );
}
