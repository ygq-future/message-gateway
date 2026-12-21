import { useReducer } from 'react';
import { Badge, Button, FormField, Textarea, useI18n } from '@mg/ui';
import { GUARD_TEST_LIMIT } from '@mg/webhook-hub/defaults';
import type { GuardTestResult } from '@mg/webhook-hub/guard';
import { hubApi } from '../../api';
import { INITIAL_GUARD_TEST_STATE, guardTestReducer } from './guard-model';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface GuardTestPanelViewProps {
  value: string;
  busy: boolean;
  result: GuardTestResult | null;
  error: string | null;
  onChange: (value: string) => void;
  onRun: () => void;
  onClose: () => void;
}

/** Local recognition preview; the server processes the text without any AI provider. */
export function GuardTestPanelView({
  value,
  busy,
  result,
  error,
  onChange,
  onRun,
  onClose,
}: GuardTestPanelViewProps) {
  const { t } = useI18n();

  return (
    <section
      aria-label={t('hub.redaction.guard.test.title')}
      className="mg-enter flex flex-col gap-2.5 rounded-md border border-border bg-subtle/40 p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-xs font-medium text-fg">{t('hub.redaction.guard.test.title')}</p>
          <p className="text-[11px] leading-snug text-fg-muted">
            {t('hub.redaction.guard.test.hint')}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('common.action.close')}
        </Button>
      </div>

      <FormField
        label={t('hub.redaction.guard.test.sample')}
        hint={t('hub.redaction.guard.test.limit', { count: GUARD_TEST_LIMIT })}
      >
        {({ id, describedBy }) => (
          <Textarea
            id={id}
            aria-describedby={describedBy}
            rows={3}
            mono
            value={value}
            maxLength={GUARD_TEST_LIMIT}
            placeholder={t('hub.redaction.guard.test.placeholder')}
            disabled={busy}
            onChange={(event) => onChange(event.target.value)}
            className="min-h-20 text-xs"
          />
        )}
      </FormField>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-fg-muted tabular-nums">
          {value.length} / {GUARD_TEST_LIMIT}
        </span>
        <Button
          size="sm"
          loading={busy}
          disabled={busy || value.trim().length === 0}
          onClick={onRun}
        >
          {busy ? t('hub.redaction.guard.test.running') : t('hub.redaction.guard.test.run')}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="mg-fade flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg">
              {t('hub.redaction.guard.test.result')}
            </span>
            <Badge tone={result.spans.length > 0 ? 'info' : 'neutral'} mono>
              {t('hub.redaction.guard.test.matches', { count: result.spans.length })}
            </Badge>
          </div>
          <pre className="max-h-40 overflow-y-auto rounded-md border border-border bg-surface px-2.5 py-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-fg">
            {result.text}
          </pre>
          {result.spans.length > 0 ? (
            <ul className="flex max-h-40 flex-col divide-y divide-border/70 overflow-auto rounded-md border border-border bg-surface">
              {result.spans.map((span, index) => (
                <li
                  key={`${span.ruleKey}-${index}`}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                >
                  <span className="truncate font-mono text-fg-muted">{span.ruleKey}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge tone="neutral" mono>
                      {t(`hub.redaction.placeholder.${span.type}`)}
                    </Badge>
                    <code className="text-fg">{span.placeholder}</code>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-fg-muted">{t('hub.redaction.guard.test.empty')}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

export interface GuardTestPanelProps {
  onClose: () => void;
}

/** Owns the draft/results so closing (unmounting) clears all local test text. */
export function GuardTestPanel({ onClose }: GuardTestPanelProps) {
  const { t } = useI18n();
  const [state, dispatch] = useReducer(guardTestReducer, INITIAL_GUARD_TEST_STATE);

  const run = async () => {
    const text = state.value;
    if (state.busy || text.trim().length === 0) return;
    dispatch({ type: 'start' });
    try {
      const result = await hubApi.testGuard(text);
      dispatch({ type: 'success', text, result });
    } catch (err) {
      dispatch({
        type: 'failure',
        text,
        error: t('hub.redaction.guard.test.failed', { message: errorMessage(err) }),
      });
    }
  };

  return (
    <GuardTestPanelView
      value={state.value}
      busy={state.busy}
      result={state.result}
      error={state.error}
      onChange={(value) => dispatch({ type: 'edit', value })}
      onRun={() => {
        void run();
      }}
      onClose={onClose}
    />
  );
}
