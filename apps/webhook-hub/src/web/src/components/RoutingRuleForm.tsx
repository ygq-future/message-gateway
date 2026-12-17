import { useState, type RefObject, type SubmitEvent } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Checkbox,
  FormField,
  Input,
  Select,
  StickyFormActions,
  Switch,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { ChevronDown } from 'lucide-react';
import { AiDisabledNotice } from '../ai-readiness';
import { useAiReadiness } from '../ai-readiness-context';
import type { RoutingMode, SourceType, TextCondition } from '../api';
import { RoutingOptions } from './routing/RoutingOptions';
import { NotificationModePicker } from './SourceNotificationSection';
import { RoutingAiControls } from './routing/RoutingAiControls';
import { RoutingTargetPicker } from './routing/RoutingTargetPicker';
import { SearchableMultiSelect } from './routing/SearchableMultiSelect';
import type { SearchableMultiSelectOption } from './routing/selection';
import { applyRoutingModeChange, hasNotifyCondition } from './routing/ai-filters';
import {
  ROUTING_MODE_KEYS,
  SOURCE_TYPE_KEYS,
  resolveDraftChannels,
  ruleDraftUsesAi,
  splitList,
  summarizeDraftEffect,
  type RoutingDraft,
  type TextConditionDraft,
} from './routing/model';

export interface RoutingPreviewState {
  content?: string;
  wouldDispatch: boolean;
  fallbackApplied: boolean;
  reason?: string;
}

/** A real webhook source the operator can bind this rule to. */
export interface RoutingSourceOption {
  key: string;
  name: string;
  sourceType: SourceType;
  enabled?: boolean;
}

import { draftHasSourceConstraint } from './routing/selection';
interface TextConditionEditorProps {
  label: string;
  draft: TextConditionDraft;
  patch: (next: Partial<TextConditionDraft>) => void;
  modeOptions: SelectOption<TextCondition['mode']>[];
  placeholder: string;
  matchModeLabel: string;
  caseLabel: string;
}

