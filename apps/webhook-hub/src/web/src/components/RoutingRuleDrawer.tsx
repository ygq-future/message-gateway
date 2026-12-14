import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  Checkbox,
  Drawer,
  FormField,
  Input,
  Select,
  StickyFormActions,
  Switch,
  Textarea,
  focusDrawerField,
  focusFirstInvalid,
  openModule,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
  type SelectOption,
} from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  hubApi,
  type AiFailureFallback,
  type AiPipelinePolicy,
  type AiUrgency,
  type RoutingConditions,
  type RoutingRule,
  type RoutingRuleInput,
  type SourceType,
  type TextCondition,
} from '../api';

const DEFAULT_TEMPLATE = '{{event.title}}\n\n{{event.content}}';

interface TextConditionDraft {
  enabled: boolean;
  mode: TextCondition['mode'];
  value: string;
  caseSensitive: boolean;
}

interface RoutingDraft {
  name: string;
  enabled: boolean;
  priority: string;
  stopOnMatch: boolean;
  maskPushContent: boolean;
  channel: string;
  manualChannel: string;
  aiPolicy: AiPipelinePolicy;
  fallback: AiFailureFallback;
  sourceKeys: string;
  sourceTypes: SourceType[];
  mailboxIds: string[];
  sender: TextConditionDraft;
  title: TextConditionDraft;
  content: TextConditionDraft;
  aiCategories: string;
  aiUrgencies: AiUrgency[];
  notify: 'any' | 'yes' | 'no';
  template: string;
}

const EMPTY_TEXT_CONDITION: TextConditionDraft = {
  enabled: false,
  mode: 'contains',
  value: '',
  caseSensitive: false,
};

function textDraft(condition: TextCondition | undefined): TextConditionDraft {
  return condition
    ? {
        enabled: true,
        mode: condition.mode,
        value: condition.value,
        caseSensitive: condition.caseSensitive,
      }
    : { ...EMPTY_TEXT_CONDITION };
}

