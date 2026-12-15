import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Drawer,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
  type SelectOption,
  type TranslateFn,
} from '@mg/ui';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { DEFAULT_PAGE_SIZE } from '../../../defaults';
import { hubApi, type AuditListItem, type RoutingRule, type SourceType } from '../api';
import { RoutingRuleForm, type RoutingPreviewState } from './RoutingRuleForm';
import {
  SOURCE_TYPE_KEYS,
  buildRoutingPayload,
  draftChannelAlias,
  previewAiMode,
  toRoutingDraft,
  validateRoutingDraft,
  type RoutingDraft,
} from './routing/model';

const PREVIEW_AUDIT_LIMIT = DEFAULT_PAGE_SIZE;

/** Audit rows store the source type as text; unknown values fall back to the custom label. */
function sourceTypeLabel(value: string | null, t: TranslateFn): string {
  const type: SourceType =
    value === 'email' || value === 'sms' || value === 'webhook' ? value : 'custom';
  return t(SOURCE_TYPE_KEYS[type]);
}

/** Advanced keyword/AI filters start expanded only when the rule actually uses one. */
function hasExtraConditions(draft: RoutingDraft): boolean {
  return Boolean(
    draft.sourceKeys.trim() ||
    draft.sender.enabled ||
    draft.title.enabled ||
    draft.content.enabled ||
    draft.aiCategories.trim() ||
    draft.aiUrgencies.length > 0 ||
    draft.notify !== 'any',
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
  const { t, locale } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<RoutingDraft>(() => toRoutingDraft(rule));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Audit options load lazily per open drawer; `loadedKey` derives the loading state so the
  // effect never sets state synchronously.
  const [auditsState, setAuditsState] = useState<{
    key: string;
    items: AuditListItem[];
    error: string | null;
  }>({ key: '', items: [], error: null });
  const [previewAuditId, setPreviewAuditId] = useState('');
  const previewRevision = useRef(0);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<RoutingPreviewState | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = rule ? `hub:routing:${rule.id}` : 'hub:routing:new';
  const baseline = useMemo(() => toRoutingDraft(rule), [rule]);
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
      previewRevision.current++;
      return;
    }
    if (initializedKeyRef.current === draftKey) return;
    initializedKeyRef.current = draftKey;
    const restored = formDraft.restoredValue ?? formDraft.baselineValue;
    setDraft(restored);
    setError(null);
    setPreview(null);
    setPreviewing(false);
    setPreviewAuditId('');
    setFiltersOpen(hasExtraConditions(restored));
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    hubApi
      .getAiSettings()
      .then((settings) => {
        if (active) setAiEnabled(settings.enabled);
      })
      .catch(() => {
        if (active) setAiEnabled(false);
      });
    hubApi
      .listAudits({ limit: PREVIEW_AUDIT_LIMIT })
      .then((response) => {
        if (active) setAuditsState({ key: draftKey, items: response.items, error: null });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setAuditsState({
          key: draftKey,
          items: [],
          error: t('hub.routing.preview.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      });
    return () => {
      active = false;
    };
  }, [open, draftKey, t]);

  const audits = auditsState.items;
  const auditsLoading = open && auditsState.key !== draftKey;
  const auditsError = auditsState.key === draftKey ? auditsState.error : null;

  function invalidatePreview() {
    previewRevision.current++;
    setPreview(null);
    setPreviewing(false);
  }

  const patch = (next: Partial<RoutingDraft>) => {
    invalidatePreview();
    setDraft((prev) => ({ ...prev, ...next }));
  };

  const previewOptions: SelectOption[] = audits.map((audit) => ({
    value: audit.id,
    label: audit.subject || audit.eventId,
    description: [
      audit.sourceMailbox || audit.sourceKey,
      audit.senderName || sourceTypeLabel(audit.sourceType, t),
      new Date(audit.receivedAt).toLocaleString(locale),
    ].join(' · '),
  }));

  const runPreview = async () => {
    if (!previewAuditId || previewing) return;
    const revision = ++previewRevision.current;
    setPreviewing(true);
    setPreview(null);
    try {
      const alias = draftChannelAlias(draft);
      const payload = buildRoutingPayload(
        { ...draft, name: draft.name.trim() || t('hub.routing.preview.draftName') },
        alias,
      );
      const result = await hubApi.runDryRun({
        auditId: previewAuditId,
        aiMode: previewAiMode(draft, aiEnabled),
        draftRule: { ...payload, id: rule?.id },
      });
      if (revision !== previewRevision.current) return;
      const first = result.stages.routing.previews[0];
      setPreview(
        first
          ? {
              content: first.content,
              wouldDispatch: first.wouldDispatch,
              fallbackApplied: first.fallbackApplied ?? false,
              reason: first.reason,
            }
          : { wouldDispatch: false, fallbackApplied: false },
      );
    } catch (err) {
      if (revision !== previewRevision.current) return;
      toast.notify({
        tone: 'error',
        title: t('hub.routing.preview.failed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      if (revision === previewRevision.current) setPreviewing(false);
    }
  };

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    const alias = draftChannelAlias(draft);
    const invalid = validateRoutingDraft(draft, alias);
    if (invalid) {
      setError(
        t(
          invalid === 'name'
            ? 'hub.routing.error.nameRequired'
            : invalid === 'channel'
              ? 'hub.routing.error.channelRequired'
              : invalid === 'template'
                ? 'hub.routing.error.templateRequired'
                : 'hub.routing.error.priority',
        ),
      );
      if (!focusDrawerField(formRef.current, `routing-${invalid}`)) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }

    setSaving(true);
    try {
      const payload = buildRoutingPayload(draft, alias);
      const saved = rule
        ? await hubApi.updateRoutingRule(rule.id, payload)
        : await hubApi.createRoutingRule(payload);
      toast.notify({ tone: 'success', title: t('hub.routing.savedToast') });
      formDraft.markSaved(toRoutingDraft(saved.rule));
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
      saving={saving}
      title={rule ? t('hub.routing.editRule') : t('hub.routing.add')}
    >
      <RoutingRuleForm
        draft={draft}
        patch={patch}
        channels={channels}
        mailboxes={mailboxes}
        gatewayPaired={gatewayPaired}
        filtersOpen={filtersOpen}
        onFiltersOpenChange={setFiltersOpen}
        previewOptions={previewOptions}
        previewAuditsLoading={auditsLoading}
        previewAuditsError={auditsError}
        previewAuditId={previewAuditId}
        onPreviewAuditChange={(id) => {
          setPreviewAuditId(id);
          invalidatePreview();
        }}
        onRunPreview={() => {
          void runPreview();
        }}
        previewing={previewing}
        preview={preview}
        saving={saving}
        error={error}
        formRef={formRef}
        onSubmit={(event) => {
          void handleSave(event);
        }}
        onClose={close}
      />
    </Drawer>
  );
}
