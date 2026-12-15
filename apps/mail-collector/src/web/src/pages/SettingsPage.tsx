import { useEffect, useState, type SubmitEvent } from 'react';
import {
  Badge,
  Button,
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
import { Globe, KeyRound, Network, Palette, PlugZap, ShieldCheck } from 'lucide-react';
import { MIN_ADMIN_PASSWORD_LENGTH } from '@mg/shared/defaults';
import { collectorApi, type CollectorSettings, type SettingsTestResult } from '../api';
import { isValidProxyUrl } from '../presentation';

export function SettingsPage() {
  const { t } = useI18n();
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<CollectorSettings | null>(null);
  const [hubUrl, setHubUrl] = useState('');
  const [token, setToken] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [savingProxy, setSavingProxy] = useState(false);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<SettingsTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [clearingToken, setClearingToken] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    collectorApi
      .getSettings()
      .then((response) => {
        if (!active) return;
        setSettings(response.settings);
        setHubUrl(response.settings.hubBaseUrl);
        setProxyUrl(response.settings.proxyUrl ?? '');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setFormError(
          t('collector.settings.saveFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const saveSettings = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const trimmedToken = token.trim();
      const response = await collectorApi.updateSettings(
        settings?.paired
          ? {}
          : {
              hubBaseUrl: hubUrl.trim(),
              ...(trimmedToken.length > 0 ? { internalApiToken: trimmedToken } : {}),
            },
      );
      setSettings(response.settings);
      setHubUrl(response.settings.hubBaseUrl);
      setToken('');
      toast.notify({ tone: 'success', title: t('collector.settings.hubSaved') });
    } catch (err) {
      setFormError(
        t('collector.settings.saveFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  const saveProxy = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProxyError(null);
    const trimmed = proxyUrl.trim();
    if (trimmed.length > 0 && !isValidProxyUrl(trimmed)) {
      setProxyError(t('collector.settings.proxyInvalid'));
      return;
    }
    setSavingProxy(true);
    try {
      const response = await collectorApi.updateSettings({ proxyUrl: trimmed });
      setSettings(response.settings);
      setProxyUrl(response.settings.proxyUrl ?? '');
      toast.notify({ tone: 'success', title: t('collector.settings.proxySaved') });
    } catch (err) {
      setProxyError(
        t('collector.settings.saveFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setSavingProxy(false);
    }
  };

  const clearCustomToken = async () => {
    setFormError(null);
    setClearingToken(true);
    try {
      const response = await collectorApi.updateSettings({ clearInternalToken: true });
      setSettings(response.settings);
      setToken('');
      toast.notify({ tone: 'success', title: t('collector.settings.tokenCleared') });
    } catch (err) {
      setFormError(
        t('collector.settings.saveFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setClearingToken(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestError(null);
    try {
      setTestResult(await collectorApi.testSettings());
    } catch (err) {
      setTestResult(null);
      setTestError(
        t('collector.settings.testFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setTesting(false);
    }
  };

  const changePassword = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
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
      await collectorApi.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.notify({ tone: 'success', title: t('collector.settings.passwordChanged') });
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : String(err));
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title={t('collector.settings.title')} />
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-36 w-full" />
      </div>
    );
  }

  const tokenTone = settings?.hasCustomInternalToken
    ? 'success'
    : settings?.internalApiTokenConfigured
      ? 'info'
      : 'warning';

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader
        title={t('collector.settings.title')}
        meta={
          <Badge tone="neutral" mono>
            {typeof window === 'undefined' ? t('collector.service.port') : window.location.host}
          </Badge>
        }
        sticky
      />

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Globe className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('collector.settings.hubTitle')}</h2>
        </div>
        <p className="text-xs text-fg-muted">{t('collector.settings.hubDesc')}</p>

        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void saveSettings(event);
          }}
        >
          <FormField label={t('collector.settings.hubUrl')} required>
            {({ id }) => (
              <Input
                id={id}
                value={hubUrl}
                mono
                placeholder={t('collector.settings.hubUrlPlaceholder')}
                onChange={(event) => setHubUrl(event.target.value)}
                disabled={settings?.paired}
              />
            )}
          </FormField>

          {settings?.paired ? (
            <div className="flex flex-col gap-1 rounded-md border border-border/80 bg-canvas/40 p-2.5">
              <Badge tone="success" dot>
                {t('collector.settings.paired')}
              </Badge>
              <p className="text-xs text-fg-muted">{t('collector.settings.pairedDesc')}</p>
            </div>
          ) : (
            <>
              <FormField
                label={t('collector.settings.tokenLabel')}
                hint={t('collector.settings.tokenHint')}
              >
                {({ id }) => (
                  <SecretInput
                    id={id}
                    value={token}
                    preserveExisting
                    onChange={(event) => setToken(event.target.value)}
                  />
                )}
              </FormField>

              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={tokenTone} dot>
                  {settings?.hasCustomInternalToken
                    ? t('collector.settings.tokenCustom')
                    : t('collector.settings.tokenRuntime')}
                </Badge>
                {settings?.hasCustomInternalToken ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    loading={clearingToken}
                    onClick={() => {
                      void clearCustomToken();
                    }}
                  >
                    {t('collector.settings.tokenClear')}
                  </Button>
                ) : null}
              </div>
            </>
          )}

          {formError ? (
            <p role="alert" className="text-xs text-danger">
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" loading={saving}>
              {t('collector.settings.save')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<PlugZap className="size-3.5" />}
              loading={testing}
              onClick={() => {
                void testConnection();
              }}
            >
              {testing ? t('collector.settings.testing') : t('collector.settings.test')}
            </Button>
          </div>
        </form>

        {testResult ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={testResult.connected ? 'success' : 'warning'} dot>
              {testResult.connected
                ? t('collector.settings.reachable')
                : t('collector.settings.unreachable')}
            </Badge>
            <Badge tone="neutral" mono>
              {t('collector.settings.latency', { ms: testResult.latencyMs })}
            </Badge>
            {testResult.service ? (
              <Badge tone="info" mono>
                {testResult.service}
              </Badge>
            ) : null}
            {testResult.error ? (
              <span className="truncate text-xs text-danger">{testResult.error}</span>
            ) : null}
          </div>
        ) : null}
        {testError ? (
          <p role="alert" className="text-xs text-danger">
            {testError}
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Network className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('collector.settings.proxyTitle')}</h2>
        </div>
        <p className="text-xs text-fg-muted">{t('collector.settings.proxyDesc')}</p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void saveProxy(event);
          }}
        >
          <FormField
            label={t('collector.settings.proxyUrl')}
            hint={t('collector.settings.proxyHint')}
          >
            {({ id }) => (
              <Input
                id={id}
                value={proxyUrl}
                mono
                placeholder={t('collector.settings.proxyUrlPlaceholder')}
                onChange={(event) => setProxyUrl(event.target.value)}
              />
            )}
          </FormField>
          {proxyError ? (
            <p role="alert" className="text-xs text-danger">
              {proxyError}
            </p>
          ) : null}
          <Button type="submit" size="sm" loading={savingProxy}>
            {t('collector.settings.save')}
          </Button>
        </form>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('collector.settings.securityTitle')}</h2>
        </div>
        <p className="text-xs text-fg-muted">{t('collector.settings.securityDesc')}</p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void changePassword(event);
          }}
        >
          <FormField label={t('collector.settings.currentPassword')} required>
            {({ id }) => (
              <SecretInput
                id={id}
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            )}
          </FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('collector.settings.newPassword')} required>
              {({ id }) => (
                <SecretInput
                  id={id}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                />
              )}
            </FormField>
            <FormField label={t('collector.settings.confirmPassword')} required>
              {({ id }) => (
                <SecretInput
                  id={id}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              )}
            </FormField>
          </div>
          {passwordError ? (
            <p role="alert" className="text-xs text-danger">
              {passwordError}
            </p>
          ) : null}
          <Button
            type="submit"
            size="sm"
            leadingIcon={<KeyRound className="size-3.5" />}
            loading={changingPassword}
          >
            {t('collector.settings.changePassword')}
          </Button>
        </form>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Palette className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">
            {t('collector.settings.appearanceTitle')}
          </h2>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-medium text-fg">{t('common.theme.label')}</span>
          <ThemeToggle variant="segmented" />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-medium text-fg">{t('common.locale.label')}</span>
          <LocaleToggle variant="segmented" />
        </div>
      </section>
    </div>
  );
}