function TextConditionEditor({
  label,
  draft,
  patch,
  modeOptions,
  placeholder,
  matchModeLabel,
  caseLabel,
}: TextConditionEditorProps) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5">
      <Checkbox
        checked={draft.enabled}
        onCheckedChange={(checked) => patch({ enabled: checked })}
        label={label}
      />
      {draft.enabled ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[110px_minmax(0,1fr)]">
          <Select
            value={draft.mode}
            options={modeOptions}
            onValueChange={(value) => patch({ mode: value })}
            aria-label={`${label} ${matchModeLabel}`}
          />
          <Input
            value={draft.value}
            onChange={(event) => patch({ value: event.target.value })}
            placeholder={placeholder}
            aria-label={label}
          />
          <div className="sm:col-span-2">
            <Checkbox
              checked={draft.caseSensitive}
              onCheckedChange={(checked) => patch({ caseSensitive: checked })}
              label={caseLabel}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface RoutingRuleFormProps {
  draft: RoutingDraft;
  patch: (next: Partial<RoutingDraft>) => void;
  channels: ReadonlyArray<ChannelAliasSummary>;
  mailboxes?: ReadonlyArray<{ id: string; name: string; emailAddress: string }>;
  sources?: ReadonlyArray<RoutingSourceOption>;
  isNewRule?: boolean;
  filtersOpen?: boolean;
  onFiltersOpenChange?: (open: boolean) => void;
  /**
   * Whether "all sources" was explicitly chosen. New rules start unset so a missing source
   * selection never silently widens to every source; existing rules without source constraints
   * start checked to keep their original semantics.
   */
  allSourcesExplicit?: boolean;
  onAllSourcesExplicitChange?: (explicit: boolean) => void;
  previewOptions: SelectOption[];
  previewAuditsLoading?: boolean;
  previewAuditsError?: string | undefined;
  previewAuditId: string;
  onPreviewAuditChange: (id: string) => void;
  onRunPreview: () => void;
  onDestinationCreated?: (created: ChannelAliasSummary) => void;
  versionConflict?: boolean;
  onRefreshConflict?: () => void;
  previewing: boolean;
  preview: RoutingPreviewState | null;
  saving: boolean;
  error: string | null;
  formRef?: RefObject<HTMLFormElement | null>;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
  onClose: () => void;
}

export function RoutingRuleForm({
  draft,
  patch,
  channels,
  mailboxes = [],
  sources = [],
  isNewRule = false,
  filtersOpen: filtersOpenProp,
  onFiltersOpenChange,
  allSourcesExplicit,
  onAllSourcesExplicitChange,
  previewOptions,
  previewAuditsLoading = false,
  previewAuditsError,
  previewAuditId,
  onPreviewAuditChange,
  onRunPreview,
  onDestinationCreated,
  versionConflict = false,
  onRefreshConflict,
  previewing,
  preview,
  saving,
  error,
  formRef,
  onSubmit,
  onClose,
}: RoutingRuleFormProps) {
  const { t } = useI18n();
  const { ready: aiReady } = useAiReadiness();

  const [internalFiltersOpen, setInternalFiltersOpen] = useState(() =>
    Boolean(
      draft.sourceTypes.length > 0 ||
      draft.sender.enabled ||
      draft.title.enabled ||
      draft.content.enabled,
    ),
  );
  const filtersOpen = filtersOpenProp ?? internalFiltersOpen;
  const setFiltersOpen = (open: boolean) => {
    setInternalFiltersOpen(open);
    onFiltersOpenChange?.(open);
  };

  const [internalAllSources, setInternalAllSources] = useState(
    () => !isNewRule && !draftHasSourceConstraint(draft),
  );
  const allSources = allSourcesExplicit ?? internalAllSources;
  const setAllSources = (explicit: boolean) => {
    setInternalAllSources(explicit);
    onAllSourcesExplicitChange?.(explicit);
  };

  const hasSourceConstraint = draftHasSourceConstraint(draft);
  const allSourcesChecked = allSources && !hasSourceConstraint;
  const selectedSourceKeys = splitList(draft.sourceKeys);
  const unknownSourceKeys = selectedSourceKeys.filter(
    (key) => !sources.some((source) => source.key === key),
  );
  const unavailableMailboxes = draft.mailboxIds.filter(
    (id) => !mailboxes.some((mailbox) => mailbox.id === id),
  );

  const selectedChannels = resolveDraftChannels(draft);
  const hasLockedAiConfig = !aiReady && ruleDraftUsesAi(draft);

  const effectSummary =
    allSourcesChecked || hasSourceConstraint
      ? summarizeDraftEffect(draft, channels, mailboxes, sources, t)
      : null;
  const autoName = (() => {
    const aliases = selectedChannels;
    const targets =
      aliases.length > 0
        ? aliases
            .map((alias) => channels.find((entry) => entry.alias === alias)?.displayName ?? alias)
            .join(', ')
        : t('common.form.selectPlaceholder');
    return `${t(ROUTING_MODE_KEYS[draft.mode])} → ${targets}`;
  })();

  const activeFilterCount =
    (draft.sourceTypes.length > 0 ? 1 : 0) +
    (draft.sender.enabled ? 1 : 0) +
    (draft.title.enabled ? 1 : 0) +
    (draft.content.enabled ? 1 : 0);

  const textModeOptions: SelectOption<TextCondition['mode']>[] = [
    { value: 'contains', label: t('hub.routing.mode.contains') },
    { value: 'equals', label: t('hub.routing.mode.equals') },
    { value: 'regex', label: t('hub.routing.mode.regex') },
  ];

  const sourceTypeItems: SourceType[] = ['email', 'sms', 'webhook', 'custom'];

  const sourceOptions: SearchableMultiSelectOption[] = [
    ...mailboxes.map((mailbox) => ({
      value: `mailbox:${mailbox.id}`,
      label: mailbox.name,
      description: mailbox.emailAddress,
      keywords: `${mailbox.name} ${mailbox.emailAddress} ${mailbox.id}`,
    })),
    ...unavailableMailboxes.map((id) => ({
      value: `mailbox:${id}`,
      label: t('hub.routing.conditions.unavailableMailbox', { id }),
      keywords: id,
    })),
    ...sources.map((source) => {
      const typeLabel = t(SOURCE_TYPE_KEYS[source.sourceType]);
      return {
        value: `source:${source.key}`,
        label: source.name,
        description: `${source.key} · ${typeLabel}`,
        keywords: `${source.name} ${source.key} ${typeLabel}`,
      };
    }),
    ...unknownSourceKeys.map((key) => ({
      value: `source:${key}`,
      label: key,
      keywords: key,
    })),
  ];
  const selectedSourceValues = [
    ...draft.mailboxIds.map((id) => `mailbox:${id}`),
    ...selectedSourceKeys.map((key) => `source:${key}`),
  ];
  const updateSourceSelection = (next: string[]) => {
    setAllSources(false);
    const mailboxSet = new Set(
      next.filter((value) => value.startsWith('mailbox:')).map((value) => value.slice(8)),
    );
    const sourceSet = new Set(
      next.filter((value) => value.startsWith('source:')).map((value) => value.slice(7)),
    );
    patch({
      mailboxIds: sourceOptions
        .filter(
          (option) => option.value.startsWith('mailbox:') && mailboxSet.has(option.value.slice(8)),
        )
        .map((option) => option.value.slice(8)),
      sourceKeys: sourceOptions
        .filter(
          (option) => option.value.startsWith('source:') && sourceSet.has(option.value.slice(7)),
        )
        .map((option) => option.value.slice(7))
        .join(', '),
    });
  };

  const toggleSourceType = (type: SourceType, checked: boolean) => {
    setAllSources(false);
    patch({
      sourceTypes: checked
        ? Array.from(new Set([...draft.sourceTypes, type]))
        : draft.sourceTypes.filter((entry) => entry !== type),
    });
  };

  const selectMode = (mode: RoutingMode) => {
    if (mode !== 'direct' && !aiReady) return;
    patch(applyRoutingModeChange(draft, mode));
  };

  return (
    <form ref={formRef} className="flex flex-col gap-4" onSubmit={onSubmit}>
      {versionConflict ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/40 bg-danger-soft/40 px-3 py-2 text-xs text-danger"
        >
          <span>{t('hub.routing.versionConflict')}</span>
          {onRefreshConflict ? (
            <Button type="button" size="sm" variant="outline" onClick={onRefreshConflict}>
              {t('hub.routing.refreshLatest')}
            </Button>
          ) : null}
        </div>
      ) : null}

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 className="text-xs font-semibold text-fg">{t('hub.routing.section.sources')}</h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Checkbox
              id="routing-source-all"
              checked={allSourcesChecked}
              onCheckedChange={(checked) => {
                setAllSources(checked);
                if (checked) patch({ mailboxIds: [], sourceKeys: '', sourceTypes: [] });
              }}
              label={t('hub.routing.sources.all')}
            />
            <Switch
              checked={draft.enabled}
              onCheckedChange={(enabled) => patch({ enabled })}
              label={t('hub.routing.field.enabled')}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          {mailboxes.length > 0 ||
          sources.length > 0 ||
          unknownSourceKeys.length > 0 ||
          unavailableMailboxes.length > 0 ? (
            <div className="border-t border-border/60 pt-2">
              <SearchableMultiSelect
                options={sourceOptions}
                selected={selectedSourceValues}
                onChange={updateSourceSelection}
                aria-label={t('hub.routing.sourceSelect.label')}
                placeholder={t('hub.routing.sourceSelect.placeholder')}
                searchPlaceholder={t('hub.routing.sourceSelect.searchPlaceholder')}
                emptyText={t('hub.routing.sourceSelect.empty')}
              />
            </div>
          ) : (
            <p className="text-[11px] text-fg-muted">{t('hub.routing.sources.empty')}</p>
          )}

          {draft.sourceTypes.length > 0 ? (
            <p className="text-[11px] text-fg-muted">
              {t('hub.routing.sources.legacyTypes', {
                types: draft.sourceTypes.map((type) => t(SOURCE_TYPE_KEYS[type])).join(', '),
              })}
            </p>
          ) : null}
        </div>

        <details
          className="group rounded-md border border-border bg-subtle/40"
          open={filtersOpen}
          onToggle={(event) => setFiltersOpen((event.target as HTMLDetailsElement).open)}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
            <span className="flex min-w-0 items-center gap-2">
              <span>{t('hub.routing.moreFilters')}</span>
              {activeFilterCount > 0 ? <Badge tone="neutral">{activeFilterCount}</Badge> : null}
            </span>
            <ChevronDown
              className="size-3.5 shrink-0 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </summary>
          <div className="flex flex-col gap-2.5 border-t border-border p-3">
            <FormField label={t('hub.routing.conditions.sourceTypes')}>
              {() => (
                <div className="flex flex-wrap gap-2">
                  {sourceTypeItems.map((type) => (
                    <Checkbox
                      key={type}
                      checked={draft.sourceTypes.includes(type)}
                      onCheckedChange={(checked) => toggleSourceType(type, checked)}
                      label={t(SOURCE_TYPE_KEYS[type])}
                    />
                  ))}
                </div>
              )}
            </FormField>
            <TextConditionEditor
              label={t('hub.routing.conditions.sender')}
              draft={draft.sender}
              patch={(next) => patch({ sender: { ...draft.sender, ...next } })}
              modeOptions={textModeOptions}
              placeholder={t('hub.routing.conditions.value')}
              matchModeLabel={t('hub.routing.conditions.mode')}
              caseLabel={t('hub.routing.conditions.caseSensitive')}
            />
            <TextConditionEditor
              label={t('hub.routing.conditions.titleField')}
              draft={draft.title}
              patch={(next) => patch({ title: { ...draft.title, ...next } })}
              modeOptions={textModeOptions}
              placeholder={t('hub.routing.conditions.value')}
              matchModeLabel={t('hub.routing.conditions.mode')}
              caseLabel={t('hub.routing.conditions.caseSensitive')}
            />
            <TextConditionEditor
              label={t('hub.routing.conditions.content')}
              draft={draft.content}
              patch={(next) => patch({ content: { ...draft.content, ...next } })}
              modeOptions={textModeOptions}
              placeholder={t('hub.routing.conditions.value')}
              matchModeLabel={t('hub.routing.conditions.mode')}
              caseLabel={t('hub.routing.conditions.caseSensitive')}
            />
          </div>
        </details>
      </section>

      {/* Section 2: Notification Mode */}
      <section className="flex flex-col gap-2">
        <div>
          <h3 className="text-xs font-semibold text-fg">{t('hub.routing.section.mode')}</h3>
        </div>

        <NotificationModePicker
          label={t('hub.routing.section.mode')}
          value={draft.mode}
          allowCollect={false}
          onChange={(mode) => {
            if (mode !== 'collect_only') selectMode(mode);
          }}
        />
        {hasNotifyCondition(draft) ? (
          <div
            role="note"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning-soft/40 px-3 py-2 text-xs text-fg"
          >
            <span className="min-w-0 flex-1">
              {t('hub.routing.legacyNotify.desc', {
                condition: t(
                  draft.notify === 'yes'
                    ? 'hub.routing.advice.notifyOnly'
                    : 'hub.routing.advice.includeMuted',
                ),
              })}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!aiReady}
              onClick={() => patch({ notify: 'any' })}
            >
              {t('hub.routing.legacyNotify.reset')}
            </Button>
          </div>
        ) : null}
        {hasLockedAiConfig ? (
          <AiDisabledNotice compact hint={t('hub.routing.mixedFormNotice')} />
        ) : null}
        {draft.mode !== 'direct' ? (
          <RoutingAiControls draft={draft} patch={patch} locked={!aiReady} />
        ) : null}
      </section>

      {/* Section 3: Destinations */}
      <section className="flex flex-col gap-2">
        <div>
          <h3 className="text-xs font-semibold text-fg">{t('hub.routing.section.targets')}</h3>
        </div>

        <RoutingTargetPicker
          compact
          selectedAliases={selectedChannels}
          onChange={(aliases) => patch({ channels: aliases, channel: aliases[0] ?? '' })}
          destinations={channels}
          onDestinationCreated={onDestinationCreated}
          allowAutoPreselect={isNewRule}
        />
      </section>

      {effectSummary ? (
        <section className="rounded-md border border-accent/25 bg-accent-soft/20 px-3 py-2 text-xs">
          <span className="font-semibold text-fg">{t('hub.routing.effectSummaryLabel')}：</span>
          <span className="text-fg-muted">{effectSummary}</span>
        </section>
      ) : null}

      <RoutingOptions
        draft={draft}
        patch={patch}
        aiReady={aiReady}
        autoName={autoName}
        previewOptions={previewOptions}
        previewAuditsLoading={previewAuditsLoading}
        previewAuditsError={previewAuditsError}
        previewAuditId={previewAuditId}
        onPreviewAuditChange={onPreviewAuditChange}
        onRunPreview={onRunPreview}
        previewing={previewing}
        preview={preview}
      />

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <StickyFormActions>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {t('common.action.cancel')}
        </Button>
        <Button type="submit" loading={saving} disabled={selectedChannels.length === 0}>
          {t('common.action.save')}
        </Button>
      </StickyFormActions>
    </form>
  );
}
