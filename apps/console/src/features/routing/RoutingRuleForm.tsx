import { useId, useState, type RefObject, type SubmitEvent } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  AnimatedNotice,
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
import { ChevronDown, Trash2 } from 'lucide-react';
import { AiDisabledNotice } from '../ai/ai-readiness';
import { useAiReadiness } from '../ai/ai-readiness-context';
import { SOURCE_ADAPTER_TYPES } from '@mg/shared/contracts';
import type { RoutingMode, SourceAdapterType, SourceType, TextCondition } from '../../api';
import { RoutingOptions } from './RoutingOptions';
import { NotificationModePicker } from './NotificationModePicker';
import { RoutingAiControls } from './RoutingAiControls';
import { RoutingTargetPicker } from './RoutingTargetPicker';
import { applyRoutingModeChange, hasNotifyCondition } from './ai-filters';
import {
  ADAPTER_TYPE_KEYS,
  ROUTING_MODE_KEYS,
  SOURCE_TYPE_KEYS,
  resolveDraftChannels,
  ruleDraftUsesAi,
  splitList,
  summarizeDraftEffect,
  type RoutingDraft,
  type TextConditionDraft,
} from './model';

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
  adapter: { type: SourceAdapterType };
  enabled?: boolean;
}

import { buildRoutingSourceOptions, draftHasSourceConstraint } from './selection';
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
    <div className="rounded-md border border-border bg-surface px-2.5 py-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Checkbox
          checked={draft.enabled}
          onCheckedChange={(checked) => patch({ enabled: checked })}
          label={label}
        />
        <div inert={!draft.enabled} className="transition-opacity duration-150 inert:opacity-0">
          <Checkbox
            checked={draft.caseSensitive}
            onCheckedChange={(checked) => patch({ caseSensitive: checked })}
            label={caseLabel}
          />
        </div>
      </div>
      <div className="mg-disclosure" inert={!draft.enabled}>
        <div>
          <div className="grid grid-cols-1 gap-2 pt-2 sm:grid-cols-[110px_minmax(0,1fr)]">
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
          </div>
        </div>
      </div>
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
  onDelete?: () => void;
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
  onDelete,
}: RoutingRuleFormProps) {
  const { t } = useI18n();
  const { ready: aiReady } = useAiReadiness();

  const [internalFiltersOpen, setInternalFiltersOpen] = useState(() =>
    Boolean(
      draft.sourceTypes.length > 0 ||
      draft.adapterTypes.length > 0 ||
      draft.sender.enabled ||
      draft.title.enabled ||
      draft.content.enabled,
    ),
  );
  const filtersId = useId();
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
    (draft.sourceTypes.length > 0 || draft.adapterTypes.length > 0 ? 1 : 0) +
    (draft.sender.enabled ? 1 : 0) +
    (draft.title.enabled ? 1 : 0) +
    (draft.content.enabled ? 1 : 0);

  const textModeOptions: SelectOption<TextCondition['mode']>[] = [
    { value: 'contains', label: t('hub.routing.mode.contains') },
    { value: 'equals', label: t('hub.routing.mode.equals') },
    { value: 'regex', label: t('hub.routing.mode.regex') },
  ];

  const sourceTypeItems: SourceType[] = ['email', 'webhook'];
  const webhookSelected = draft.sourceTypes.includes('webhook');

  const sourceOptions: SelectOption[] = buildRoutingSourceOptions({
    mailboxes,
    sources,
    unavailableMailboxIds: unavailableMailboxes,
    unknownSourceKeys,
    adapterTypeLabel: (type) => t(ADAPTER_TYPE_KEYS[type]),
    unavailableMailboxLabel: (id) => t('hub.routing.conditions.unavailableMailbox', { id }),
  });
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
      sourceMatch: 'any',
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
    const nextTypes = checked
      ? Array.from(new Set([...draft.sourceTypes, type]))
      : draft.sourceTypes.filter((entry) => entry !== type);
    patch({
      sourceTypes: nextTypes,
      ...(type === 'webhook' && !checked ? { adapterTypes: [] } : {}),
    });
  };

  const toggleAdapterType = (adapter: SourceAdapterType, checked: boolean) => {
    setAllSources(false);
    patch({
      adapterTypes: checked
        ? Array.from(new Set([...draft.adapterTypes, adapter]))
        : draft.adapterTypes.filter((entry) => entry !== adapter),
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
                if (checked) {
                  patch({ mailboxIds: [], sourceKeys: '', sourceTypes: [], adapterTypes: [] });
                }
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

        <div>
          {mailboxes.length > 0 ||
          sources.length > 0 ||
          unknownSourceKeys.length > 0 ||
          unavailableMailboxes.length > 0 ? (
            <div className="border-t border-border/60 pt-2">
              <Select
                multiple
                searchable
                options={sourceOptions}
                value={selectedSourceValues}
                onValueChange={updateSourceSelection}
                aria-label={t('hub.routing.sourceSelect.label')}
                placeholder={t('hub.routing.sourceSelect.placeholder')}
                searchPlaceholder={t('hub.routing.sourceSelect.searchPlaceholder')}
                emptyText={t('hub.routing.sourceSelect.empty')}
              />
            </div>
          ) : (
            <p className="text-[11px] text-fg-muted">{t('hub.routing.sources.empty')}</p>
          )}

          <AnimatedNotice>
            {draft.sourceTypes.length > 0 ? (
              <p className="pt-2 text-[11px] text-fg-muted">
                {t('hub.routing.sources.legacyTypes', {
                  types: draft.sourceTypes
                    .map((type) =>
                      type === 'webhook' && draft.adapterTypes.length > 0
                        ? `${t(SOURCE_TYPE_KEYS.webhook)} (${draft.adapterTypes.map((entry) => t(ADAPTER_TYPE_KEYS[entry])).join(', ')})`
                        : t(SOURCE_TYPE_KEYS[type]),
                    )
                    .join(', '),
                })}
              </p>
            ) : null}
          </AnimatedNotice>
        </div>

        <div className="rounded-md border border-border bg-canvas/50">
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls={filtersId}
            onClick={() => setFiltersOpen(!filtersOpen)}
            className="group flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-xs font-medium text-fg select-none hover:bg-subtle"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span>{t('hub.routing.moreFilters')}</span>
              {activeFilterCount > 0 ? <Badge tone="neutral">{activeFilterCount}</Badge> : null}
            </span>
            <ChevronDown
              className="size-3.5 shrink-0 text-fg-muted transition-transform group-aria-expanded:rotate-180"
              aria-hidden="true"
            />
          </button>
          <div id={filtersId} className="mg-disclosure" inert={!filtersOpen}>
            <div>
              <div className="flex flex-col gap-2 border-t border-border p-2.5">
                <FormField label={t('hub.routing.conditions.sourceTypes')} asGroup>
                  {() => (
                    <div className="flex flex-col">
                      <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                        {sourceTypeItems.map((type) => (
                          <Checkbox
                            key={type}
                            checked={draft.sourceTypes.includes(type)}
                            onCheckedChange={(checked) => toggleSourceType(type, checked)}
                            label={t(SOURCE_TYPE_KEYS[type])}
                          />
                        ))}
                      </div>
                      <div
                        className="mg-disclosure"
                        inert={!webhookSelected}
                        aria-hidden={!webhookSelected}
                      >
                        <div>
                          <div className="pt-2">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border/70 bg-surface px-2.5 py-2 pl-3">
                              <span className="text-[11px] text-fg-muted">
                                {t('hub.routing.conditions.webhookFormats')}
                              </span>
                              {SOURCE_ADAPTER_TYPES.map((adapter) => (
                                <Checkbox
                                  key={adapter}
                                  checked={draft.adapterTypes.includes(adapter)}
                                  onCheckedChange={(checked) => toggleAdapterType(adapter, checked)}
                                  label={t(ADAPTER_TYPE_KEYS[adapter])}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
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
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Notification Mode */}
      <section className="flex flex-col gap-2">
        <div>
          <h3 className="text-xs font-semibold text-fg">{t('hub.routing.section.mode')}</h3>
        </div>

        <NotificationModePicker
          label={t('hub.routing.section.mode')}
          value={draft.mode}
          onChange={selectMode}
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
      <section>
        <div className="mb-2">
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
        <AnimatedNotice>
          {effectSummary ? (
            <section className="mt-4 rounded-md border border-accent/25 bg-accent-soft/20 px-3 py-2 text-xs">
              <span className="font-semibold text-fg">{t('hub.routing.effectSummaryLabel')}：</span>
              <span className="text-fg-muted">{effectSummary}</span>
            </section>
          ) : null}
        </AnimatedNotice>
      </section>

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
        {!isNewRule && onDelete ? (
          <Button
            type="button"
            variant="danger"
            className="mr-auto"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={saving}
            onClick={onDelete}
          >
            {t('common.action.delete')}
          </Button>
        ) : null}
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
