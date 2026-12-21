import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  Drawer,
  FormField,
  Input,
  Select,
  StickyFormActions,
  Switch,
  Textarea,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { REDACTION_RULE_DEFAULTS } from '@mg/webhook-hub/defaults';
import {
  hubApi,
  type PlaceholderType,
  type RedactionRule,
  type RedactionRuleInput,
  type RuleValidator,
} from '../../api';

const PLACEHOLDER_VALUES: ReadonlyArray<PlaceholderType> = [
  'SECRET',
  'OTP',
  'ID_CARD',
  'BANK_CARD',
  'PHONE',
  'EMAIL',
  'NAME',
  'ADDRESS',
  'ACCOUNT',
  'DATE',
  'IP',
  'URL',
  'CUSTOM',
];

const VALIDATOR_VALUES: ReadonlyArray<RuleValidator> = ['none', 'cn_id', 'luhn'];

function toDraft(rule: RedactionRule | null): RedactionRuleInput {
  return {
    name: rule?.name ?? '',
    description: rule?.description ?? REDACTION_RULE_DEFAULTS.description,
    placeholderType: rule?.placeholderType ?? REDACTION_RULE_DEFAULTS.placeholderType,
    pattern: rule?.pattern ?? '',
    flags: rule?.flags ?? REDACTION_RULE_DEFAULTS.flags,
    validator: rule?.validator ?? REDACTION_RULE_DEFAULTS.validator,
    captureGroup: rule?.captureGroup ?? REDACTION_RULE_DEFAULTS.captureGroup,
    enabled: rule?.enabled ?? REDACTION_RULE_DEFAULTS.enabled,
    sortOrder: rule?.sortOrder ?? REDACTION_RULE_DEFAULTS.sortOrder,
  };
}

export interface RedactionRuleDrawerProps {
  open: boolean;
  rule: RedactionRule | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (rule: RedactionRule) => void;
}

export function RedactionRuleDrawer({
  open,
  rule,
  onOpenChange,
  onSaved,
}: RedactionRuleDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<RedactionRuleInput>(() => toDraft(rule));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = rule ? `hub:redaction:${rule.id}` : 'hub:redaction:new';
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

  const patch = (next: Partial<RedactionRuleInput>) => setDraft((prev) => ({ ...prev, ...next }));
  const placeholderOptions = PLACEHOLDER_VALUES.map((value) => ({
    value,
    label: t(`hub.redaction.placeholder.${value}`),
  }));
  const validatorOptions = VALIDATOR_VALUES.map((value) => ({
    value,
    label: t(`hub.redaction.validator.${value}`),
  }));

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    if (!draft.name.trim()) {
      setError(t('hub.redaction.error.required'));
      if (!focusDrawerField(formRef.current, 'redaction-name')) focusFirstInvalid(formRef.current);
      return;
    }
    if (!draft.pattern.trim()) {
      setError(t('hub.redaction.error.required'));
      if (!focusDrawerField(formRef.current, 'redaction-pattern')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    setSaving(true);
    try {
      const saved = rule
        ? await hubApi.updateRedactionRule(rule.id, draft)
        : await hubApi.createRedactionRule(draft);
      toast.notify({ tone: 'success', title: t('hub.redaction.savedToast') });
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
      saving={saving}
      title={rule ? t('hub.redaction.editCustom') : t('hub.redaction.addCustom')}
    >
      <form
        ref={formRef}
        className="flex flex-col gap-3.5"
        onSubmit={(event) => {
          void handleSave(event);
        }}
      >
        <FormField label={t('hub.redaction.field.name')} htmlFor="redaction-name" required>
          {({ id }) => (
            <Input
              id={id}
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
            />
          )}
        </FormField>
        <FormField label={t('hub.redaction.field.description')}>
          {({ id }) => (
            <Input
              id={id}
              value={draft.description}
              onChange={(event) => patch({ description: event.target.value })}
            />
          )}
        </FormField>
        <FormField label={t('hub.redaction.field.placeholderType')}>
          {({ id }) => (
            <Select
              id={id}
              value={draft.placeholderType}
              options={placeholderOptions}
              onValueChange={(value) => patch({ placeholderType: value })}
            />
          )}
        </FormField>
        <FormField label={t('hub.redaction.field.pattern')} htmlFor="redaction-pattern" required>
          {({ id }) => (
            <Textarea
              id={id}
              value={draft.pattern}
              onChange={(event) => patch({ pattern: event.target.value })}
              rows={3}
              className="min-h-16 font-mono text-xs"
            />
          )}
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('hub.redaction.field.flags')}>
            {({ id }) => (
              <Input
                id={id}
                value={draft.flags}
                onChange={(event) => patch({ flags: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
          <FormField label={t('hub.redaction.field.captureGroup')}>
            {({ id }) => (
              <Input
                id={id}
                value={String(draft.captureGroup)}
                inputMode="numeric"
                onChange={(event) => patch({ captureGroup: Number(event.target.value) })}
                className="font-mono"
              />
            )}
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('hub.redaction.field.validator')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.validator}
                options={validatorOptions}
                onValueChange={(value) => patch({ validator: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.redaction.field.sortOrder')}>
            {({ id }) => (
              <Input
                id={id}
                value={String(draft.sortOrder)}
                inputMode="numeric"
                onChange={(event) => patch({ sortOrder: Number(event.target.value) })}
                className="font-mono"
              />
            )}
          </FormField>
        </div>
        <Switch
          checked={draft.enabled}
          onCheckedChange={(checked) => patch({ enabled: checked })}
          label={t('hub.redaction.field.enabled')}
        />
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
