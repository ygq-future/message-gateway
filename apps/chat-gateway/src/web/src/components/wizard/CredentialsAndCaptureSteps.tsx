import type { PushProviderType } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  CodeBlock,
  FormField,
  Input,
  SecretInput,
  Select,
  RadioGroup,
  Switch,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { CheckCircle2, Radio, ShieldCheck } from 'lucide-react';
import type {
  BindingSession,
  ProviderAccount,
  ProviderProxyMode,
  ProviderTargetType,
  VerifyCredentialsResponse,
} from '../../api';
import { redactProxyUrlCredentials } from '../../proxy';
import { DiagnosticBanner } from '../DiagnosticBanner';

export interface Step1CredentialsProps {
  accounts: ProviderAccount[];
  accountMode: 'existing' | 'create';
  selectedAccountId: string;
  draftType: PushProviderType;
  draftName: string;
  draftAppId: string;
  draftAppSecret: string;
  draftSandbox: boolean;
  draftBotToken: string;
  draftProxyMode: ProviderProxyMode;
  draftProxyUrl: string;
  globalProxyUrl: string | null;
  verifying: boolean;
  verifyResp: VerifyCredentialsResponse | null;
  error: string | null;
  onAccountModeChange: (mode: 'existing' | 'create') => void;
  onSelectAccount: (accountId: string) => void;
  onDraftTypeChange: (type: PushProviderType) => void;
  onDraftNameChange: (v: string) => void;
  onDraftAppIdChange: (v: string) => void;
  onDraftAppSecretChange: (v: string) => void;
  onDraftSandboxChange: (v: boolean) => void;
  onDraftBotTokenChange: (v: string) => void;
  onDraftProxyModeChange: (v: ProviderProxyMode) => void;
  onDraftProxyUrlChange: (v: string) => void;
  onVerify: () => void;
}

