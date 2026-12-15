import type { RefObject, SubmitEvent } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  Input,
  RadioGroup,
  Select,
  StickyFormActions,
  Switch,
  Textarea,
  openModule,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { ChevronDown, Sparkles, X } from 'lucide-react';
import { AI_CATEGORIES, knownAiCategory } from '../../../ai-policy';
import { FILTER_URGENCIES } from '../../../defaults';
import type {
  AiFailureFallback,
  AiPipelinePolicy,
  AiUrgency,
  RoutingContentPreset,
  RoutingMode,
  SourceType,
  TextCondition,
} from '../api';
import {
  CATEGORY_KEYS,
  ROUTING_CONTENT_PRESETS,
  ROUTING_MODES,
  ROUTING_MODE_HINT_KEYS,
  ROUTING_MODE_KEYS,
  ROUTING_PRESET_HINT_KEYS,
  ROUTING_PRESET_KEYS,
  SOURCE_TYPE_KEYS,
  URGENCY_KEYS,
  addCategoryValue,
  describeChannelTarget,
  legacyCategoryValues,
  removeCategoryValue,
  syncAiPolicy,
  type RoutingDraft,
  type TextConditionDraft,
} from './routing/model';

export interface RoutingPreviewState {
  content?: string;
  wouldDispatch: boolean;
  fallbackApplied: boolean;
  reason?: string;
}

interface TextConditionEditorProps {
  label: string;
  draft: TextConditionDraft;
  patch: (next: Partial<TextConditionDraft>) => void;
  modeOptions: SelectOption<TextCondition['mode']>[];
}

