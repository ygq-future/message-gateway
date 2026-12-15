import { useEffect, useState, type SubmitEvent } from 'react';
import {
  Badge,
  Button,
  CodeBlock,
  ConfirmDialog,
  FormField,
  Input,
  LocaleToggle,
  PageHeader,
  SecretInput,
  Skeleton,
  ThemeToggle,
  useI18n,
  useToast,
} from '@mg/ui';
import { MIN_ADMIN_PASSWORD_LENGTH } from '@mg/shared/defaults';
import { CheckCircle2, Eye, EyeOff, KeyRound, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { HTTP_DEFAULTS, QUOTA_DEFAULTS, TOKEN_DEFAULTS } from '../../../defaults';
import { gatewayApi, type SettingsResponse } from '../api';

export function SettingsPage() {
  const { t } = useI18n();
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [runtimeInfo, setRuntimeInfo] = useState<SettingsResponse['runtime'] | null>(null);

  // Network & QQ Quota form
  const [defaultProxyUrl, setDefaultProxyUrl] = useState('');
  const [qqDailyLimit, setQqDailyLimit] = useState(String(QUOTA_DEFAULTS.qqDailyLimit));
  const [qqWarningThreshold, setQqWarningThreshold] = useState(
    String(QUOTA_DEFAULTS.qqWarningThreshold),
  );
  const [httpTimeoutMs, setHttpTimeoutMs] = useState(String(HTTP_DEFAULTS.timeoutMs));
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Internal token reveal / verify / rotate
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [revealingToken, setRevealingToken] = useState(false);
  const [candidateToken, setCandidateToken] = useState('');
  const [verifyingToken, setVerifyingToken] = useState(false);
  const [tokenMatchState, setTokenMatchState] = useState<'idle' | 'matched' | 'mismatch'>('idle');
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);

  // Admin password change
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    gatewayApi
      .getSettings()
      .then((res) => {
        if (!active) return;
        setRuntimeInfo(res.runtime);
        setDefaultProxyUrl(res.settings.defaultProxyUrl ?? '');
        setQqDailyLimit(String(res.settings.qqDailyQuotaLimit));
        setQqWarningThreshold(String(res.settings.qqDailyQuotaWarningThreshold));
        setHttpTimeoutMs(String(res.settings.httpTimeoutMs));
      })
      .catch((err: unknown) => {
        if (!active) return;
        toast.notify({
          tone: 'error',
          title: t('gateway.error.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t, toast]);

  const handleRevealToggle = async () => {
    if (revealedToken !== null) {
      setRevealedToken(null);
      return;
    }
    setRevealingToken(true);
    try {
      const res = await gatewayApi.revealInternalToken();
      setRevealedToken(res.internalApiToken);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setRevealingToken(false);
    }
  };

  const handleVerifyInternalToken = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!candidateToken.trim()) return;
    setVerifyingToken(true);
    setTokenMatchState('idle');
    try {
      const res = await gatewayApi.verifyInternalToken(candidateToken.trim());
      setTokenMatchState(res.matched ? 'matched' : 'mismatch');
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setVerifyingToken(false);
    }
  };

  const handleRotateInternalToken = async () => {
    setRotatingToken(true);
    try {
      const res = await gatewayApi.rotateInternalToken();
      setRevealedToken(res.internalApiToken);
      setRuntimeInfo((prev) =>
        prev ? { ...prev, internalApiTokenPreview: res.internalApiTokenPreview } : prev,
      );
      setRotateConfirmOpen(false);
      setTokenMatchState('idle');
      toast.notify({ tone: 'success', title: t('gateway.settings.tokenRotatedToast') });
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('gateway.error.requestFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setRotatingToken(false);
    }
  };

  const handleSaveNetworkSettings = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSettingsError(null);
    const limitNum = Number(qqDailyLimit.trim());
    const thresholdNum = Number(qqWarningThreshold.trim());
    const timeoutNum = Number(httpTimeoutMs.trim());

    if (
      !Number.isInteger(limitNum) ||
      !Number.isInteger(thresholdNum) ||
      !Number.isInteger(timeoutNum)
    ) {
      setSettingsError('Values must be valid integers');
      return;
    }
    if (thresholdNum > limitNum) {
      setSettingsError(t('gateway.settings.thresholdError'));
      return;
    }

    setSavingSettings(true);
    try {
      const res = await gatewayApi.updateSettings({
        defaultProxyUrl: defaultProxyUrl.trim() || null,
        qqDailyQuotaLimit: limitNum,
        qqDailyQuotaWarningThreshold: thresholdNum,
        httpTimeoutMs: timeoutNum,
      });
      setDefaultProxyUrl(res.settings.defaultProxyUrl ?? '');
      setQqDailyLimit(String(res.settings.qqDailyQuotaLimit));
      setQqWarningThreshold(String(res.settings.qqDailyQuotaWarningThreshold));
      setHttpTimeoutMs(String(res.settings.httpTimeoutMs));
      toast.notify({ tone: 'success', title: t('gateway.settings.savedToast') });
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleChangePassword = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setPasswordError(null);
    if (newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
      setPasswordError(t('common.auth.passwordTooShort', { minLength: MIN_ADMIN_PASSWORD_LENGTH }));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(t('common.auth.passwordMismatch'));
      return;
    }

    setChangingPassword(true);
    try {
      await gatewayApi.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.notify({ tone: 'success', title: t('gateway.settings.passwordChangedToast') });
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : String(err));
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title={t('gateway.settings.title')} />
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const tokenPreview = runtimeInfo?.internalApiTokenPreview ?? TOKEN_DEFAULTS.mask;
  const edge = TOKEN_DEFAULTS.previewEdgeChars;
  const hasMaskedMiddle = tokenPreview.length > TOKEN_DEFAULTS.previewMaskThreshold;
  const tokenHead = hasMaskedMiddle ? tokenPreview.slice(0, edge) : tokenPreview;
  const tokenTail = hasMaskedMiddle ? tokenPreview.slice(-edge) : '';
  const tokenMask = hasMaskedMiddle ? tokenPreview.slice(edge, -edge) : '';

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader title={t('gateway.settings.title')} />
      {/* 1. Internal Service Token */}
      <section className="flex flex-col gap-3.5 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 text-fg-muted" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-fg">{t('gateway.settings.tokenSection')}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {runtimeInfo?.internalApiTokenConfigured ? (
              <Badge tone="success" dot>
                {t('gateway.settings.tokenStatusConfigured')}
              </Badge>
            ) : null}
            <Badge tone="neutral">
              {runtimeInfo?.mode === 'local'
                ? t('gateway.settings.tokenModeLocal')
                : t('gateway.settings.tokenModeProd')}
            </Badge>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-canvas/60 px-3 py-2">
          <span
            className="flex min-w-0 flex-1 items-center overflow-hidden font-mono text-xs text-fg"
            title={tokenPreview}
          >
            <span className="shrink-0">{tokenHead}</span>
            {tokenMask ? (
              <span className="min-w-0 overflow-hidden whitespace-nowrap">{tokenMask}</span>
            ) : null}
            {tokenTail ? <span className="shrink-0">{tokenTail}</span> : null}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={revealingToken}
              leadingIcon={
                revealedToken !== null ? (
                  <EyeOff className="size-3.5" />
                ) : (
                  <Eye className="size-3.5" />
                )
              }
              onClick={() => {
                void handleRevealToggle();
              }}
            >
              {revealedToken !== null
                ? t('gateway.settings.tokenHide')
                : t('gateway.settings.tokenReveal')}
            </Button>
            {runtimeInfo?.canRotateInternalToken ? (
              <Button
                size="sm"
                variant="secondary"
                aria-label={t('gateway.settings.tokenRotate')}
                title={t('gateway.settings.tokenRotate')}
                leadingIcon={<RefreshCw className="size-3.5" />}
                onClick={() => setRotateConfirmOpen(true)}
              >
                <span className="hidden sm:inline">{t('gateway.settings.tokenRotate')}</span>
              </Button>
            ) : null}
          </div>
        </div>

        {revealedToken !== null ? (
          <CodeBlock label="INTERNAL_API_TOKEN" code={revealedToken} copyable />
        ) : null}

        {runtimeInfo && !runtimeInfo.canRotateInternalToken ? (
          <p className="text-xs text-fg-muted">{t('gateway.settings.tokenProdHint')}</p>
        ) : null}

        <form
          onSubmit={(e) => {
            void handleVerifyInternalToken(e);
          }}
          className="flex flex-col gap-2 border-t border-border/70 pt-3 sm:flex-row sm:items-end"
        >
          <FormField label={t('gateway.settings.tokenVerifyLabel')} className="flex-1">
            {({ id }) => (
              <SecretInput
                id={id}
                value={candidateToken}
                onChange={(e) => {
                  setCandidateToken(e.target.value);
                  setTokenMatchState('idle');
                }}
                placeholder={t('gateway.settings.tokenVerifyPlaceholder')}
              />
            )}
          </FormField>
          <Button type="submit" variant="outline" loading={verifyingToken}>
            {t('gateway.settings.tokenVerifyBtn')}
          </Button>
        </form>

        {tokenMatchState === 'matched' ? (
          <div role="status" className="flex items-center gap-2 text-xs font-medium text-success">
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('gateway.settings.tokenVerifyMatched')}</span>
          </div>
        ) : null}

        {tokenMatchState === 'mismatch' ? (
          <div role="alert" className="flex items-center gap-2 text-xs font-medium text-danger">
            <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('gateway.settings.tokenVerifyMismatch')}</span>
          </div>
        ) : null}
      </section>

      {/* 2. Outbound Proxy & QQ Quota Settings */}
      <section className="flex flex-col gap-3.5 rounded-lg border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-fg">{t('gateway.settings.networkSection')}</h2>

        <form
          onSubmit={(e) => {
            void handleSaveNetworkSettings(e);
          }}
          className="flex flex-col gap-3.5"
        >
          <FormField label={t('gateway.settings.field.defaultProxyUrl')}>
            {({ id }) => (
              <Input
                id={id}
                type="url"
                mono
                value={defaultProxyUrl}
                onChange={(e) => setDefaultProxyUrl(e.target.value)}
                placeholder={t('gateway.settings.field.defaultProxyPlaceholder')}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            )}
          </FormField>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField label={t('gateway.settings.field.qqDailyLimit')} required>
              {({ id }) => (
                <Input
                  id={id}
                  type="numeric"
                  mono
                  required
                  value={qqDailyLimit}
                  onChange={(e) => setQqDailyLimit(e.target.value)}
                />
              )}
            </FormField>

            <FormField label={t('gateway.settings.field.qqWarningThreshold')} required>
              {({ id }) => (
                <Input
                  id={id}
                  type="numeric"
                  mono
                  required
                  value={qqWarningThreshold}
                  onChange={(e) => setQqWarningThreshold(e.target.value)}
                />
              )}
            </FormField>

            <FormField label={t('gateway.settings.field.httpTimeoutMs')} required>
              {({ id }) => (
                <Input
                  id={id}
                  type="numeric"
                  mono
                  required
                  value={httpTimeoutMs}
                  onChange={(e) => setHttpTimeoutMs(e.target.value)}
                />
              )}
            </FormField>
          </div>

          {settingsError ? (
            <p role="alert" className="text-xs text-danger">
              {settingsError}
            </p>
          ) : null}

          <div className="flex justify-end">
            <Button type="submit" variant="primary" loading={savingSettings}>
              {t('common.action.save')}
            </Button>
          </div>
        </form>
      </section>

      {/* 3. Admin Password */}
      <section className="flex flex-col gap-3.5 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Lock className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('gateway.settings.passwordSection')}</h2>
        </div>

        {runtimeInfo?.canChangePassword ? (
          <form
            onSubmit={(e) => {
              void handleChangePassword(e);
            }}
            className="flex flex-col gap-3"
          >
            <FormField label={t('gateway.settings.field.currentPassword')} required>
              {({ id }) => (
                <SecretInput
                  id={id}
                  required
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              )}
            </FormField>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label={t('gateway.settings.field.newPassword')} required>
                {({ id }) => (
                  <SecretInput
                    id={id}
                    required
                    minLength={MIN_ADMIN_PASSWORD_LENGTH}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                )}
              </FormField>

              <FormField label={t('gateway.settings.field.confirmPassword')} required>
                {({ id }) => (
                  <SecretInput
                    id={id}
                    required
                    minLength={MIN_ADMIN_PASSWORD_LENGTH}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                )}
              </FormField>
            </div>

            {passwordError ? (
              <p role="alert" className="text-xs text-danger">
                {passwordError}
              </p>
            ) : null}

            <div className="flex justify-end">
              <Button type="submit" variant="secondary" loading={changingPassword}>
                {t('gateway.settings.changePasswordBtn')}
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-xs text-fg-muted">{t('gateway.settings.passwordProdHint')}</p>
        )}
      </section>

      {/* 4. Appearance & Language */}
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-fg">{t('gateway.settings.appearanceSection')}</h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-medium text-fg-muted">{t('common.theme.label')}</span>
          <ThemeToggle variant="segmented" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-3">
          <span className="text-xs font-medium text-fg-muted">{t('common.locale.label')}</span>
          <LocaleToggle variant="segmented" />
        </div>
      </section>

      <ConfirmDialog
        open={rotateConfirmOpen}
        onOpenChange={setRotateConfirmOpen}
        title={t('gateway.settings.tokenRotate')}
        description={t('gateway.settings.tokenRotateConfirm')}
        variant="danger"
        loading={rotatingToken}
        onConfirm={handleRotateInternalToken}
      />
    </div>
  );
}
