import { AI_POLICY_MAX_CHARS } from '../../../ai-policy';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Badge,
  Button,
  Drawer,
  FormField,
  StickyFormActions,
  Textarea,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import {
  AI_POLICY_SECTION_HINT_KEYS,
  AI_POLICY_SECTION_LABEL_KEYS,
  AI_POLICY_SECTIONS,
  customizedPolicySections,
  toPolicyDraft,
  toPolicyPayload,
  validatePolicyDraft,
  type AiPolicyDraft,
  type AiPolicySection,
  type AiPolicyValidation,
} from '../ai-policy-model';
import { hubApi, type AiPolicy } from '../api';
import { AiDisabledNotice } from '../ai-readiness';
import { useAiReadiness } from '../ai-readiness-context';

const POLICY_DRAFT_KEY = 'hub:ai-policy';

function sectionFieldId(section: AiPolicySection): string {
  return `ai-policy-${section}`;
}

export function AiPolicyFixedConstraints() {
  const { t } = useI18n();
  return (
    <section
      aria-labelledby="ai-policy-fixed-title"
      className="flex flex-col gap-1.5 rounded-md border border-border bg-subtle p-3"
    >
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        <h3 id="ai-policy-fixed-title" className="text-xs font-semibold text-fg">
          {t('hub.ai.policy.fixedTitle')}
        </h3>
        <Badge tone="neutral">{t('hub.sources.internal.readOnly')}</Badge>
      </div>
      <p className="text-[11px] leading-relaxed text-fg-muted">{t('hub.ai.policy.fixedHint')}</p>
    </section>
  );
}

export interface AiPolicyDrawerProps {
  open: boolean;
  policy: AiPolicy;
  defaults: AiPolicy;
  onOpenChange: (open: boolean) => void;
  onSaved: (policy: AiPolicy) => void;
}

export function AiPolicyDrawer({
  open,
  policy,
  defaults,
  onOpenChange,
  onSaved,
}: AiPolicyDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const { ready: aiReady } = useAiReadiness();
  const [draft, setDraft] = useState<AiPolicyDraft>(() => toPolicyDraft(policy));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<AiPolicyValidation | undefined>(undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedRef = useRef(false);

  const baseline = useMemo(() => toPolicyDraft(policy), [policy]);
  const formDraft = useDrawerDraft({
    key: POLICY_DRAFT_KEY,
    baseline,
    value: draft,
    enabled: open,
  });
  const close = useDrawerCloseGuard({
    isDirty: formDraft.isDirty,
    saving,
    onClose: () => onOpenChange(false),
    onDiscard: formDraft.discard,
    onRetain: formDraft.retain,
  });

  useEffect(() => {
    if (!open) {
      initializedRef.current = false;
      return;
    }
    if (initializedRef.current) return;
    initializedRef.current = true;
    setDraft({ ...formDraft.baselineValue, ...formDraft.restoredValue });
    setError(null);
    setValidation(undefined);
  }, [open, formDraft.baselineValue, formDraft.restoredValue]);

  const customized = customizedPolicySections(draft, defaults).length;

  const restoreDefaults = () => {
    setDraft(toPolicyDraft(defaults));
    setValidation(undefined);
    setError(null);
    toast.notify({ tone: 'info', title: t('hub.ai.policy.resetToast') });
  };

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    const invalid = validatePolicyDraft(draft);
    if (invalid) {
      setValidation(invalid);
      setError(t(invalid.errorKey, { max: AI_POLICY_MAX_CHARS }));
      if (!focusDrawerField(formRef.current, sectionFieldId(invalid.section))) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    setValidation(undefined);
    setSaving(true);
    try {
      const payload = aiReady ? toPolicyPayload(draft) : { ignoreWords: draft.ignoreWords.trim() };
      const response = await hubApi.updateAiPolicy(payload);
      toast.notify({ tone: 'success', title: t('hub.ai.policy.savedToast') });
      formDraft.markSaved(toPolicyDraft(response.policy));
      onSaved(response.policy);
    } catch (err) {
      setError(
        t('hub.ai.policy.saveFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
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
      title={t('hub.ai.policy.title')}
      description={t('hub.ai.policy.description')}
    >
      <form
        ref={formRef}
        className="flex flex-col gap-3.5"
        onSubmit={(event) => {
          void handleSave(event);
        }}
      >
        <AiPolicyFixedConstraints />
        {!aiReady ? <AiDisabledNotice hint={t('hub.ai.policy.aiSectionLocked')} /> : null}

        {AI_POLICY_SECTIONS.map((section) => {
          const value = draft[section];
          const sectionLocked = !aiReady && section !== 'ignoreWords';
          const sectionError =
            validation?.section === section
              ? t(validation.errorKey, { max: AI_POLICY_MAX_CHARS })
              : undefined;
          return (
            <FormField
              key={section}
              label={t(AI_POLICY_SECTION_LABEL_KEYS[section])}
              htmlFor={sectionFieldId(section)}
              hint={t(AI_POLICY_SECTION_HINT_KEYS[section])}
              error={sectionError}
              required={defaults[section] !== ''}
            >
              {({ id }) => (
                <div className="flex flex-col gap-1">
                  <Textarea
                    id={id}
                    rows={defaults[section] === '' ? 3 : 6}
                    value={value}
                    disabled={sectionLocked}
                    invalid={Boolean(sectionError)}
                    onChange={(event) => {
                      const next = event.target.value;
                      setDraft((prev) => ({ ...prev, [section]: next }));
                      if (validation?.section === section) setValidation(undefined);
                    }}
                  />
                  <span className="self-end text-[11px] text-fg-subtle tabular-nums">
                    {value.length} / {AI_POLICY_MAX_CHARS}
                  </span>
                </div>
              )}
            </FormField>
          );
        })}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-2">
          <span className="text-[11px] text-fg-muted">
            {customized === 0
              ? t('hub.ai.policy.allDefault')
              : t('hub.ai.policy.customized', { count: customized })}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            leadingIcon={<RotateCcw className="size-3.5" />}
            onClick={restoreDefaults}
            disabled={saving || !aiReady}
          >
            {t('hub.ai.policy.reset')}
          </Button>
        </div>
        <p className="text-[11px] text-fg-subtle">{t('hub.ai.policy.resetHint')}</p>

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}

        <StickyFormActions>
          {formDraft.dirty ? (
            <span className="mr-auto self-center text-[11px] text-warning">
              {t('hub.ai.policy.unsaved')}
            </span>
          ) : null}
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
