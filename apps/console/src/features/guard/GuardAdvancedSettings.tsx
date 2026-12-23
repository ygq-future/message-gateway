import { Button, FormField, Input, Switch, useI18n } from '@mg/ui';
import { ChevronDown, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import {
  guardEntityByLabel,
  guardLabels,
  guardLabelSchema,
  type GuardLabel,
} from '@mg/shared/contracts';
import type { GuardBusy, GuardDraft } from './guard-model';

export interface GuardAdvancedSettingsProps {
  draft: GuardDraft;
  dirty?: boolean;
  busy: GuardBusy;
  error: string | null;
  remoteMode?: boolean;
  onChange: (patch: Partial<GuardDraft>) => void;
  onSave: () => void;
}

function SkipLabels({
  draft,
  busy,
  onChange,
}: Pick<GuardAdvancedSettingsProps, 'draft' | 'busy' | 'onChange'>) {
  const { t } = useI18n();
  const id = useId();
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState(false);
  const selected = draft.skipLabels ?? [];
  const available = guardLabels.filter((label) => !selected.includes(label));
  const disabled = busy !== null;

  function add(label: GuardLabel) {
    if (!selected.includes(label)) onChange({ skipLabels: [...selected, label] });
    setInput('');
    setInvalid(false);
  }

  function commitInput() {
    const value = input.trim().toLowerCase();
    if (!value) return;
    const parsed = guardLabelSchema.safeParse(value);
    const label = parsed.success
      ? parsed.data
      : value === 'person'
        ? 'private_person'
        : guardLabels.find((key) => guardEntityByLabel[key] === value.toUpperCase());
    if (label) add(label);
    else setInvalid(true);
  }

  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor={id} className="text-sm font-medium text-fg">
        {t('hub.redaction.guard.skipLabels')}
      </label>
      <p id={`${id}-hint`} className="text-xs text-fg-muted">
        {t('hub.redaction.guard.skipHint')}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1.5 focus-within:border-accent">
        {selected.map((label) => (
          <button
            key={label}
            type="button"
            disabled={disabled}
            aria-label={t('hub.redaction.guard.removeLabel', { label })}
            onClick={() => onChange({ skipLabels: selected.filter((item) => item !== label) })}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-subtle px-2 py-1 font-mono text-xs font-medium text-fg hover:text-danger disabled:opacity-50"
          >
            {label}
            <X aria-hidden="true" className="size-3.5" />
          </button>
        ))}
        <input
          id={id}
          type="text"
          value={input}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          aria-invalid={invalid}
          aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`}
          placeholder={t('hub.redaction.guard.skipPlaceholder')}
          className="min-w-0 flex-[1_1_14rem] bg-transparent px-1 py-1 text-sm text-fg outline-none placeholder:text-fg-muted"
          onChange={(event) => {
            setInput(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              commitInput();
            }
            if (event.key === 'Backspace' && !input && selected.length)
              onChange({ skipLabels: selected.slice(0, -1) });
          }}
        />
      </div>
      {invalid && (
        <p role="alert" id={`${id}-error`} className="text-xs text-danger">
          {t('hub.redaction.guard.skipInvalid')}
        </p>
      )}
      {available.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
          <span>{t('hub.redaction.guard.skipQuick')}</span>
          {available.map((label) => (
            <button
              key={label}
              type="button"
              disabled={disabled}
              title={t(`hub.redaction.placeholder.${guardEntityByLabel[label]}`)}
              onClick={() => add(label)}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-1 font-mono hover:border-accent hover:text-fg disabled:opacity-50"
            >
              <Plus aria-hidden="true" className="size-3" />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function GuardAdvancedSettings({
  draft,
  dirty,
  busy,
  error,
  remoteMode = false,
  onChange,
  onSave,
}: GuardAdvancedSettingsProps) {
  const { t } = useI18n();
  const disabled = busy !== null;

  return (
    <details className="group rounded-md border border-border bg-subtle/40">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
        {t('hub.redaction.guard.advanced')}
        <ChevronDown
          className="size-3.5 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className="grid min-w-0 gap-3 border-t border-border p-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <FormField
            className="flex-row items-center gap-2 [&>p]:sr-only"
            label={t('hub.redaction.guard.threshold')}
            hint={t('hub.redaction.guard.thresholdHint')}
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                className="max-w-20"
                title={t('hub.redaction.guard.thresholdHint')}
                aria-describedby={describedBy}
                invalid={invalid}
                type="numeric"
                inputMode="decimal"
                mono
                value={draft.threshold}
                disabled={disabled}
                onChange={(event) => onChange({ threshold: event.target.value })}
              />
            )}
          </FormField>
          {!remoteMode ? (
            <>
              <FormField
                className="flex-row items-center gap-2 [&>p]:sr-only"
                label={t('hub.redaction.guard.idle')}
                hint={t('hub.redaction.guard.idleHint')}
              >
                {({ id, describedBy, invalid }) => (
                  <Input
                    id={id}
                    className="max-w-20"
                    title={t('hub.redaction.guard.idleHint')}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    type="numeric"
                    inputMode="numeric"
                    mono
                    value={draft.idleMinutes}
                    disabled={disabled || draft.resident}
                    onChange={(event) => onChange({ idleMinutes: event.target.value })}
                  />
                )}
              </FormField>
              <div title={t('hub.redaction.guard.residentHint')}>
                <Switch
                  checked={draft.resident}
                  disabled={disabled}
                  onCheckedChange={(resident) => onChange({ resident })}
                  label={t('hub.redaction.guard.resident')}
                />
              </div>
            </>
          ) : null}
        </div>
        <SkipLabels draft={draft} busy={busy} onChange={onChange} />

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end">
          <Button
            size="sm"
            loading={busy === 'save'}
            disabled={disabled || dirty === false}
            onClick={onSave}
          >
            {t('hub.redaction.guard.save')}
          </Button>
        </div>
      </div>
    </details>
  );
}