export function Step1CredentialsPanel(props: Step1CredentialsProps) {
  const { t } = useI18n();
  const accountOptions: SelectOption[] = props.accounts.map((acc) => ({
    value: acc.id,
    label: `${acc.name} (${acc.providerType === 'qq_official' ? 'QQ' : 'Telegram'})`,
  }));

  return (
    <div className="flex flex-col gap-4">
      <RadioGroup<'existing' | 'create'>
        aria-label={t('gateway.wizard.step1.title')}
        value={props.accountMode}
        onValueChange={props.onAccountModeChange}
        options={[
          {
            value: 'existing',
            label: t('gateway.wizard.accountMode.existing'),
            disabled: props.accounts.length === 0,
          },
          { value: 'create', label: t('gateway.wizard.accountMode.create') },
        ]}
      />
      {props.accountMode === 'existing' ? (
        <FormField label={t('gateway.wizard.selectAccount')} required>
          {({ id, describedBy, invalid }) => (
            <Select
              id={id}
              aria-describedby={describedBy}
              invalid={invalid}
              value={props.selectedAccountId}
              onValueChange={props.onSelectAccount}
              options={accountOptions}
            />
          )}
        </FormField>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <FormField label={t('gateway.providers.field.type')} required>
            {({ id }) => (
              <Select<PushProviderType>
                id={id}
                value={props.draftType}
                onValueChange={props.onDraftTypeChange}
                options={[
                  { value: 'qq_official', label: t('gateway.providers.type.qq_official') },
                  { value: 'telegram', label: t('gateway.providers.type.telegram') },
                ]}
              />
            )}
          </FormField>

          <FormField label={t('gateway.providers.field.name')} required>
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                invalid={invalid}
                value={props.draftName}
                onChange={(e) => props.onDraftNameChange(e.target.value)}
                placeholder={t('gateway.providers.field.namePlaceholder')}
              />
            )}
          </FormField>

          {props.draftType === 'qq_official' ? (
            <>
              <FormField label={t('gateway.providers.field.appId')} required>
                {({ id }) => (
                  <Input
                    id={id}
                    mono
                    value={props.draftAppId}
                    onChange={(e) => props.onDraftAppIdChange(e.target.value)}
                    placeholder={t('gateway.providers.field.appIdPlaceholder')}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                )}
              </FormField>
              <FormField label={t('gateway.providers.field.appSecret')} required>
                {({ id }) => (
                  <SecretInput
                    id={id}
                    value={props.draftAppSecret}
                    onChange={(e) => props.onDraftAppSecretChange(e.target.value)}
                    placeholder={t('gateway.providers.field.appSecretPlaceholder')}
                  />
                )}
              </FormField>
              <div className="md:col-span-2">
                <Switch
                  checked={props.draftSandbox}
                  onCheckedChange={props.onDraftSandboxChange}
                  label={t('gateway.providers.field.sandbox')}
                />
              </div>
            </>
          ) : (
            <FormField
              label={t('gateway.providers.field.botToken')}
              required
              className="md:col-span-2"
            >
              {({ id }) => (
                <SecretInput
                  id={id}
                  value={props.draftBotToken}
                  onChange={(e) => props.onDraftBotTokenChange(e.target.value)}
                  placeholder={t('gateway.providers.field.botTokenPlaceholder')}
                />
              )}
            </FormField>
          )}

          <div className="flex flex-col gap-2 md:col-span-2">
            <span className="text-xs font-medium text-fg">
              {t('gateway.providers.field.proxyMode')}
            </span>
            <RadioGroup<ProviderProxyMode>
              value={props.draftProxyMode}
              aria-label={t('gateway.providers.field.proxyMode')}
              options={[
                {
                  value: 'inherit',
                  label: t('gateway.providers.proxyInherit'),
                  description: t('gateway.providers.proxyInheritHint', {
                    proxy: props.globalProxyUrl
                      ? redactProxyUrlCredentials(props.globalProxyUrl)
                      : t('gateway.providers.proxyNone'),
                  }),
                },
                {
                  value: 'direct',
                  label: t('gateway.providers.proxyDirect'),
                  description: t('gateway.providers.proxyDirectHint'),
                },
                {
                  value: 'custom',
                  label: t('gateway.providers.proxyCustom'),
                  description: t('gateway.providers.proxyCustomHint'),
                },
              ]}
              onValueChange={props.onDraftProxyModeChange}
            />
            {props.draftProxyMode === 'custom' ? (
              <FormField label={t('gateway.providers.field.proxyUrl')} required>
                {({ id }) => (
                  <Input
                    id={id}
                    type="url"
                    mono
                    required
                    value={props.draftProxyUrl}
                    onChange={(e) => props.onDraftProxyUrlChange(e.target.value)}
                    placeholder={t('gateway.providers.field.proxyUrlPlaceholder')}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                )}
              </FormField>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          loading={props.verifying}
          leadingIcon={<ShieldCheck className="size-3.5" />}
          onClick={props.onVerify}
        >
          {props.accountMode === 'create'
            ? t('gateway.wizard.saveAndVerify')
            : t('gateway.wizard.verifyNow')}
        </Button>

        {props.verifyResp?.ok && props.verifyResp.result ? (
          <Badge tone="success" dot mono>
            {t('gateway.wizard.verifiedTag', { latencyMs: props.verifyResp.result.latencyMs })}
          </Badge>
        ) : null}
      </div>

      {props.error ? (
        <p role="alert" className="text-xs text-danger">
          {props.error}
        </p>
      ) : null}

      {props.verifyResp?.ok && props.verifyResp.result ? (
        <div className="flex items-center gap-2 rounded-md border border-success/30 bg-success-soft px-3 py-2 text-xs text-success">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          <span className="font-mono">
            {props.verifyResp.result.providerType === 'qq_official'
              ? t('gateway.providers.verifyIdentityQq', {
                  id: props.verifyResp.result.identity.id ?? '—',
                  ttl: props.verifyResp.result.identity.tokenExpiresInSec ?? 0,
                })
              : t('gateway.providers.verifyIdentityTg', {
                  name: props.verifyResp.result.identity.name ?? 'Bot',
                  username: props.verifyResp.result.identity.username ?? 'unknown',
                })}
          </span>
        </div>
      ) : null}

      {props.verifyResp && !props.verifyResp.ok && props.verifyResp.diagnostic ? (
        <DiagnosticBanner diagnostic={props.verifyResp.diagnostic} />
      ) : null}
    </div>
  );
}

export interface Step2CaptureProps {
  providerType: PushProviderType;
  hasAccount: boolean;
  captureMode: 'auto' | 'manual';
  session: BindingSession | null;
  startingSession: boolean;
  countdownSec: number;
  targetType: ProviderTargetType;
  targetId: string;
  targetLabel: string;
  onCaptureModeChange: (mode: 'auto' | 'manual') => void;
  onStartListener: () => void;
  onCancelListener: () => void;
  onTargetTypeChange: (type: ProviderTargetType) => void;
  onTargetIdChange: (v: string) => void;
  onTargetLabelChange: (v: string) => void;
}

export function Step2CapturePanel(props: Step2CaptureProps) {
  const { t } = useI18n();
  const isSessionActive =
    props.session?.status === 'starting' || props.session?.status === 'listening';
  const sessionRatio =
    props.session && props.session.ttlSeconds > 0
      ? Math.max(0, Math.min(100, (props.countdownSec / props.session.ttlSeconds) * 100))
      : 0;

  const targetTypeOptions: SelectOption<ProviderTargetType>[] =
    props.providerType === 'telegram'
      ? [{ value: 'chat', label: t('gateway.wizard.targetType.chat') }]
      : [
          { value: 'c2c', label: t('gateway.wizard.targetType.c2c') },
          { value: 'group', label: t('gateway.wizard.targetType.group') },
        ];

  return (
    <div className="flex flex-col gap-4">
      <RadioGroup<'auto' | 'manual'>
        aria-label={t('gateway.wizard.step2.title')}
        value={props.captureMode}
        onValueChange={props.onCaptureModeChange}
        options={[
          { value: 'auto', label: t('gateway.wizard.captureMode.auto') },
          { value: 'manual', label: t('gateway.wizard.captureMode.manual') },
        ]}
      />
      {props.captureMode === 'auto' ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-fg-muted">
            {props.providerType === 'qq_official'
              ? t('gateway.wizard.instructionQq')
              : t('gateway.wizard.instructionTg')}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              loading={props.startingSession}
              disabled={!props.hasAccount}
              leadingIcon={<Radio className="size-3.5" />}
              onClick={props.onStartListener}
            >
              {props.session
                ? t('gateway.wizard.restartListener')
                : t('gateway.wizard.startListener')}
            </Button>
            {isSessionActive ? (
              <Button variant="outline" onClick={props.onCancelListener}>
                {t('gateway.wizard.cancelListener')}
              </Button>
            ) : null}
          </div>

          {props.session ? (
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-canvas/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge
                  tone={
                    props.session.status === 'matched'
                      ? 'success'
                      : props.session.status === 'failed'
                        ? 'danger'
                        : props.session.status === 'expired' || props.session.status === 'cancelled'
                          ? 'warning'
                          : 'accent'
                  }
                  dot
                >
                  {t(`gateway.wizard.session.${props.session.status}`)}
                </Badge>
                {isSessionActive ? (
                  <span className="font-mono text-xs font-medium text-fg tabular-nums">
                    {t('gateway.wizard.countdown', { seconds: props.countdownSec })}
                  </span>
                ) : null}
              </div>

              {isSessionActive ? (
                <div
                  role="progressbar"
                  aria-label={t('gateway.wizard.countdown', { seconds: props.countdownSec })}
                  aria-valuemin={0}
                  aria-valuemax={props.session.ttlSeconds}
                  aria-valuenow={props.countdownSec}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-subtle"
                >
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{ width: `${sessionRatio}%` }}
                  />
                </div>
              ) : null}

              <CodeBlock
                label={t('gateway.wizard.commandLabel')}
                code={props.session.commandText}
                copyable
              />

              {props.session.status === 'matched' && props.session.matchedTarget ? (
                <div className="flex flex-col gap-1 rounded-md border border-success/30 bg-success-soft p-3 text-xs text-success">
                  <div className="flex items-center gap-2 font-medium">
                    <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                    <span>{t('gateway.wizard.capturedSuccess')}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-fg">
                    <Badge tone="neutral" mono>
                      {props.session.matchedTarget.targetType}
                    </Badge>
                    <span className="break-all">{props.session.matchedTarget.targetId}</span>
                  </div>
                  {props.session.matchedTarget.senderName ? (
                    <span className="text-fg-muted">
                      {t('gateway.wizard.capturedSender', {
                        sender: props.session.matchedTarget.senderName,
                      })}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {props.session.status === 'failed' && props.session.diagnostic ? (
                <DiagnosticBanner diagnostic={props.session.diagnostic} />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <FormField label={t('gateway.wizard.manualTargetType')} required>
            {({ id }) => (
              <Select<ProviderTargetType>
                id={id}
                value={props.targetType}
                onValueChange={props.onTargetTypeChange}
                options={targetTypeOptions}
              />
            )}
          </FormField>
          <FormField label={t('gateway.wizard.manualTargetId')} required>
            {({ id }) => (
              <Input
                id={id}
                mono
                value={props.targetId}
                onChange={(e) => props.onTargetIdChange(e.target.value)}
                placeholder={
                  props.providerType === 'qq_official'
                    ? t('gateway.wizard.manualTargetIdPlaceholderQq')
                    : t('gateway.wizard.manualTargetIdPlaceholderTg')
                }
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            )}
          </FormField>
        </div>
      )}

      {props.targetId.trim().length > 0 ? (
        <FormField label={t('gateway.wizard.targetLabel')}>
          {({ id }) => (
            <Input
              id={id}
              value={props.targetLabel}
              onChange={(e) => props.onTargetLabelChange(e.target.value)}
              placeholder={t('gateway.wizard.targetLabelPlaceholder')}
            />
          )}
        </FormField>
      ) : null}
    </div>
  );
}
