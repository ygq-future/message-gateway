import type { PushFormat } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  FormField,
  Input,
  Select,
  Textarea,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { CheckCircle2, KeyRound, Send } from 'lucide-react';
import type { ChannelAlias, ProviderTargetType, TestPushResponse } from '../../api';
import { DiagnosticBanner } from '../DiagnosticBanner';

export interface Step3BindAliasProps {
  accountName: string;
  targetType: ProviderTargetType;
  targetId: string;
  targetLabel: string;
  channels: ChannelAlias[];
  aliasMode: 'existing' | 'create';
  selectedAliasId: string;
  newAliasSlug: string;
  newAliasDisplayName: string;
  newAliasDesc: string;
  saving: boolean;
  notice: string | null;
  error: string | null;
  onAliasModeChange: (mode: 'existing' | 'create') => void;
  onSelectAlias: (id: string) => void;
  onNewAliasSlugChange: (v: string) => void;
  onNewAliasDisplayNameChange: (v: string) => void;
  onNewAliasDescChange: (v: string) => void;
  onTargetLabelChange: (v: string) => void;
  onSaveBinding: () => void;
}

export function Step3BindAliasPanel(props: Step3BindAliasProps) {
  const { t } = useI18n();
  const aliasOptions: SelectOption[] = props.channels.map((ch) => ({
    value: ch.id,
    label: `${ch.displayName} (${ch.alias})`,
  }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-canvas/60 px-3 py-2 text-xs">
        <Badge tone="accent">{props.accountName || '—'}</Badge>
        <Badge tone="neutral" mono>
          {props.targetType}
        </Badge>
        <span className="font-mono break-all text-fg">{props.targetId}</span>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={props.aliasMode === 'existing' ? 'primary' : 'outline'}
          disabled={props.channels.length === 0}
          onClick={() => props.onAliasModeChange('existing')}
        >
          {t('gateway.wizard.aliasMode.existing')}
        </Button>
        <Button
          size="sm"
          variant={props.aliasMode === 'create' ? 'primary' : 'outline'}
          onClick={() => props.onAliasModeChange('create')}
        >
          {t('gateway.wizard.aliasMode.create')}
        </Button>
      </div>

      {props.aliasMode === 'existing' ? (
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3.5 md:grid-cols-2">
          <FormField label={t('gateway.wizard.selectAlias')} required>
            {({ id }) => (
              <Select
                id={id}
                value={props.selectedAliasId}
                onValueChange={props.onSelectAlias}
                options={aliasOptions}
              />
            )}
          </FormField>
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
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3.5 md:grid-cols-2">
          <FormField
            label={t('gateway.channels.field.alias')}
            hint={t('gateway.channels.field.aliasHint')}
            required
          >
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                mono
                value={props.newAliasSlug}
                onChange={(e) => props.onNewAliasSlugChange(e.target.value)}
                placeholder={t('gateway.channels.field.aliasPlaceholder')}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            )}
          </FormField>
          <FormField label={t('gateway.channels.field.displayName')} required>
            {({ id }) => (
              <Input
                id={id}
                value={props.newAliasDisplayName}
                onChange={(e) => props.onNewAliasDisplayNameChange(e.target.value)}
                placeholder={t('gateway.channels.field.displayNamePlaceholder')}
              />
            )}
          </FormField>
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
          <FormField label={t('gateway.channels.field.description')}>
            {({ id }) => (
              <Input
                id={id}
                value={props.newAliasDesc}
                onChange={(e) => props.onNewAliasDescChange(e.target.value)}
                placeholder={t('gateway.channels.field.descriptionPlaceholder')}
              />
            )}
          </FormField>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          loading={props.saving}
          leadingIcon={<KeyRound className="size-3.5" />}
          onClick={props.onSaveBinding}
        >
          {t('gateway.wizard.saveBinding')}
        </Button>
        {props.notice ? (
          <Badge tone="success" dot>
            {props.notice}
          </Badge>
        ) : null}
      </div>

      {props.error ? (
        <p role="alert" className="text-xs text-danger">
          {props.error}
        </p>
      ) : null}
    </div>
  );
}

export interface Step4TestPushProps {
  title: string;
  content: string;
  format: PushFormat;
  sending: boolean;
  result: TestPushResponse | null;
  onTitleChange: (v: string) => void;
  onContentChange: (v: string) => void;
  onFormatChange: (v: PushFormat) => void;
  onSend: () => void;
}

export function Step4TestPushPanel(props: Step4TestPushProps) {
  const { t } = useI18n();
  const formatOptions: SelectOption<PushFormat>[] = [
    { value: 'markdown', label: t('gateway.wizard.format.markdown') },
    { value: 'text', label: t('gateway.wizard.format.text') },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <FormField label={t('gateway.wizard.testTitle')}>
          {({ id }) => (
            <Input
              id={id}
              value={props.title}
              onChange={(e) => props.onTitleChange(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('gateway.wizard.testFormat')}>
          {({ id }) => (
            <Select<PushFormat>
              id={id}
              value={props.format}
              onValueChange={props.onFormatChange}
              options={formatOptions}
            />
          )}
        </FormField>
      </div>

      <FormField label={t('gateway.wizard.testContent')} required>
        {({ id }) => (
          <Textarea
            id={id}
            rows={3}
            value={props.content}
            onChange={(e) => props.onContentChange(e.target.value)}
          />
        )}
      </FormField>

      <div>
        <Button
          variant="primary"
          loading={props.sending}
          leadingIcon={<Send className="size-3.5" />}
          onClick={props.onSend}
        >
          {t('gateway.wizard.sendTestPush')}
        </Button>
      </div>

      {props.result?.ok && props.result.result ? (
        <div className="flex flex-col gap-2 rounded-lg border border-success/30 bg-success-soft p-3.5 text-xs">
          <div className="flex items-center gap-2 font-semibold text-success">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {t('gateway.wizard.testPushSuccess', { latencyMs: props.result.latencyMs })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-fg">
            <Badge tone="neutral" mono>
              {t('gateway.wizard.testPushChunks', { count: props.result.result.chunkCount })}
            </Badge>
            {props.result.result.providerMessageId ? (
              <Badge tone="neutral" mono>
                {t('gateway.wizard.testPushMessageId', {
                  id: props.result.result.providerMessageId,
                })}
              </Badge>
            ) : null}
            {props.result.result.usedFallbackFormat ? (
              <Badge tone="warning">{t('gateway.wizard.testPushFallback')}</Badge>
            ) : null}
            {props.result.result.quota ? (
              <Badge tone={props.result.result.quota.warningTriggered ? 'warning' : 'info'} mono>
                {t('gateway.wizard.testPushQuota', {
                  used: props.result.result.quota.sentCount,
                  limit: props.result.result.quota.dailyLimit,
                })}
              </Badge>
            ) : null}
          </div>
        </div>
      ) : null}

      {props.result && !props.result.ok && props.result.diagnostic ? (
        <DiagnosticBanner diagnostic={props.result.diagnostic} />
      ) : null}
    </div>
  );
}
