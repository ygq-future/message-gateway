import type {
  PlaceholderType,
  RedactionRule,
  RedactionRuleInput,
  RuleValidator,
} from '@mg/shared/contracts';
import { api } from '../../api';
import { useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  FormDrawer,
  FormField,
  Input,
  Select,
  Switch,
  Textarea,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerForm,
  useI18n,
  useToast,
} from '@mg/ui';
import { REDACTION_RULE_DEFAULTS } from '@mg/shared/contracts';

const REDACTION_FORM_ID = 'redaction-rule-form';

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
  const formRef = useRef<HTMLFormElement>(null);

  const draftKey = rule ? `hub:redaction:${rule.id}` : 'hub:redaction:new';
  const baseline = useMemo(() => toDraft(rule), [rule]);
  const form = useDrawerForm<RedactionRuleInput>({
    draftKey,
    open,
    isNew: rule === null,
    baseline,
    value: draft,
    onInitialize: (initial) => {
      setDraft(initial);
    },
    onClose: () => onOpenChange(false),
    onSubmit: async () => {
      if (!draft.name.trim()) {
        form.setError(t('hub.redaction.error.required'));
        if (!focusDrawerField(formRef.current, 'redaction-name')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      if (!draft.pattern.trim()) {
        form.setError(t('hub.redaction.error.required'));
        if (!focusDrawerField(formRef.current, 'redaction-pattern')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      const saved = rule
        ? await api.redaction.updateRule(rule.id, draft)
        : await api.redaction.createRule(draft);
      toast.notify({ tone: 'success', title: t('hub.redaction.savedToast') });
      const normalized = toDraft(saved.rule);
      setDraft(normalized);
      form.markSaved(normalized);
      onSaved(saved.rule);
    },
  });
  const saving = form.submitting;

  const patch = (next: Partial<RedactionRuleInput>) => setDraft((prev) => ({ ...prev, ...next }));
  const placeholderOptions = PLACEHOLDER_VALUES.map((value) => ({
    value,
    label: t(`hub.redaction.placeholder.${value}`),
  }));
  const validatorOptions = VALIDATOR_VALUES.map((value) => ({
    value,
    label: t(`hub.redaction.validator.${value}`),
  }));

  const handleSave = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.submit();
  };

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={form.close}
      formId={REDACTION_FORM_ID}
      saving={saving}
      submitDisabled={!form.canSubmit}
      error={form.error}
      title={rule ? t('hub.redaction.editCustom') : t('hub.redaction.addCustom')}
    >
      <form
        id={REDACTION_FORM_ID}
        ref={formRef}
        className="flex flex-col gap-3.5"
        onSubmit={handleSave}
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
      </form>
    </FormDrawer>
  );
}
