import type { ProxyMode } from '@mg/shared';
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  Input,
  RadioGroup,
  SecretInput,
  Select,
  Switch,
  useI18n,
} from '@mg/ui';
import type { BindingSessionSnapshot, GatewayProviderAccount, PushProviderType } from '../../api';
import { ProxyFields } from '../ProxyFields';
import type { WizardPlatform, WizardTargetDraft } from './destination-model';

export interface DestinationCredentialSectionProps {
  platform: WizardPlatform;
  matchingProviders: GatewayProviderAccount[];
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
              options={matchingProviders.map((p) => ({ value: p.id, label: p.name }))}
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

export interface DestinationTargetSectionProps {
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

export function DestinationTargetSection({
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
              {session.command || session.commandText || '—'}
            </code>
            <Badge tone="accent" mono>
              {t('hub.dest.wizard.bindCountdown', { seconds: countdownSeconds })}
            </Badge>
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