function TextConditionEditor({ label, draft, patch, modeOptions }: TextConditionEditorProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border/80 bg-canvas/40 p-2.5">
      <Switch
        checked={draft.enabled}
        onCheckedChange={(checked) => patch({ enabled: checked })}
        label={label}
        description={t('hub.routing.conditions.textEnabled')}
      />
      {draft.enabled ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <FormField label={t('hub.routing.conditions.mode')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.mode}
                options={modeOptions}
                onValueChange={(value) => patch({ mode: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.routing.conditions.value')}>
            {({ id }) => (
              <Input
                id={id}
                value={draft.value}
                onChange={(event) => patch({ value: event.target.value })}
              />
            )}
          </FormField>
          <Checkbox
            checked={draft.caseSensitive}
            onCheckedChange={(checked) => patch({ caseSensitive: checked })}
            label={t('hub.routing.conditions.caseSensitive')}
          />
        </div>
      ) : null}
    </div>
  );
}

interface CategoryPickerProps {
  label: string;
  hint: string;
  values: readonly string[];
  onChange: (next: string[]) => void;
}

/**
 * Multi-select over the fixed AI taxonomy. Values saved before the taxonomy was normalized (for
 * example `otp` or `promo`) stay visible as removable chips, so an old rule can be edited without
 * silently losing what it matched.
 */
function CategoryPicker({ label, hint, values, onChange }: CategoryPickerProps) {
  const { t } = useI18n();
  const legacy = legacyCategoryValues(values);
  return (
    <div className="flex flex-col gap-1.5" role="group" aria-label={label}>
      <span className="text-xs font-medium text-fg">{label}</span>
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
        {AI_CATEGORIES.map((category) => (
          <Checkbox
            key={category}
            checked={values.some((entry) => knownAiCategory(entry) === category)}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? addCategoryValue(values, category)
                  : removeCategoryValue(values, category),
              )
            }
            label={t(CATEGORY_KEYS[category])}
          />
        ))}
      </div>
      {legacy.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-fg-muted">
            {t('hub.routing.conditions.legacyCategories')}
          </span>
          {legacy.map((entry) => (
            <button
              key={entry}
              type="button"
              className="inline-flex items-center gap-1 rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-fg-muted transition-colors hover:text-fg"
              onClick={() => onChange(values.filter((value) => value !== entry))}
            >
              {entry}
              <X className="size-3" aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}
      <p className="text-[11px] leading-snug text-fg-muted">{hint}</p>
    </div>
  );
}

function SectionHeading({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {hint ? <p className="text-[11px] leading-snug text-fg-muted">{hint}</p> : null}
    </div>
  );
}

export interface RoutingRuleFormProps {
  draft: RoutingDraft;
  patch: (next: Partial<RoutingDraft>) => void;
  channels: ReadonlyArray<ChannelAliasSummary>;
  mailboxes?: ReadonlyArray<{ id: string; name: string; emailAddress: string }>;
  gatewayPaired?: boolean;
  filtersOpen: boolean;
  onFiltersOpenChange: (open: boolean) => void;
  previewOptions: ReadonlyArray<SelectOption>;
  previewAuditsLoading?: boolean;
  previewAuditsError?: string | null;
  previewAuditId: string;
  onPreviewAuditChange: (id: string) => void;
  onRunPreview: () => void;
  previewing: boolean;
  preview: RoutingPreviewState | null;
  saving: boolean;
  error: string | null;
  formRef?: RefObject<HTMLFormElement | null>;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
  onClose: () => void;
}

/** The routing rule form: four user-facing sections plus collapsed advanced controls. */
export function RoutingRuleForm({
  draft,
  patch,
  channels,
  mailboxes = [],
  gatewayPaired = false,
  filtersOpen,
  onFiltersOpenChange,
  previewOptions,
  previewAuditsLoading = false,
  previewAuditsError = null,
  previewAuditId,
  onPreviewAuditChange,
  onRunPreview,
  previewing,
  preview,
  saving,
  error,
  formRef,
  onSubmit,
  onClose,
}: RoutingRuleFormProps) {
  const { t } = useI18n();

  const modeOptions: SelectOption<TextCondition['mode']>[] = [
    { value: 'contains', label: t('hub.routing.mode.contains') },
    { value: 'equals', label: t('hub.routing.mode.equals') },
    { value: 'regex', label: t('hub.routing.mode.regex') },
  ];
  const channelOptions: SelectOption[] = channels.map((channel) => ({
    value: channel.alias,
    label: `${channel.displayName} (${channel.alias})`,
    description: (channel.targets ?? [])
      .map((target) => describeChannelTarget(target, t))
      .join(t('hub.routing.summary.separator')),
  }));
  const selectedChannel = channels.find((channel) => channel.alias === draft.channel.trim());
  const selectedTargets = (selectedChannel?.targets ?? []).map((target) =>
    describeChannelTarget(target, t),
  );
  const channelUnavailable = draft.channel.trim().length > 0 && !selectedChannel;
  const sourceTypeOptions = (['email', 'sms', 'webhook', 'custom'] as const).map((type) => ({
    value: type satisfies SourceType,
    label: t(SOURCE_TYPE_KEYS[type]),
  }));
  const urgencyOptions = (['low', 'normal', 'high', 'critical'] as const).map((urgency) => ({
    value: urgency satisfies AiUrgency,
    label: t(URGENCY_KEYS[urgency]),
  }));
  const mailboxOptions = mailboxes.map((mailbox) => ({
    value: mailbox.id,
    label: `${mailbox.name} (${mailbox.emailAddress})`,
  }));
  for (const id of draft.mailboxIds) {
    if (!mailboxOptions.some((option) => option.value === id)) {
      mailboxOptions.push({
        value: id,
        label: t('hub.routing.conditions.unavailableMailbox', { id }),
      });
    }
  }
  const chips: ReadonlyArray<{ label: string; token: string }> = [
    { label: t('hub.routing.template.chip.eventTitle'), token: '{{event.title}}' },
    { label: t('hub.routing.template.chip.eventContent'), token: '{{event.content}}' },
    { label: t('hub.routing.template.chip.senderName'), token: '{{event.sender.name}}' },
    { label: t('hub.routing.template.chip.senderAddress'), token: '{{event.sender.address}}' },
    { label: t('hub.routing.template.chip.sourceType'), token: '{{event.sourceType}}' },
    { label: t('hub.routing.template.chip.occurredAt'), token: '{{event.occurredAt}}' },
    { label: t('hub.routing.template.chip.aiSummary'), token: '{{ai.summary}}' },
    { label: t('hub.routing.template.chip.aiUrgency'), token: '{{ai.urgency}}' },
  ];
  const modeRadioOptions = ROUTING_MODES.map((mode) => ({
    value: mode,
    label: t(ROUTING_MODE_KEYS[mode]),
    description: t(ROUTING_MODE_HINT_KEYS[mode]),
  }));
  const presetOptions: SelectOption<RoutingContentPreset>[] = ROUTING_CONTENT_PRESETS.map(
    (preset) => ({
      value: preset,
      label: t(ROUTING_PRESET_KEYS[preset]),
      description: t(ROUTING_PRESET_HINT_KEYS[preset]),
    }),
  );

  const levels: readonly AiUrgency[] =
    draft.aiUrgencies.length || draft.mode !== 'ai_filter' || draft.notify === 'no'
      ? draft.aiUrgencies
      : FILTER_URGENCIES;
  const minimum =
    levels.length === 0
      ? 'low'
      : urgencyOptions.find(
          (_, index) =>
            levels.length === urgencyOptions.length - index &&
            urgencyOptions.slice(index).every(({ value }) => levels.includes(value)),
        )?.value;
  const toggleUrgency = (value: AiUrgency, checked: boolean) =>
    patch({
      aiUrgencies: checked ? [...levels, value] : levels.filter((entry) => entry !== value),
    });
  const toggleSourceType = (value: SourceType, checked: boolean) =>
    patch({
      sourceTypes: checked
        ? [...draft.sourceTypes, value]
        : draft.sourceTypes.filter((entry) => entry !== value),
    });
  const toggleMailbox = (value: string, checked: boolean) =>
    patch({
      mailboxIds: checked
        ? [...draft.mailboxIds, value]
        : draft.mailboxIds.filter((entry) => entry !== value),
    });

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        onSubmit(event);
      }}
    >
      <section className="grid grid-cols-1 gap-3">
        <FormField label={t('hub.routing.field.name')} htmlFor="routing-name" required>
          {({ id }) => (
            <Input
              id={id}
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
            />
          )}
        </FormField>
        <Switch
          checked={draft.enabled}
          onCheckedChange={(checked) => patch({ enabled: checked })}
          label={t('hub.routing.field.enabled')}
        />
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
        <SectionHeading title={t('hub.routing.section.messages')} />
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-fg">
            {t('hub.routing.conditions.sourceTypes')}
          </span>
          <div className="flex flex-wrap gap-3">
            {sourceTypeOptions.map((option) => (
              <Checkbox
                key={option.value}
                checked={draft.sourceTypes.includes(option.value)}
                onCheckedChange={(checked) => toggleSourceType(option.value, checked)}
                label={option.label}
              />
            ))}
          </div>
        </div>
        {mailboxOptions.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-fg">
              {t('hub.routing.conditions.mailboxes')}
            </span>
            <p className="text-[11px] leading-snug text-fg-muted">
              {t('hub.routing.conditions.mailboxesHint')}
            </p>
            <div className="grid max-h-40 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
              {mailboxOptions.map((option) => (
                <Checkbox
                  key={option.value}
                  checked={draft.mailboxIds.includes(option.value)}
                  onCheckedChange={(checked) => toggleMailbox(option.value, checked)}
                  label={option.label}
                />
              ))}
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-fg-muted">{t('hub.routing.conditions.mailboxesEmpty')}</p>
        )}
        <details
          className="group rounded-md border border-border bg-subtle/40"
          open={filtersOpen}
          onToggle={(event) => onFiltersOpenChange(event.currentTarget.open)}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
            {t('hub.routing.conditions.filters')}
            <ChevronDown
              className="size-3.5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </summary>
          <div className="flex flex-col gap-3 border-t border-border p-3">
            <p className="text-[11px] leading-snug text-fg-muted">
              {t('hub.routing.conditions.filtersHint')}
            </p>
            <FormField
              label={t('hub.routing.conditions.sourceKeys')}
              hint={t('hub.routing.conditions.sourceKeysHint')}
            >
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.sourceKeys}
                  onChange={(event) => patch({ sourceKeys: event.target.value })}
                  className="font-mono"
                />
              )}
            </FormField>
            <TextConditionEditor
              label={t('hub.routing.conditions.sender')}
              draft={draft.sender}
              patch={(next) => patch({ sender: { ...draft.sender, ...next } })}
              modeOptions={modeOptions}
            />
            <TextConditionEditor
              label={t('hub.routing.conditions.titleField')}
              draft={draft.title}
              patch={(next) => patch({ title: { ...draft.title, ...next } })}
              modeOptions={modeOptions}
            />
            <TextConditionEditor
              label={t('hub.routing.conditions.content')}
              draft={draft.content}
              patch={(next) => patch({ content: { ...draft.content, ...next } })}
              modeOptions={modeOptions}
            />
            <CategoryPicker
              label={t('hub.routing.conditions.aiCategories')}
              hint={t('hub.routing.conditions.aiCategoriesHint')}
              values={draft.aiCategories}
              onChange={(next) => patch({ aiCategories: next })}
            />
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-fg">
                {t('hub.routing.conditions.aiUrgencies')}
              </span>
              <div className="flex flex-wrap gap-3">
                {urgencyOptions.map((option) => (
                  <Checkbox
                    key={option.value}
                    checked={levels.includes(option.value)}
                    onCheckedChange={(checked) => toggleUrgency(option.value, checked)}
                    label={option.label}
                  />
                ))}
              </div>
            </div>
            <FormField label={t('hub.routing.conditions.aiShouldNotify')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={draft.notify}
                  options={[
                    { value: 'any', label: t('hub.routing.conditions.notifyAny') },
                    { value: 'yes', label: t('hub.routing.conditions.notifyYes') },
                    { value: 'no', label: t('hub.routing.conditions.notifyNo') },
                  ]}
                  onValueChange={(value) => patch({ notify: value })}
                />
              )}
            </FormField>
          </div>
        </details>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
        <SectionHeading title={t('hub.routing.section.how')} />
        <RadioGroup<RoutingMode>
          value={draft.mode}
          onValueChange={(value) =>
            patch({ mode: value, aiPolicy: syncAiPolicy(value, draft.aiPolicy) })
          }
          options={modeRadioOptions}
          aria-label={t('hub.routing.field.mode')}
          className="flex-col items-stretch sm:flex-row"
        />
        {draft.mode === 'ai_filter' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label={t('hub.routing.conditions.minimum')}>
              {({ id }) => (
                <Select<AiUrgency | 'custom'>
                  id={id}
                  value={minimum ?? 'custom'}
                  options={
                    minimum
                      ? urgencyOptions
                      : [
                          ...urgencyOptions,
                          { value: 'custom', label: t('hub.routing.conditions.custom') },
                        ]
                  }
                  onValueChange={(value) => {
                    if (value === 'custom') return;
                    const start = urgencyOptions.findIndex((option) => option.value === value);
                    patch({
                      aiUrgencies: urgencyOptions.slice(start).map((option) => option.value),
                    });
                  }}
                />
              )}
            </FormField>
            <CategoryPicker
              label={t('hub.routing.conditions.exclude')}
              hint={t('hub.routing.conditions.excludeHint')}
              values={draft.aiExcludedCategories}
              onChange={(next) => patch({ aiExcludedCategories: next })}
            />
          </div>
        )}
        {draft.mode === 'direct' ? (
          <p className="text-[11px] leading-snug text-fg-muted">
            {t('hub.routing.field.directNoAi')}
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
        <SectionHeading title={t('hub.routing.section.destination')} />
        <FormField
          label={t('hub.routing.field.channel')}
          htmlFor="routing-channel"
          hint={t('hub.routing.field.channelHint')}
        >
          {({ id }) => (
            <Select
              id={id}
              value={draft.channel || null}
              options={channelOptions}
              invalid={channelUnavailable}
              emptyText={
                gatewayPaired
                  ? t('hub.routing.field.channelEmptyPaired')
                  : t('hub.routing.field.channelEmptyUnpaired')
              }
              emptyAction={
                gatewayPaired
                  ? {
                      label: t('hub.routing.field.channelEmptyAction'),
                      onClick: () => openModule('chat-gateway', '/channels'),
                    }
                  : undefined
              }
              onValueChange={(value) => patch({ channel: value })}
            />
          )}
        </FormField>
        {channelUnavailable ? (
          <p role="alert" className="text-[11px] leading-snug text-warning">
            {t('hub.routing.field.channelUnavailable')}
          </p>
        ) : null}
        {draft.channel ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-fg">
              {t('hub.routing.field.channelTargets')}
            </span>
            {selectedTargets.length > 0 ? (
              <ul
                className="flex flex-col gap-1"
                aria-label={t('hub.routing.field.channelTargets')}
              >
                {selectedTargets.map((target) => (
                  <li
                    key={target}
                    className="flex min-w-0 items-center gap-1.5 text-[11px] text-fg-muted"
                  >
                    <span
                      className="size-1 shrink-0 rounded-full bg-fg-subtle"
                      aria-hidden="true"
                    />
                    <span className="truncate">{target}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-fg-muted">
                {t('hub.routing.field.channelTargetsEmpty')}
              </p>
            )}
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
        <SectionHeading title={t('hub.routing.section.format')} />
        <FormField label={t('hub.routing.field.contentPreset')}>
          {({ id }) => (
            <Select
              id={id}
              value={draft.contentPreset}
              options={presetOptions}
              onValueChange={(value) => patch({ contentPreset: value })}
            />
          )}
        </FormField>
        {draft.mode === 'direct' && draft.contentPreset !== 'custom' ? (
          <p className="text-[11px] leading-snug text-fg-muted">
            {t('hub.routing.format.aiUnavailable')}
          </p>
        ) : null}
        {draft.contentPreset === 'custom' ? (
          <div className="flex flex-col gap-2">
            <FormField
              label={t('hub.routing.field.template')}
              htmlFor="routing-template"
              hint={t('hub.routing.field.templateHint')}
            >
              {({ id }) => (
                <Textarea
                  id={id}
                  value={draft.template}
                  onChange={(event) => patch({ template: event.target.value })}
                  rows={5}
                  className="min-h-24 font-mono text-xs"
                />
              )}
            </FormField>
            <div className="flex flex-wrap gap-1.5">
              {chips.map((chip) => (
                <Button
                  key={chip.token}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => patch({ template: `${draft.template}${chip.token}` })}
                >
                  {chip.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <details className="group rounded-md border border-border bg-subtle/40">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
          {t('hub.routing.advanced.title')}
          <ChevronDown
            className="size-3.5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="grid grid-cols-1 gap-3 border-t border-border p-3 sm:grid-cols-2">
          <FormField
            label={t('hub.routing.field.priority')}
            htmlFor="routing-priority"
            hint={t('hub.routing.advanced.hint')}
          >
            {({ id }) => (
              <Input
                id={id}
                value={draft.priority}
                inputMode="numeric"
                onChange={(event) => patch({ priority: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          <div className="flex flex-col justify-center gap-2 sm:pt-5">
            <Switch
              checked={draft.stopOnMatch}
              onCheckedChange={(checked) => patch({ stopOnMatch: checked })}
              label={t('hub.routing.field.stopOnMatch')}
            />
          </div>
          <FormField
            label={t('hub.routing.field.aiPolicy')}
            hint={t('hub.routing.field.aiPolicyHint')}
          >
            {({ id }) => (
              <Select
                id={id}
                value={draft.aiPolicy}
                options={[
                  { value: 'inherit', label: t('hub.routing.aiPolicy.inherit') },
                  { value: 'force_on', label: t('hub.routing.aiPolicy.force_on') },
                  { value: 'skip_fast_path', label: t('hub.routing.aiPolicy.skip_fast_path') },
                ]}
                onValueChange={(value) => patch({ aiPolicy: value satisfies AiPipelinePolicy })}
              />
            )}
          </FormField>
          <FormField label={t('hub.routing.field.fallback')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.fallback}
                options={[
                  {
                    value: 'forward_original',
                    label: t('hub.routing.fallback.forward_original'),
                  },
                  { value: 'drop', label: t('hub.routing.fallback.drop') },
                ]}
                onValueChange={(value) => patch({ fallback: value satisfies AiFailureFallback })}
              />
            )}
          </FormField>
        </div>
      </details>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
        <SectionHeading
          title={t('hub.routing.preview.title')}
          hint={t('hub.routing.preview.hint')}
        />
        <FormField label={t('hub.routing.preview.event')}>
          {({ id }) => (
            <Select
              id={id}
              value={previewAuditId || null}
              options={previewOptions}
              loading={previewAuditsLoading}
              emptyText={
                previewAuditsError ??
                (previewAuditsLoading ? t('common.status.loading') : t('hub.routing.preview.empty'))
              }
              placeholder={t('hub.routing.preview.eventPlaceholder')}
              onValueChange={onPreviewAuditChange}
            />
          )}
        </FormField>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            leadingIcon={<Sparkles className="size-3.5" />}
            loading={previewing}
            disabled={!previewAuditId}
            onClick={onRunPreview}
          >
            {previewing ? t('hub.routing.preview.running') : t('hub.routing.preview.run')}
          </Button>
        </div>
        {preview ? (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-canvas/40 p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={preview.wouldDispatch ? 'success' : 'neutral'} dot>
                {preview.wouldDispatch
                  ? t('hub.dryRun.routing.wouldDispatch')
                  : t('hub.dryRun.routing.wouldNotDispatch')}
              </Badge>
              {preview.fallbackApplied ? (
                <Badge tone="warning">{t('hub.routing.preview.fallback')}</Badge>
              ) : null}
            </div>
            {preview.reason ? <p className="text-[11px] text-fg-muted">{preview.reason}</p> : null}
            {preview.content ? (
              <pre className="max-h-64 overflow-auto rounded border border-border bg-surface p-2 font-mono text-xs whitespace-pre-wrap text-fg">
                {preview.content}
              </pre>
            ) : (
              <p className="text-xs text-fg-muted">{t('hub.routing.preview.notDispatched')}</p>
            )}
          </div>
        ) : null}
      </section>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <StickyFormActions>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {t('common.action.cancel')}
        </Button>
        <Button type="submit" loading={saving}>
          {t('common.action.save')}
        </Button>
      </StickyFormActions>
    </form>
  );
}
