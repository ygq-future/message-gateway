import type { AuditListItem, RoutingRule, SourceType } from '@mg/shared/contracts';
import { api, HubApiError } from '../../api';
import { DESTINATION_DRAFT_KEY } from '../destination/DestinationQuickWizard';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  FormDrawer,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerForm,
  useI18n,
  useToast,
  type SelectOption,
  type TranslateFn,
} from '@mg/ui';
import { Trash2 } from 'lucide-react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import { DEFAULT_PAGE_SIZE } from '@mg/shared/contracts';
import {
  applySourceRefToDraft,
  draftHasSourceConstraint,
  hasExplicitSourceChoice,
  parseRoutingSourceRef,
} from './selection';
import { useAiReadiness } from '../ai/ai-readiness-context';
import {
  RoutingRuleForm,
  type RoutingPreviewState,
  type RoutingSourceOption,
} from './RoutingRuleForm';
import {
  SOURCE_TYPE_KEYS,
  buildRoutingPayload,
  previewAiMode,
  toRoutingDraft,
  validateRoutingDraft,
  type RoutingDraft,
} from './model';

const PREVIEW_AUDIT_LIMIT = DEFAULT_PAGE_SIZE;
const ROUTING_FORM_ID = 'routing-rule-form';

/** Audit rows store the source type as text; unknown values fall back to the custom label. */
function sourceTypeLabel(value: string | null, t: TranslateFn): string {
  const type: SourceType =
    value === 'email' || value === 'sms' || value === 'webhook' ? value : 'custom';
  return t(SOURCE_TYPE_KEYS[type]);
}

/** Local filter inputs start expanded only when the rule actually uses one. */
function hasExtraConditions(draft: RoutingDraft): boolean {
  return Boolean(
    draft.sourceTypes.length > 0 ||
    draft.adapterTypes.length > 0 ||
    draft.sender.enabled ||
    draft.title.enabled ||
    draft.content.enabled,
  );
}

export interface RoutingRuleDrawerProps {
  open: boolean;
  rule: RoutingRule | null;
  /** Source ref (`mailbox:<id>` / `webhook:<key>`) prefilled for a new rule, never dirty. */
  initialSourceRef?: string | null;
  channels: ReadonlyArray<ChannelAliasSummary>;
  mailboxes?: ReadonlyArray<{ id: string; name: string; emailAddress: string }>;
  sources?: ReadonlyArray<RoutingSourceOption>;
  onDestinationCreated?: (created: ChannelAliasSummary) => void;
  onOpenChange: (open: boolean) => void;
  onSaved: (rule: RoutingRule) => void;
  onDelete?: () => void;
}

