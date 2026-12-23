import type { ProviderAccount, ProxyMode } from '@mg/shared/contracts';
import {
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  RadioGroup,
  SecretInput,
  Select,
  Switch,
  useI18n,
} from '@mg/ui';
import { ProxyFields } from '../../shared/ProxyFields';
import type { WizardPlatform } from './destination-model';

export interface DestinationCredentialSectionProps {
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

export function DestinationCredentialSection({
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
