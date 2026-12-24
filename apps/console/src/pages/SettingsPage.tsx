import { errorMessage } from '../shared/error-message';
import type { GatewaySettings, HubSettings, ProxyHealthSnapshot } from '@mg/shared/contracts';
import { DEFAULT_MESSAGE_RETENTION_DAYS, MESSAGE_RETENTION_OPTIONS } from '@mg/shared/contracts';
import {
  Button,
  LocaleToggle,
  PageHeader,
  RadioGroup,
  Skeleton,
  Tabs,
  ThemeToggle,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import { FlaskConical, Palette, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useServerEvent } from '../api/events-context';
import { BackupSettings } from '../features/backup/BackupSettings';
import { NetworkSettings } from '../features/network/NetworkSettings';
import { TwoFactorSection } from '../features/security/TwoFactorSection';
import { GatewaySettingsSection } from '../features/settings/GatewaySettingsSection';
import { GlobalProxySection } from '../features/settings/GlobalProxySection';
import { PasswordSection } from '../features/settings/PasswordSection';
import { MailDedupSettings } from '../features/source/MailDedupSettings';
import { useAsyncResource } from '../shared/use-async-resource';
import { RedactionPage } from './RedactionPage';
import { isSettingsTab, writeCachedSettingsTab, type SettingsTab } from './settings-tabs';

export function SettingsPage({
  activeTab: controlledTab,
  onTabChange,
  onOpenDryRun,
  onSignedOutAll,
}: {
  activeTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
  onOpenDryRun?: () => void;
  onSignedOutAll?: () => void;
} = {}) {
  const { t } = useI18n();
  const toast = useToast();
  const [uncontrolledTab, setUncontrolledTab] = useState<SettingsTab>('privacy');
  const activeTab = controlledTab ?? uncontrolledTab;
  const handleTabChange = (value: string) => {
    if (!isSettingsTab(value)) return;
    writeCachedSettingsTab(value);
    if (onTabChange) onTabChange(value);
    else setUncontrolledTab(value);
  };

  const hubResource = useAsyncResource<HubSettings>(() => api.settings.get());
  const proxyStatusResource = useAsyncResource<ProxyHealthSnapshot | null>(() =>
    api.network.getProxyStatus().catch(() => null),
  );
  const chatResource = useAsyncResource<GatewaySettings>(async () => {
    const res = await api.chat.getSettings();
    return res.settings;
  });

  useEffect(() => {
    if (hubResource.error) {
      toast.notify({
        tone: 'error',
        title: t('hub.settings.loadFailed', { message: hubResource.error }),
      });
    }
  }, [hubResource.error, t, toast]);

  useServerEvent('proxy.status', (event) => {
    proxyStatusResource.setData(event.snapshot);
  });

  const settings = hubResource.data ?? null;
  const activeProxyUrl = settings?.defaultProxyUrl ?? null;
  const activeProxyEntry = activeProxyUrl
    ? proxyStatusResource.data?.entries.find((entry) => entry.proxyUrl === activeProxyUrl)
    : undefined;

  const retentionForm = useFormSubmission<
    [Pick<Parameters<typeof api.settings.update>[0], 'messageRetentionDays'>],
    void
  >({
    allowCleanSubmit: true,
    onSubmit: async (update) => {
      if (!settings || update.messageRetentionDays === settings.messageRetentionDays) return;
      const response = await api.settings.update(update);
      hubResource.setData(response);
      toast.notify({ tone: 'success', title: t('hub.settings.retentionSaved') });
    },
    onError: (err) => {
      toast.notify({ tone: 'error', title: errorMessage(err) });
      return null;
    },
  });
  const retentionSaving = retentionForm.submitting;
  const changeRetention = retentionForm.submit;

  if (hubResource.loading) {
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
        value={activeTab}
        onValueChange={handleTabChange}
        items={[
          {
            value: 'privacy',
            label: t('hub.settings.tab.privacy'),
            content: (
              <div className="flex flex-col gap-4">
                <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="size-4 text-fg-muted" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-fg">
                      {t('hub.settings.retentionTitle')}
                    </h2>
                  </div>
                  <RadioGroup
                    value={String(settings?.messageRetentionDays ?? DEFAULT_MESSAGE_RETENTION_DAYS)}
                    options={MESSAGE_RETENTION_OPTIONS.map((days) => ({
                      value: String(days),
                      label: t('hub.settings.retentionDays', { days }),
                    }))}
                    onValueChange={(value) => {
                      void changeRetention({ messageRetentionDays: Number(value) });
                    }}
                    aria-label={t('hub.settings.retentionTitle')}
                    className={retentionSaving ? 'pointer-events-none opacity-60' : undefined}
                  />
                  <p className="text-xs text-fg-muted">{t('hub.settings.retentionDesc')}</p>
                </section>

                <MailDedupSettings />
              </div>
            ),
          },
          {
            value: 'redaction',
            label: t('hub.settings.tab.redaction'),
            content: <RedactionPage embedded />,
          },
          {
            value: 'network',
            label: t('hub.settings.tab.network'),
            content: (
              <div className="flex flex-col gap-4">
                <NetworkSettings />
                <GlobalProxySection
                  settings={settings}
                  proxyStatus={proxyStatusResource.data ?? null}
                  onSettingsChange={hubResource.setData}
                  onProxyStatusChange={proxyStatusResource.setData}
                />
                <GatewaySettingsSection
                  settings={chatResource.data ?? null}
                  initialError={chatResource.error}
                  onSettingsChange={chatResource.setData}
                />
              </div>
            ),
          },
          {
            value: 'account',
            label: t('hub.settings.tab.account'),
            content: (
              <div className="flex flex-col gap-4">
                <PasswordSection />
                <TwoFactorSection onSignedOutAll={onSignedOutAll} />
              </div>
            ),
          },
          {
            value: 'backup',
            label: t('hub.settings.tab.backup'),
            content: (
              <BackupSettings
                currentGlobalProxyUrl={activeProxyUrl}
                currentGlobalProxyUnhealthy={activeProxyEntry?.state === 'unhealthy'}
              />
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