export function RoutingRuleDrawer({
  open,
  rule,
  initialSourceRef = null,
  channels,
  mailboxes = [],
  sources = [],
  onDestinationCreated,
  onOpenChange,
  onSaved,
  onDelete,
}: RoutingRuleDrawerProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const { ready: aiReady } = useAiReadiness();
  // Freeze readiness for the new-rule default so a later readiness refresh never dirties an
  // untouched form; existing rules always keep their saved mode and preset.
  const [initialAiReady] = useState(aiReady);
  const prefillSourceRef = rule ? null : (parseRoutingSourceRef(initialSourceRef)?.ref ?? null);
  const baseline = useMemo(() => {
    const base = toRoutingDraft(rule, initialAiReady);
    return rule ? base : applySourceRefToDraft(base, prefillSourceRef);
  }, [rule, initialAiReady, prefillSourceRef]);
  const [draft, setDraft] = useState<RoutingDraft>(() => baseline);
  const [versionConflictRule, setVersionConflictRule] = useState<RoutingRule | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [allSourcesExplicit, setAllSourcesExplicit] = useState(false);
  // Audit options load lazily per open drawer; `loadedKey` derives the loading state so the
  // effect never sets state synchronously.
  const [auditsState, setAuditsState] = useState<{
    key: string;
    items: AuditListItem[];
    error: string | null;
  }>({ key: '', items: [], error: null });
  const [previewAuditId, setPreviewAuditId] = useState('');
  const previewRevision = useRef(0);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<RoutingPreviewState | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const draftKey = rule
    ? `hub:routing:${rule.id}`
    : prefillSourceRef
      ? `hub:routing:new:source:${prefillSourceRef}`
      : 'hub:routing:new';

  const form = useDrawerForm<RoutingDraft>({
    draftKey,
    open,
    isNew: rule === null,
    baseline,
    value: draft,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onInitialize: (initial) => {
      setDraft(initial);
      setVersionConflictRule(null);
      setPreview(null);
      setPreviewing(false);
      setPreviewAuditId('');
      setFiltersOpen(hasExtraConditions(initial));
      setAllSourcesExplicit(rule !== null && !draftHasSourceConstraint(initial));
    },
    onClose: () => onOpenChange(false),
    onSubmit: async () => {
      if (!hasExplicitSourceChoice(draft, allSourcesExplicit)) {
        form.setError(t('hub.routing.error.sourceRequired'));
        if (!focusDrawerField(formRef.current, 'routing-source-all')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      const invalid = validateRoutingDraft(draft);
      if (invalid) {
        form.setError(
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

      const payload = buildRoutingPayload(draft);
      const saved = rule
        ? await api.routing.updateRule(rule.id, payload)
        : await api.routing.createRule(payload);
      toast.notify({ tone: 'success', title: t('hub.routing.savedToast') });
      setVersionConflictRule(null);
      const normalized = toRoutingDraft(saved.rule);
      setDraft(normalized);
      form.markSaved(normalized);
      onSaved(saved.rule);
    },
    onError: (err) => {
      if (err instanceof HubApiError && err.code === 'version_conflict') {
        const latest = (err.data?.currentRule as RoutingRule | undefined) ?? null;
        setVersionConflictRule(latest);
        return null;
      }
      return err instanceof Error ? err.message : String(err);
    },
  });
  const saving = form.submitting;

  useEffect(() => {
    if (!open) {
      previewRevision.current++;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    api.audits
      .list({ limit: PREVIEW_AUDIT_LIMIT })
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
      const payload = buildRoutingPayload({
        ...draft,
        name: draft.name.trim() || t('hub.routing.preview.draftName'),
      });
      const result = await api.dryRun.run({
        auditId: previewAuditId,
        aiMode: previewAiMode(draft, aiReady),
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
          : {
              wouldDispatch: false,
              fallbackApplied: false,
              reason: result.stages.routing.suppressionReason ?? 'unrouted',
            },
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

  const handleSave = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.submit();
  };

  const selectedChannels =
    draft.channels.length > 0 ? draft.channels : draft.channel ? [draft.channel] : [];

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={form.close}
      formId={ROUTING_FORM_ID}
      saving={saving}
      submitDisabled={!form.canSubmit || selectedChannels.length === 0}
      error={form.error}
      title={rule ? t('hub.routing.editRule') : t('hub.routing.add')}
      footerLeading={
        rule && onDelete ? (
          <Button
            type="button"
            variant="danger"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={saving}
            onClick={onDelete}
          >
            {t('common.action.delete')}
          </Button>
        ) : undefined
      }
    >
      <RoutingRuleForm
        formId={ROUTING_FORM_ID}
        draft={draft}
        patch={patch}
        channels={channels}
        mailboxes={mailboxes}
        sources={sources}
        isNewRule={rule === null}
        filtersOpen={filtersOpen}
        onFiltersOpenChange={setFiltersOpen}
        allSourcesExplicit={allSourcesExplicit}
        onAllSourcesExplicitChange={setAllSourcesExplicit}
        previewOptions={previewOptions}
        previewAuditsLoading={auditsLoading}
        previewAuditsError={auditsError ?? undefined}
        previewAuditId={previewAuditId}
        onPreviewAuditChange={(id) => {
          setPreviewAuditId(id);
          invalidatePreview();
        }}
        onRunPreview={() => {
          void runPreview();
        }}
        onDestinationCreated={onDestinationCreated}
        versionConflict={versionConflictRule !== null}
        onRefreshConflict={() => {
          if (versionConflictRule) {
            const next = toRoutingDraft(versionConflictRule);
            form.markSaved(next);
            setDraft(next);
            setAllSourcesExplicit(!draftHasSourceConstraint(next));
            setVersionConflictRule(null);
            form.setError(null);
          }
        }}
        previewing={previewing}
        preview={preview}
        formRef={formRef}
        onSubmit={handleSave}
      />
    </FormDrawer>
  );
}