function toDraft(rule: RoutingRule | null): RoutingDraft {
  const conditions = rule?.conditions ?? {};
  return {
    name: rule?.name ?? '',
    enabled: rule?.enabled ?? true,
    priority: String(rule?.priority ?? 100),
    stopOnMatch: rule?.stopOnMatch ?? true,
    maskPushContent: rule?.maskPushContent ?? false,
    channel: rule?.targetChannelAlias ?? '',
    manualChannel: '',
    aiPolicy: rule?.aiPolicy ?? 'inherit',
    fallback: rule?.aiFailureFallback ?? 'forward_original',
    sourceKeys: conditions.sourceKeys?.join(', ') ?? '',
    sourceTypes: conditions.sourceTypes ?? [],
    mailboxIds: conditions.mailboxIds ?? [],
    sender: textDraft(conditions.sender),
    title: textDraft(conditions.title),
    content: textDraft(conditions.content),
    aiCategories: conditions.aiCategories?.join(', ') ?? '',
    aiUrgencies: conditions.aiUrgencies ?? [],
    notify:
      conditions.aiShouldNotify === undefined ? 'any' : conditions.aiShouldNotify ? 'yes' : 'no',
    template: rule?.messageTemplate ?? DEFAULT_TEMPLATE,
  };
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function textCondition(draft: TextConditionDraft): TextCondition | undefined {
  if (!draft.enabled || !draft.value.trim()) return undefined;
  return { mode: draft.mode, value: draft.value.trim(), caseSensitive: draft.caseSensitive };
}

function buildConditions(draft: RoutingDraft): RoutingConditions {
  const sourceKeys = splitList(draft.sourceKeys);
  const aiCategories = splitList(draft.aiCategories);
  const sender = textCondition(draft.sender);
  const title = textCondition(draft.title);
  const content = textCondition(draft.content);
  return {
    ...(sourceKeys.length > 0 ? { sourceKeys } : {}),
    ...(draft.sourceTypes.length > 0 ? { sourceTypes: draft.sourceTypes } : {}),
    ...(draft.mailboxIds.length > 0 ? { mailboxIds: draft.mailboxIds } : {}),
    ...(sender ? { sender } : {}),
    ...(title ? { title } : {}),
    ...(content ? { content } : {}),
    ...(aiCategories.length > 0 ? { aiCategories } : {}),
    ...(draft.aiUrgencies.length > 0 ? { aiUrgencies: draft.aiUrgencies } : {}),
    ...(draft.notify === 'any' ? {} : { aiShouldNotify: draft.notify === 'yes' }),
  };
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

export interface RoutingRuleDrawerProps {
  open: boolean;
  rule: RoutingRule | null;
  channels: ReadonlyArray<ChannelAliasSummary>;
  mailboxes?: ReadonlyArray<{ id: string; name: string; emailAddress: string }>;
  gatewayPaired?: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (rule: RoutingRule) => void;
}

export function RoutingRuleDrawer({
  open,
  rule,
  channels,
  mailboxes = [],
  gatewayPaired = false,
  onOpenChange,
  onSaved,
}: RoutingRuleDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<RoutingDraft>(() => toDraft(rule));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = rule ? `hub:routing:${rule.id}` : 'hub:routing:new';
  const baseline = useMemo(() => toDraft(rule), [rule]);
  const formDraft = useDrawerDraft({ key: draftKey, baseline, value: draft, enabled: open });
  const close = useDrawerCloseGuard({
    isDirty: formDraft.isDirty,
    saving,
    onClose: () => onOpenChange(false),
    onDiscard: formDraft.discard,
    onRetain: formDraft.retain,
  });

  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    if (initializedKeyRef.current === draftKey) return;
    initializedKeyRef.current = draftKey;
    setDraft(formDraft.restoredValue ?? formDraft.baselineValue);
    setError(null);
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue]);

  const patch = (next: Partial<RoutingDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const modeOptions: SelectOption<TextCondition['mode']>[] = [
    { value: 'contains', label: t('hub.routing.mode.contains') },
    { value: 'equals', label: t('hub.routing.mode.equals') },
    { value: 'regex', label: t('hub.routing.mode.regex') },
  ];
  const channelOptions: SelectOption[] = channels.map((channel) => ({
    value: channel.alias,
    label: `${channel.displayName} (${channel.alias})`,
  }));
  const sourceTypeOptions: ReadonlyArray<{ value: SourceType; label: string }> = [
    { value: 'sms', label: t('hub.sources.type.sms') },
    { value: 'email', label: t('hub.sources.type.email') },
    { value: 'webhook', label: t('hub.sources.type.webhook') },
    { value: 'custom', label: t('hub.sources.type.custom') },
  ];
  const urgencyOptions: ReadonlyArray<{ value: AiUrgency; label: string }> = [
    { value: 'low', label: t('hub.routing.urgency.low') },
    { value: 'normal', label: t('hub.routing.urgency.normal') },
    { value: 'high', label: t('hub.routing.urgency.high') },
    { value: 'critical', label: t('hub.routing.urgency.critical') },
  ];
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

  const toggleUrgency = (value: AiUrgency, checked: boolean) =>
    patch({
      aiUrgencies: checked
        ? [...draft.aiUrgencies, value]
        : draft.aiUrgencies.filter((entry) => entry !== value),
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

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    if (!draft.name.trim()) {
      setError(t('hub.routing.error.nameRequired'));
      if (!focusDrawerField(formRef.current, 'routing-name')) focusFirstInvalid(formRef.current);
      return;
    }
    const alias = draft.manualChannel.trim() || draft.channel.trim();
    if (!alias) {
      setError(t('hub.routing.error.channelRequired'));
      if (!focusDrawerField(formRef.current, 'routing-channel')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    const priority = Number(draft.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 10_000) {
      setError(t('hub.routing.error.priority'));
      if (!focusDrawerField(formRef.current, 'routing-priority')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }

    const payload: RoutingRuleInput = {
      name: draft.name.trim(),
      enabled: draft.enabled,
      priority,
      stopOnMatch: draft.stopOnMatch,
      conditions: buildConditions(draft),
      aiPolicy: draft.aiPolicy,
      aiFailureFallback: draft.fallback,
      targetChannelAlias: alias,
      messageTemplate: draft.template.trim() || DEFAULT_TEMPLATE,
      maskPushContent: draft.maskPushContent,
    };

    setSaving(true);
    try {
      const saved = rule
        ? await hubApi.updateRoutingRule(rule.id, payload)
        : await hubApi.createRoutingRule(payload);
      toast.notify({ tone: 'success', title: t('hub.routing.savedToast') });
      formDraft.markSaved();
      onSaved(saved.rule);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      dismissible={false}
      saving={saving}
      title={rule ? t('hub.routing.editRule') : t('hub.routing.add')}
    >
      <form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void handleSave(event);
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
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t('hub.routing.field.priority')} htmlFor="routing-priority">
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
            <div className="flex flex-col justify-center gap-2 pt-5">
              <Switch
                checked={draft.enabled}
                onCheckedChange={(checked) => patch({ enabled: checked })}
                label={t('hub.routing.field.enabled')}
              />
              <Switch
                checked={draft.stopOnMatch}
                onCheckedChange={(checked) => patch({ stopOnMatch: checked })}
                label={t('hub.routing.field.stopOnMatch')}
              />
            </div>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
          <FormField label={t('hub.routing.field.channel')} htmlFor="routing-channel">
            {({ id }) => (
              <Select
                id={id}
                value={draft.channel || null}
                options={channelOptions}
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
          <FormField
            label={t('hub.routing.field.channelManual')}
            htmlFor="routing-channel-manual"
            hint={t('hub.routing.field.channelManualHint')}
          >
            {({ id }) => (
              <Input
                id={id}
                value={draft.manualChannel}
                onChange={(event) => patch({ manualChannel: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.routing.field.aiPolicy')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={draft.aiPolicy}
                  options={[
                    { value: 'inherit', label: t('hub.routing.aiPolicy.inherit') },
                    { value: 'force_on', label: t('hub.routing.aiPolicy.force_on') },
                    { value: 'skip_fast_path', label: t('hub.routing.aiPolicy.skip_fast_path') },
                  ]}
                  onValueChange={(value) => patch({ aiPolicy: value })}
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
                  onValueChange={(value) => patch({ fallback: value })}
                />
              )}
            </FormField>
          </div>
        </section>

        <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
          <h3 className="text-sm font-semibold text-fg">{t('hub.routing.conditions.title')}</h3>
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
              <div className="grid max-h-48 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2">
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
          ) : null}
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
          <FormField
            label={t('hub.routing.conditions.aiCategories')}
            hint={t('hub.routing.conditions.aiCategoriesHint')}
          >
            {({ id }) => (
              <Input
                id={id}
                value={draft.aiCategories}
                onChange={(event) => patch({ aiCategories: event.target.value })}
              />
            )}
          </FormField>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-fg">
              {t('hub.routing.conditions.aiUrgencies')}
            </span>
            <div className="flex flex-wrap gap-3">
              {urgencyOptions.map((option) => (
                <Checkbox
                  key={option.value}
                  checked={draft.aiUrgencies.includes(option.value)}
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
        </section>

        <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
          <FormField
            label={t('hub.routing.field.template')}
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
          <Switch
            checked={draft.maskPushContent}
            onCheckedChange={(checked) => patch({ maskPushContent: checked })}
            label={t('hub.routing.field.maskPushContent')}
          />
        </section>

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}

        <StickyFormActions>
          <Button type="button" variant="outline" onClick={close} disabled={saving}>
            {t('common.action.cancel')}
          </Button>
          <Button type="submit" loading={saving}>
            {t('common.action.save')}
          </Button>
        </StickyFormActions>
      </form>
    </Drawer>
  );
}
