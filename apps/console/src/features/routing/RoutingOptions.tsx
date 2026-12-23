import type {
  AiFailureFallback,
  RoutingContentPreset,
  RoutingRulePushLocale,
} from '@mg/shared/contracts';
import { useState } from 'react';
import {
  Badge,
  Button,
  FormField,
  Input,
  RadioGroup,
  Select,
  Switch,
  Textarea,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { ChevronDown, Sparkles } from 'lucide-react';
import {
  ROUTING_CONTENT_PRESETS,
  ROUTING_PRESET_HINT_KEYS,
  ROUTING_PRESET_KEYS,
  suppressionLabel,
  summarizeAdvancedSettings,
} from './model';
import type { RoutingRuleFormProps } from './RoutingRuleForm';
export function RoutingOptions({
  draft,
  patch,
  aiReady,
  autoName,
  previewOptions,
  previewAuditsLoading,
  previewAuditsError,
  previewAuditId,
  onPreviewAuditChange,
  onRunPreview,
  previewing,
  preview,
}: Pick<
  RoutingRuleFormProps,
  | 'draft'
  | 'patch'
  | 'previewOptions'
  | 'previewAuditsLoading'
  | 'previewAuditsError'
  | 'previewAuditId'
  | 'onPreviewAuditChange'
  | 'onRunPreview'
  | 'previewing'
  | 'preview'
> & { aiReady: boolean; autoName: string }) {
  const { t } = useI18n();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedSummary = summarizeAdvancedSettings(draft, t);
  const presetItems: Array<{ value: RoutingContentPreset; disabled?: boolean }> =
    ROUTING_CONTENT_PRESETS.map((preset) => ({
      value: preset,
      disabled: !aiReady && (preset === 'smart' || preset === 'summary_original'),
    }));
  return (
    <>
      {' '}
      <details
        className="group rounded-md border border-border bg-canvas/50"
        open={advancedOpen}
        onToggle={(event) => setAdvancedOpen((event.target as HTMLDetailsElement).open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span>{t('hub.routing.advancedToggle')}</span>
            {!advancedOpen && advancedSummary ? (
              <Badge tone="neutral">
                {t('hub.routing.advancedActiveSummary', { summary: advancedSummary })}
              </Badge>
            ) : null}
          </div>
          <ChevronDown
            className="size-3.5 shrink-0 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="flex flex-col gap-3 border-t border-border p-3">
          <FormField
            label={t('hub.routing.field.name')}
            htmlFor="routing-name"
            hint={t('hub.routing.nameAutoHint')}
          >
            {({ id }) => (
              <Input
                id={id}
                value={draft.name}
                onChange={(event) => patch({ name: event.target.value })}
                placeholder={t('hub.routing.name.auto', { name: autoName })}
              />
            )}
          </FormField>

          <FormField
            label={t('hub.routing.section.format')}
            asGroup
            hint={t(ROUTING_PRESET_HINT_KEYS[draft.contentPreset])}
          >
            {() => (
              <RadioGroup
                value={draft.contentPreset}
                options={presetItems.map((item) => ({
                  value: item.value,
                  label: t(ROUTING_PRESET_KEYS[item.value]),
                  disabled: item.disabled,
                }))}
                onValueChange={(value) => patch({ contentPreset: value })}
                aria-label={t('hub.routing.section.format')}
              />
            )}
          </FormField>

          {draft.contentPreset === 'custom' ? (
            <FormField
              label={t('hub.routing.field.template')}
              htmlFor="routing-template"
              hint={t('hub.routing.field.templateHint')}
              required
            >
              {({ id }) => (
                <Textarea
                  id={id}
                  rows={4}
                  value={draft.template}
                  onChange={(event) => patch({ template: event.target.value })}
                  className="font-mono text-xs"
                />
              )}
            </FormField>
          ) : null}

          <FormField
            label={t('hub.routing.pushLocale.label')}
            htmlFor="routing-push-locale"
            hint={t('hub.routing.pushLocale.overrideHint')}
          >
            {({ id }) => (
              <Select
                id={id}
                value={draft.pushLocale}
                options={
                  [
                    { value: 'inherit', label: t('hub.routing.pushLocale.inherit') },
                    { value: 'zh-CN', label: '简体中文' },
                    { value: 'en-US', label: 'English' },
                  ] satisfies SelectOption<RoutingRulePushLocale>[]
                }
                onValueChange={(value) => patch({ pushLocale: value })}
              />
            )}
          </FormField>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.routing.field.priority')} htmlFor="routing-priority">
              {({ id }) => (
                <Input
                  id={id}
                  inputMode="numeric"
                  value={draft.priority}
                  onChange={(event) => patch({ priority: event.target.value })}
                />
              )}
            </FormField>
            <FormField label={t('hub.routing.field.fallback')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={draft.fallback}
                  disabled={!aiReady}
                  options={
                    [
                      { value: 'pause', label: t('hub.routing.fallback.pause') },
                      {
                        value: 'forward_original',
                        label: t('hub.routing.fallback.forward_original'),
                      },
                      { value: 'drop', label: t('hub.routing.fallback.drop') },
                    ] satisfies SelectOption<AiFailureFallback>[]
                  }
                  onValueChange={(value) => patch({ fallback: value })}
                />
              )}
            </FormField>
          </div>

          <div className="flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-fg">
                {t('hub.routing.field.stopOnMatch')}
              </span>
              <p className="text-[11px] text-fg-muted">{t('hub.routing.advanced.hint')}</p>
            </div>
            <Switch
              checked={draft.stopOnMatch}
              onCheckedChange={(checked) => patch({ stopOnMatch: checked })}
              aria-label={t('hub.routing.field.stopOnMatch')}
            />
          </div>
        </div>
      </details>
      {/* Collapsible Preview */}
      <details className="group rounded-md border border-border bg-canvas/50">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span>{t('hub.routing.preview.title')}</span>
            {preview ? (
              <Badge tone={preview.wouldDispatch ? 'success' : 'warning'} dot>
                {preview.wouldDispatch
                  ? t('hub.audits.routeStatus.dispatched')
                  : t('hub.routing.preview.notDispatched')}
              </Badge>
            ) : null}
          </span>
          <ChevronDown
            className="size-3.5 shrink-0 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="flex flex-col gap-2.5 border-t border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-fg">
                {draft.mode !== 'direct'
                  ? t('hub.routing.preview.liveTitle')
                  : t('hub.routing.preview.localTitle')}
              </h3>
              <p className="mt-0.5 text-[11px] text-fg-muted">
                {draft.mode !== 'direct'
                  ? t('hub.routing.preview.liveHint')
                  : t('hub.routing.preview.localHint')}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<Sparkles className="size-3.5" />}
              disabled={!previewAuditId}
              loading={previewing}
              onClick={onRunPreview}
            >
              {draft.mode !== 'direct' && aiReady
                ? t('hub.routing.preview.runLive')
                : t('hub.routing.preview.runLocal')}
            </Button>
          </div>

          <Select
            value={previewAuditId || null}
            options={previewOptions}
            loading={previewAuditsLoading}
            loadError={previewAuditsError}
            emptyText={t('hub.routing.preview.empty')}
            placeholder={t('hub.routing.preview.eventPlaceholder')}
            onValueChange={onPreviewAuditChange}
            aria-label={t('hub.routing.preview.title')}
          />

          {preview ? (
            <div className="flex flex-col gap-1.5 rounded border border-border bg-surface p-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={preview.wouldDispatch ? 'success' : 'warning'} dot>
                  {preview.wouldDispatch
                    ? t('hub.audits.routeStatus.dispatched')
                    : t('hub.routing.preview.notDispatched')}
                </Badge>
                {preview.fallbackApplied ? (
                  <Badge tone="warning">{t('hub.routing.preview.fallback')}</Badge>
                ) : null}
                {preview.reason ? (
                  <span className="text-[11px] text-warning">
                    {suppressionLabel(preview.reason, t)}
                  </span>
                ) : null}
              </div>
              {preview.content ? (
                <pre className="font-mono text-[11px] wrap-anywhere whitespace-pre-wrap text-fg">
                  {preview.content}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
    </>
  );
}
