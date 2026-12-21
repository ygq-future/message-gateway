import { useEffect, useState, type SubmitEvent } from 'react';
import { MIN_ADMIN_PASSWORD_LENGTH } from '@mg/shared/defaults';
import {
  AUDIT_RETENTION_OPTIONS,
  DEFAULT_AUDIT_RETENTION_DAYS,
  INTERNAL_MAIL_RETENTION_DAYS_MAX,
} from '@mg/shared/contracts';
import {
  Button,
  FormField,
  Input,
  LocaleToggle,
  PageHeader,
  RadioGroup,
  SecretInput,
  Select,
  Skeleton,
  Tabs,
  ThemeToggle,
  useI18n,
  useToast,
} from '@mg/ui';
import { FlaskConical, KeyRound, Network, Palette, ShieldCheck } from 'lucide-react';
import { hubApi, type HubSettings } from '../api';
import { gatewayApi, type GatewaySettings } from '../api/chat';
import { MailDedupSettings } from '../features/source/MailDedupSettings';
import { NetworkSettings } from '../features/network/NetworkSettings';
import { TwoFactorSection } from '../features/security/TwoFactorSection';
import { RedactionPage } from './RedactionPage';

export function SettingsPage({
  onOpenDryRun,
  onSignedOutAll,
}: {
  onOpenDryRun?: () => void;
  onSignedOutAll?: () => void;
} = {}) {
  const { t } = useI18n();
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<HubSettings | null>(null);
  const [proxyUrl, setProxyUrl] = useState('');
  const [savingProxy, setSavingProxy] = useState(false);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [chatSettings, setChatSettings] = useState<GatewaySettings | null>(null);
  const [chatQqLimit, setChatQqLimit] = useState('1000');
  const [chatQqWarning, setChatQqWarning] = useState('800');
  const [chatHttpTimeout, setChatHttpTimeout] = useState('15000');
  const [chatSaving, setChatSaving] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [retentionSaving, setRetentionSaving] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    hubApi
      .getSettings()
      .then((response) => {
        if (!active) return;
        setSettings(response);
        setProxyUrl(response.defaultProxyUrl ?? '');
      })
      .catch((err: unknown) => {
        if (!active) {
          toast.notify({
            tone: 'error',
            title: t('hub.settings.loadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    gatewayApi
      .getSettings()
      .then((res) => {
        if (!active) return;
        setChatSettings(res.settings);
        setChatQqLimit(String(res.settings.qqDailyQuotaLimit));
        setChatQqWarning(String(res.settings.qqDailyQuotaWarningThreshold));
        setChatHttpTimeout(String(res.settings.httpTimeoutMs));
      })
      .catch((err: unknown) => {
        if (active) setChatError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [t, toast]);

  const saveProxy = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProxyError(null);
    setSavingProxy(true);
    try {
      const response = await hubApi.updateSettings({
        defaultProxyUrl: proxyUrl.trim() || null,
      });
      setSettings(response);
      setProxyUrl(response.defaultProxyUrl ?? '');
      toast.notify({ tone: 'success', title: t('hub.settings.proxySaved') });
    } catch (err) {
      setProxyError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProxy(false);
    }
  };

  const saveChatSettings = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setChatError(null);
    const limit = Number(chatQqLimit.trim());
    const warning = Number(chatQqWarning.trim());
    const timeout = Number(chatHttpTimeout.trim());
    if (!Number.isInteger(limit) || !Number.isInteger(warning) || !Number.isInteger(timeout)) {
      setChatError(t('gateway.settings.invalidNumber'));
      return;
    }
    if (warning > limit) {
      setChatError(t('gateway.settings.thresholdError'));
      return;
    }
    setChatSaving(true);
    try {
      const res = await gatewayApi.updateSettings({
        qqDailyQuotaLimit: limit,
        qqDailyQuotaWarningThreshold: warning,
        httpTimeoutMs: timeout,
      });
      setChatSettings(res.settings);
      setChatQqLimit(String(res.settings.qqDailyQuotaLimit));
      setChatQqWarning(String(res.settings.qqDailyQuotaWarningThreshold));
      setChatHttpTimeout(String(res.settings.httpTimeoutMs));
      toast.notify({ tone: 'success', title: t('gateway.settings.savedToast') });
    } catch (err) {
      setChatError(err instanceof Error ? err.message : String(err));
    } finally {
      setChatSaving(false);
    }
  };

  const changeRetention = async (
    update: Pick<
      Parameters<typeof hubApi.updateSettings>[0],
      'auditRetentionDays' | 'internalMailRetention'
    >,
  ) => {
    if (!settings || retentionSaving) return;
    setRetentionSaving(true);
    try {
      const response = await hubApi.updateSettings(update);
      setSettings(response);
      toast.notify({ tone: 'success', title: t('hub.settings.retentionSaved') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setRetentionSaving(false);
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
      await hubApi.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.notify({ tone: 'success', title: t('hub.settings.passwordChanged') });
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : String(err));
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title={t('hub.settings.title')} />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <PageHeader
        title={t('hub.settings.title')}
        sticky
        actions={
          onOpenDryRun ? (
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<FlaskConical className="size-3.5" />}
              onClick={onOpenDryRun}
            >
              {t('hub.nav.dryRun')}
            </Button>
          ) : null
        }
      />

      <Tabs
        items={[
          {
            value: 'privacy',
            label: t('hub.settings.tab.privacy'),
            content: (
              <div className="flex flex-col gap-4">
                <section className="flex flex-wrap items-start gap-x-8 gap-y-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="size-4 text-fg-muted" aria-hidden="true" />
                      <h2 className="text-sm font-semibold text-fg">
                        {t('hub.settings.retentionTitle')}
                      </h2>
                    </div>
                    <RadioGroup
                      value={String(settings?.auditRetentionDays ?? DEFAULT_AUDIT_RETENTION_DAYS)}
                      options={AUDIT_RETENTION_OPTIONS.map((days) => ({
                        value: String(days),
                        label: t('hub.settings.retentionDays', { days }),
                      }))}
                      onValueChange={(value) => {
                        void changeRetention({ auditRetentionDays: Number(value) });
                      }}
                      aria-label={t('hub.settings.retentionTitle')}
                      className={retentionSaving ? 'pointer-events-none opacity-60' : undefined}
                    />
                    <p className="text-xs text-fg-muted">{t('hub.settings.retentionDesc')}</p>
                  </div>
                  {settings && (
                    <FormField
                      className="max-w-full min-w-0 flex-1 basis-72 gap-2 [&>div:first-child]:min-h-5 [&>div:first-child]:items-center"
                      label={t('hub.settings.mailRetention')}
                      hint={t('hub.settings.mailRetentionHint')}
                    >
                      {({ id, describedBy }) => (
                        <Select
                          id={id}
                          aria-describedby={describedBy}
                          className="my-0.5 w-full max-w-64"
                          disabled={retentionSaving}
                          value={
                            settings.internalMailRetention.sourceSpecific
                              ? 'specific'
                              : settings.internalMailRetention.retainRawPayload
                                ? String(settings.internalMailRetention.rawRetentionDays)
                                : '0'
                          }
                          options={[
                            ...(settings.internalMailRetention.sourceSpecific
                              ? [
                                  {
                                    value: 'specific',
                                    label: t('hub.settings.mailRetentionSpecific'),
                                    disabled: true,
                                  },
                                ]
                              : []),
                            { value: '0', label: t('hub.settings.mailRetentionOff') },
                            ...Array.from({ length: INTERNAL_MAIL_RETENTION_DAYS_MAX }, (_, i) => ({
                              value: String(i + 1),
                              label: t('hub.settings.retentionDays', { days: i + 1 }),
                            })),
                          ]}
                          onValueChange={(value) =>
                            void changeRetention({
                              internalMailRetention: {
                                retainRawPayload: value !== '0',
                                rawRetentionDays:
                                  Number(value) || settings.internalMailRetention.rawRetentionDays,
                              },
                            })
                          }
                        />
                      )}
                    </FormField>
                  )}
                </section>

                <MailDedupSettings />

                <RedactionPage />
              </div>
            ),
          },
          {
            value: 'network',
            label: t('hub.settings.tab.network'),
            content: (
              <div className="flex flex-col gap-4">
                <NetworkSettings />

                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <Network className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.proxyTitle')}
                    </h2>
                  </div>
                  <p className="text-xs text-fg-muted">{t('hub.settings.proxyDesc')}</p>
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                      void saveProxy(event);
                    }}
                  >
                    <FormField
                      label={t('hub.settings.proxyUrl')}
                      hint={t('hub.settings.proxyHint')}
                    >
                      {({ id, describedBy }) => (
                        <Input
                          id={id}
                          type="url"
                          aria-describedby={describedBy}
                          value={proxyUrl}
                          onChange={(event) => setProxyUrl(event.target.value)}
                          placeholder={t('hub.settings.proxyUrlPlaceholder')}
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          className="font-mono"
                        />
                      )}
                    </FormField>
                    {proxyError ? (
                      <p role="alert" className="text-xs text-danger">
                        {proxyError}
                      </p>
                    ) : null}
                    <div>
                      <Button type="submit" size="sm" loading={savingProxy}>
                        {t('hub.settings.proxySave')}
                      </Button>
                    </div>
                  </form>
                </section>

                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <Network className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('gateway.settings.networkSection')}
                    </h2>
                  </div>
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                      void saveChatSettings(event);
                    }}
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <FormField label={t('gateway.settings.field.qqDailyLimit')} required>
                        {({ id }) => (
                          <Input
                            id={id}
                            type="numeric"
                            mono
                            value={chatQqLimit}
                            onChange={(event) => setChatQqLimit(event.target.value)}
                            disabled={!chatSettings}
                          />
                        )}
                      </FormField>
                      <FormField label={t('gateway.settings.field.qqWarningThreshold')} required>
                        {({ id }) => (
                          <Input
                            id={id}
                            type="numeric"
                            mono
                            value={chatQqWarning}
                            onChange={(event) => setChatQqWarning(event.target.value)}
                            disabled={!chatSettings}
                          />
                        )}
                      </FormField>
                      <FormField label={t('gateway.settings.field.httpTimeoutMs')} required>
                        {({ id }) => (
                          <Input
                            id={id}
                            type="numeric"
                            mono
                            value={chatHttpTimeout}
                            onChange={(event) => setChatHttpTimeout(event.target.value)}
                            disabled={!chatSettings}
                          />
                        )}
                      </FormField>
                    </div>
                    {chatError ? (
                      <p role="alert" className="text-xs text-danger">
                        {chatError}
                      </p>
                    ) : null}
                    <div>
                      <Button type="submit" size="sm" loading={chatSaving} disabled={!chatSettings}>
                        {t('common.action.save')}
                      </Button>
                    </div>
                  </form>
                </section>
              </div>
            ),
          },
          {
            value: 'account',
            label: t('hub.settings.tab.account'),
            content: (
              <div className="flex flex-col gap-4">
                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <KeyRound className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.securityTitle')}
                    </h2>
                  </div>
                  <p className="text-xs text-fg-muted">{t('hub.settings.securityDesc')}</p>
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                      void changePassword(event);
                    }}
                  >
                    <FormField label={t('hub.settings.currentPassword')} required>
                      {({ id }) => (
                        <SecretInput
                          id={id}
                          value={currentPassword}
                          onChange={(event) => setCurrentPassword(event.target.value)}
                        />
                      )}
                    </FormField>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <FormField label={t('hub.settings.newPassword')} required>
                        {({ id }) => (
                          <SecretInput
                            id={id}
                            value={newPassword}
                            minLength={MIN_ADMIN_PASSWORD_LENGTH}
                            onChange={(event) => setNewPassword(event.target.value)}
                          />
                        )}
                      </FormField>
                      <FormField label={t('hub.settings.confirmPassword')} required>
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
                    <div>
                      <Button type="submit" size="sm" loading={changingPassword}>
                        {t('hub.settings.changePassword')}
                      </Button>
                    </div>
                  </form>
                </section>

                <TwoFactorSection onSignedOutAll={onSignedOutAll} />
              </div>
            ),
          },
          {
            value: 'appearance',
            label: t('hub.settings.tab.appearance'),
            content: (
              <div className="flex flex-col gap-4">
                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <Palette className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.appearanceTitle')}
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
            ),
          },
        ]}
      />
    </div>
  );
}
