import { useEffect, useState, type SubmitEvent } from 'react';
import { MIN_ADMIN_PASSWORD_LENGTH } from '@mg/shared/defaults';
import {
  AUDIT_RETENTION_OPTIONS,
  DEFAULT_AUDIT_RETENTION_DAYS,
  INTERNAL_MAIL_RETENTION_DAYS_MAX,
} from '../../../defaults';
import {
  Badge,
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
  openModule,
  useI18n,
  useToast,
} from '@mg/ui';
import {
  ExternalLink,
  FlaskConical,
  Globe,
  KeyRound,
  Network,
  Palette,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  hubApi,
  type GatewayOverviewSummary,
  type GatewayTestResult,
  type HubSettings,
} from '../api';
import { MailDedupSettings } from '../components/MailDedupSettings';
import { NetworkSettings } from '../components/network/NetworkSettings';
import { RedactionPage } from './RedactionPage';

export function SettingsPage({
  initialTab = 'privacy',
  onOpenDryRun,
  onOpenStatus,
}: {
  initialTab?: 'privacy' | 'network' | 'diagnostics';
  onOpenDryRun?: () => void;
  onOpenStatus?: () => void;
} = {}) {
  const { t } = useI18n();
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<string>(initialTab);
  const [gatewayOverview, setGatewayOverview] = useState<GatewayOverviewSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<HubSettings | null>(null);
  const [proxyUrl, setProxyUrl] = useState('');
  const [savingProxy, setSavingProxy] = useState(false);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [gatewayUrl, setGatewayUrl] = useState('');
  const [savingGateway, setSavingGateway] = useState(false);
  const [gatewayError, setGatewayError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<GatewayTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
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
        setGatewayUrl(response.gatewayBaseUrl);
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
    hubApi
      .getGatewayOverview()
      .then((res) => {
        if (active) setGatewayOverview(res);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [t, toast]);

  const saveGateway = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setGatewayError(null);
    setSavingGateway(true);
    try {
      const response = await hubApi.updateSettings({ gatewayBaseUrl: gatewayUrl.trim() });
      setSettings(response);
      setGatewayUrl(response.gatewayBaseUrl);
      toast.notify({ tone: 'success', title: t('hub.settings.gatewaySaved') });
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGateway(false);
    }
  };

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

  const testGateway = async () => {
    setTesting(true);
    setTestError(null);
    try {
      setTestResult(await hubApi.testGateway());
    } catch (err) {
      setTestError(
        t('hub.settings.gatewayError', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
      setTestResult(null);
    } finally {
      setTesting(false);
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
      <PageHeader title={t('hub.settings.title')} sticky />

      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        items={[
          {
            value: 'privacy',
            label: t('hub.settings.tab.privacy'),
            content: (
              <div className="flex flex-col gap-4">
                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.retentionTitle')}
                    </h2>
                  </div>
                  <p className="text-xs text-fg-muted">{t('hub.settings.retentionDesc')}</p>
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
                  {settings && (
                    <FormField
                      label={t('hub.settings.mailRetention')}
                      hint={t('hub.settings.mailRetentionHint')}
                    >
                      {({ id, describedBy }) => (
                        <Select
                          id={id}
                          aria-describedby={describedBy}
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
                    <Button type="submit" size="sm" loading={changingPassword}>
                      {t('hub.settings.changePassword')}
                    </Button>
                  </form>
                </section>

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
          {
            value: 'diagnostics',
            label: t('hub.settings.tab.diagnostics'),
            content: (
              <div className="flex flex-col gap-4">
                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    {onOpenStatus ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="order-last ml-auto"
                        onClick={onOpenStatus}
                      >
                        {t('hub.overview.title')}
                      </Button>
                    ) : null}
                    <Globe className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.gatewayTitle')}
                    </h2>
                    {settings?.gatewayPaired ? (
                      <Badge tone="success" dot>
                        {t('hub.settings.gatewayPaired')}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-xs text-fg-muted">
                    {settings?.gatewayPaired
                      ? t('hub.settings.gatewayPairedHint')
                      : t('hub.settings.gatewayDesc')}
                  </p>
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={(event) => {
                      void saveGateway(event);
                    }}
                  >
                    <FormField label={t('hub.settings.gatewayUrl')}>
                      {({ id }) => (
                        <Input
                          id={id}
                          value={gatewayUrl}
                          disabled={settings?.gatewayPaired ?? false}
                          onChange={(event) => setGatewayUrl(event.target.value)}
                          placeholder={t('hub.settings.gatewayUrlPlaceholder')}
                          className="font-mono"
                        />
                      )}
                    </FormField>
                    {gatewayError ? (
                      <p role="alert" className="text-xs text-danger">
                        {gatewayError}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="submit"
                        size="sm"
                        loading={savingGateway}
                        disabled={settings?.gatewayPaired ?? false}
                      >
                        {t('hub.settings.gatewaySave')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        leadingIcon={<RefreshCw className="size-3.5" />}
                        loading={testing}
                        onClick={() => {
                          void testGateway();
                        }}
                      >
                        {testing ? t('hub.settings.gatewayTesting') : t('hub.settings.gatewayTest')}
                      </Button>
                    </div>
                  </form>
                  {testResult ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone={testResult.reachable ? 'success' : 'warning'} dot>
                        {testResult.reachable
                          ? t('hub.settings.gatewayReachable')
                          : t('hub.settings.gatewayStale')}
                      </Badge>
                      <Badge tone="neutral" mono>
                        {t('hub.settings.gatewayLatency', { ms: testResult.latencyMs })}
                      </Badge>
                      <Badge tone="neutral">
                        {t('hub.settings.gatewayChannels', { count: testResult.channels.length })}
                      </Badge>
                    </div>
                  ) : null}
                  {testError ? (
                    <p role="alert" className="text-xs text-danger">
                      {testError}
                    </p>
                  ) : null}
                </section>

                <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.gatewaySummaryTitle')}
                    </h2>
                    {onOpenDryRun ? (
                      <Button
                        size="sm"
                        variant="outline"
                        leadingIcon={<FlaskConical className="size-3.5" />}
                        onClick={onOpenDryRun}
                      >
                        {t('hub.nav.dryRun')}
                      </Button>
                    ) : null}
                  </div>
                  {gatewayOverview ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral" mono>
                        {t('hub.settings.gatewayRetrying', {
                          count: gatewayOverview.deliveries.retrying,
                        })}
                      </Badge>
                      <Badge
                        tone={gatewayOverview.deliveries.deadLetter > 0 ? 'danger' : 'neutral'}
                        mono
                      >
                        {t('hub.settings.gatewayDeadLetter', {
                          count: gatewayOverview.deliveries.deadLetter,
                        })}
                      </Badge>
                    </div>
                  ) : (
                    <p className="text-fg-muted">{t('hub.dest.gatewayOffline')}</p>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      trailingIcon={<ExternalLink className="size-3.5" />}
                      onClick={() => openModule('mail-collector')}
                    >
                      {t('hub.overview.module.mail')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      trailingIcon={<ExternalLink className="size-3.5" />}
                      onClick={() => openModule('gateway')}
                    >
                      {t('hub.overview.module.gateway')}
                    </Button>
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
