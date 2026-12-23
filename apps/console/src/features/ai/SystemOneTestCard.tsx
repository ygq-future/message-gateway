import {
  SYSTEM_ONE_LIMITS,
  type SystemOneTestRequest,
  type SystemOneTestResult,
} from '@mg/shared/contracts';
import {
  Badge,
  Button,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  Select,
  Textarea,
  useI18n,
} from '@mg/ui';
import { ShieldCheck } from 'lucide-react';
import {
  FAST_PATH_REASON_LABEL_KEYS,
  SYSTEM_ONE_KIND_LABEL_KEYS,
  SYSTEM_ONE_TEST_SOURCES,
  formatProbability,
} from './systemone-model';

export interface SystemOneTestState {
  sourceType: SystemOneTestRequest['sourceType'];
  title: string;
  content: string;
  busy: boolean;
  result: SystemOneTestResult | null;
  error: string | null;
}

export interface SystemOneTestCardProps {
  test: SystemOneTestState;
  onTestChange: (
    patch: Partial<Pick<SystemOneTestState, 'sourceType' | 'title' | 'content'>>,
  ) => void;
  onRunTest: () => void;
}

export function SystemOneTestCard({ test, onTestChange, onRunTest }: SystemOneTestCardProps) {
  const { t } = useI18n();

  return (
    <section
      aria-label={t('hub.ai.fastPath.test.title')}
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-fg-muted" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-fg">{t('hub.ai.fastPath.test.title')}</h3>
        </div>
        <span className="text-xs text-fg-muted">{t('hub.ai.fastPath.test.hint')}</span>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-[160px_minmax(0,1fr)]">
        <FormField label={t('hub.ai.fastPath.test.sourceType')}>
          {({ id }) => (
            <Select<SystemOneTestRequest['sourceType']>
              id={id}
              value={test.sourceType}
              disabled={test.busy}
              onValueChange={(sourceType) => onTestChange({ sourceType })}
              options={SYSTEM_ONE_TEST_SOURCES.map((source) => ({
                value: source.value,
                label: t(source.labelKey),
              }))}
            />
          )}
        </FormField>
        <FormField label={t('hub.ai.fastPath.test.msgTitle')}>
          {({ id }) => (
            <Input
              id={id}
              value={test.title}
              disabled={test.busy}
              placeholder={t('hub.ai.fastPath.test.msgTitlePlaceholder')}
              onChange={(event) => onTestChange({ title: event.target.value })}
              {...PASSWORD_MANAGER_IGNORE}
            />
          )}
        </FormField>
      </div>

      <FormField label={t('hub.ai.fastPath.test.content')}>
        {({ id }) => (
          <Textarea
            id={id}
            rows={3}
            value={test.content}
            maxLength={SYSTEM_ONE_LIMITS.testTextMaxChars}
            disabled={test.busy}
            placeholder={t('hub.ai.fastPath.test.contentPlaceholder')}
            onChange={(event) => onTestChange({ content: event.target.value })}
            className="min-h-20 text-xs"
            {...PASSWORD_MANAGER_IGNORE}
          />
        )}
      </FormField>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-fg-muted tabular-nums">
          {test.content.length} / {SYSTEM_ONE_LIMITS.testTextMaxChars}
        </span>
        <Button
          size="sm"
          variant="outline"
          loading={test.busy}
          disabled={test.busy || test.content.trim().length === 0}
          onClick={onRunTest}
        >
          {test.busy ? t('hub.ai.fastPath.test.running') : t('hub.ai.fastPath.test.run')}
        </Button>
      </div>

      {test.error ? (
        <p role="alert" className="text-xs text-danger">
          {t('hub.ai.fastPath.test.failed', { message: test.error })}
        </p>
      ) : null}

      {test.result ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="neutral">
              {t(
                test.result.layer === 'local'
                  ? 'hub.ai.fastPath.test.layer.local'
                  : test.result.layer === 'systemone'
                    ? 'hub.ai.fastPath.test.layer.systemone'
                    : 'hub.ai.fastPath.test.layer.none',
              )}
            </Badge>
            <Badge tone={test.result.matched ? 'success' : 'neutral'} dot>
              {t(
                test.result.matched
                  ? 'hub.ai.fastPath.test.matched'
                  : 'hub.ai.fastPath.test.passThrough',
              )}
            </Badge>
            {test.result.reason ? (
              <Badge tone="accent">{t(FAST_PATH_REASON_LABEL_KEYS[test.result.reason])}</Badge>
            ) : null}
            <Badge tone="neutral" mono>
              {test.result.latencyMs}ms
            </Badge>
            {test.result.redactionMs !== undefined && test.result.apiLatencyMs !== undefined ? (
              <Badge tone="neutral" mono>
                {t('hub.ai.fastPath.test.latencyBreakdown', {
                  redactionMs: test.result.redactionMs,
                  apiLatencyMs: test.result.apiLatencyMs,
                })}
              </Badge>
            ) : null}
            {test.result.decision ? (
              <Badge tone="neutral" mono>
                {test.result.decision.model}
              </Badge>
            ) : null}
          </div>
          {test.result.skippedSystemOne ? (
            <p className="text-fg-muted">
              {t(
                test.result.skipReason === 'local_filtered'
                  ? 'hub.ai.fastPath.test.skippedLocalFiltered'
                  : test.result.skipReason === 'untested'
                    ? 'hub.ai.fastPath.test.skippedUntested'
                    : 'hub.ai.fastPath.test.skippedDisabled',
              )}
            </p>
          ) : null}

          {test.result.decision ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-fg tabular-nums">
              <span>
                {t('hub.ai.fastPath.test.instantScore')}{' '}
                {formatProbability(test.result.decision.instantVerifyProbability)}
              </span>
              <span>
                {t('hub.ai.fastPath.test.securityScore')}{' '}
                {formatProbability(test.result.decision.urgentSecurityProbability)}
              </span>
              <span>
                {t('hub.ai.fastPath.test.kind')}{' '}
                {t(SYSTEM_ONE_KIND_LABEL_KEYS[test.result.decision.kind])} (
                {formatProbability(test.result.decision.kindConfidence)})
              </span>
              {test.result.decision.inputTokens !== undefined ? (
                <span className="text-fg-muted">
                  {t('hub.ai.fastPath.test.tokens')} {test.result.decision.inputTokens}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-fg-muted">{t('hub.ai.fastPath.test.redacted')}</span>
            {test.result.redactionTypes.length > 0 ? (
              test.result.redactionTypes.map((type) => (
                <Badge key={type} tone="info" mono>
                  {type}
                </Badge>
              ))
            ) : (
              <span className="text-fg-muted">{t('hub.ai.fastPath.test.noRedaction')}</span>
            )}
          </div>

          {test.result.error ? (
            <p role="alert" className="text-danger">
              {test.result.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
