import type { AiMode, DryRunResult, SourceAdapterType } from '@mg/shared/contracts';
import { api } from '../api';
import { DEFAULT_DRY_RUN_AI_MODE } from '@mg/shared/contracts';
import { useEffect, useRef, useState } from 'react';
import {
  AutoHeight,
  Badge,
  Button,
  EmptyState,
  FormField,
  PageHeader,
  RadioGroup,
  Select,
  Skeleton,
  Textarea,
  useI18n,
} from '@mg/ui';
import { FlaskConical, Play, RotateCcw, Sparkles } from 'lucide-react';
import { AiDisabledNotice } from '../features/ai/ai-readiness';
import { useAiReadiness } from '../features/ai/ai-readiness-context';
import { withConsoleBasePath } from '../shared/base-path';
import { StageTimeline } from './DryRunTimeline';
import { errorMessage } from '../shared/error-message';
import { useAsyncResource } from '../shared/use-async-resource';

const SAMPLES: Partial<Record<SourceAdapterType, string>> = {
  android_income_sms_gateway_webhook: JSON.stringify(
    {
      from: '95588',
      text: '【示例银行】您正在登录，验证码 482913，5 分钟内有效。客服电话 138 0000 0000。',
      sentStamp: 1765000000000,
    },
    null,
    2,
  ),
  generic_json: JSON.stringify(
    {
      title: 'Deploy failed',
      content: 'Pipeline #42 failed on step build. API key sk-demo0123456789abcdefghij',
      sender: { name: 'GitHub Actions', address: 'ci@example.com' },
    },
    null,
    2,
  ),
  generic_form: 'title=Deploy+failed&content=Step+build+failed&sender.name=CI',
  generic_text: '纯文本事件正文：构建失败，请检查流水线 #42。',
};

export interface DryRunSeed {
  auditId: string;
  sourceKey: string;
  nonce: number;
}

export interface DryRunPageProps {
  seed: DryRunSeed | null;
}

export function DryRunPage({ seed }: DryRunPageProps) {
  const { t } = useI18n();
  const { ready: aiReady } = useAiReadiness();
  const [sourceKey, setSourceKey] = useState(seed?.sourceKey ?? '');
  const [payload, setPayload] = useState('');
  const [aiMode, setAiMode] = useState<AiMode>(aiReady ? DEFAULT_DRY_RUN_AI_MODE : 'skip');
  const [importedAuditId, setImportedAuditId] = useState<string | null>(seed?.auditId ?? null);
  const [running, setRunning] = useState(Boolean(seed));
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const effectiveAiMode: AiMode = !aiReady && aiMode === 'live' ? 'skip' : aiMode;
  const aiModeRef = useRef<AiMode>(effectiveAiMode);
  const tRef = useRef(t);
  const runSeqRef = useRef(0);
  const runInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    aiModeRef.current = effectiveAiMode;
    tRef.current = t;
  }, [effectiveAiMode, t]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runSeqRef.current += 1;
    };
  }, []);

  const sourcesResource = useAsyncResource(() => api.sources.list(), {
    onSuccess: (response) => setSourceKey((prev) => prev || (response.sources[0]?.key ?? '')),
  });
  const sources = sourcesResource.data?.sources ?? [];
  const sourcesLoading = sourcesResource.loading;
  const sourceError = sourcesResource.error ?? undefined;
  const retrySources = () => void sourcesResource.reload();

  useEffect(() => {
    if (!seed) return;
    const seq = ++runSeqRef.current;
    runInFlightRef.current = true;
    api.dryRun
      .run({
        sourceKey: seed.sourceKey,
        auditId: seed.auditId,
        aiMode: aiModeRef.current,
      })
      .then((response) => {
        if (!mountedRef.current || seq !== runSeqRef.current) return;
        setResult(response);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || seq !== runSeqRef.current) return;
        setError(tRef.current('hub.dryRun.error.runFailed', { message: errorMessage(err) }));
      })
      .finally(() => {
        if (seq === runSeqRef.current) {
          runInFlightRef.current = false;
          if (mountedRef.current) setRunning(false);
        }
      });
  }, [seed]);

  const execute = async () => {
    if (runInFlightRef.current) return;
    if (!sourceKey) {
      setError(t('hub.dryRun.error.sourceRequired'));
      return;
    }
    if (!importedAuditId && !payload.trim()) {
      setError(t('hub.dryRun.error.payloadRequired'));
      return;
    }
    const seq = ++runSeqRef.current;
    runInFlightRef.current = true;
    setRunning(true);
    setResult(null);
    setError(null);
    try {
      const response = await api.dryRun.run({
        sourceKey,
        ...(importedAuditId ? { auditId: importedAuditId } : { rawBody: payload }),
        aiMode: effectiveAiMode,
      });
      if (!mountedRef.current || seq !== runSeqRef.current) return;
      setResult(response);
    } catch (err) {
      if (!mountedRef.current || seq !== runSeqRef.current) return;
      setError(
        t('hub.dryRun.error.runFailed', {
          message: errorMessage(err),
        }),
      );
    } finally {
      if (seq === runSeqRef.current) {
        runInFlightRef.current = false;
        if (mountedRef.current) setRunning(false);
      }
    }
  };

  const selectedSource = sources.find((source) => source.key === sourceKey);
  const adapterType = selectedSource?.adapter.type;

  const sourceOptions = sources.map((source) => ({
    value: source.key,
    label: source.name,
    description: source.key,
  }));
  if (importedAuditId && sourceKey && !selectedSource) {
    sourceOptions.unshift({
      value: sourceKey,
      label: sourceKey,
      description: t('hub.dryRun.imported', { id: importedAuditId }),
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('hub.dryRun.title')}
        meta={
          <>
            {importedAuditId ? (
              <Badge tone="accent" mono>
                {t('hub.dryRun.imported', { id: importedAuditId })}
              </Badge>
            ) : null}
          </>
        }
        actions={
          result ? (
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RotateCcw className="size-3.5" />}
              onClick={() => {
                setResult(null);
                setError(null);
              }}
            >
              {t('hub.dryRun.reset')}
            </Button>
          ) : null
        }
        sticky
      />

      <p className="text-xs text-fg-muted">{t('hub.dryRun.subtitle')}</p>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3 self-start lg:sticky lg:top-14">
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5">
            {importedAuditId ? (
              <div className="rounded-md border border-accent/25 bg-accent-soft px-2.5 py-2 text-xs text-accent">
                {t('hub.dryRun.importedHint')}
              </div>
            ) : null}
            <FormField label={t('hub.dryRun.source')} required>
              {({ id }) =>
                sourcesLoading ? (
                  <Skeleton className="h-8 w-full" />
                ) : (
                  <Select
                    id={id}
                    value={sourceKey || null}
                    options={sourceOptions}
                    loadError={importedAuditId ? undefined : sourceError}
                    onRetry={retrySources}
                    emptyText={t('hub.sources.emptyTitle')}
                    emptyAction={{
                      label: t('hub.sources.title'),
                      onClick: () => window.location.assign(withConsoleBasePath('/sources')),
                    }}
                    placeholder={t('hub.dryRun.sourcePlaceholder')}
                    onValueChange={(value) => {
                      if (value === sourceKey) return;
                      setSourceKey(value);
                      setImportedAuditId(null);
                    }}
                  />
                )
              }
            </FormField>
            <FormField label={t('hub.dryRun.payload')}>
              {({ id }) => (
                <Textarea
                  id={id}
                  value={payload}
                  onChange={(event) => {
                    setPayload(event.target.value);
                    setImportedAuditId(null);
                  }}
                  rows={8}
                  placeholder={t('hub.dryRun.payloadPlaceholder')}
                  className="min-h-32 font-mono text-xs"
                />
              )}
            </FormField>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<Sparkles className="size-3.5" />}
                disabled={!adapterType}
                onClick={() => {
                  if (!adapterType) return;
                  setPayload(SAMPLES[adapterType] ?? '');
                  setImportedAuditId(null);
                }}
              >
                {t('hub.dryRun.loadSample')}
              </Button>
              <span className="text-[11px] text-fg-muted">{t('hub.dryRun.modeHint')}</span>
            </div>
            <FormField label={t('hub.dryRun.aiMode')} asGroup>
              {() => (
                <div className="flex flex-col gap-2">
                  <RadioGroup
                    value={effectiveAiMode}
                    options={[
                      { value: 'live', label: t('hub.dryRun.mode.live'), disabled: !aiReady },
                      { value: 'mock', label: t('hub.dryRun.mode.mock') },
                      { value: 'skip', label: t('hub.dryRun.mode.skip') },
                    ]}
                    onValueChange={(value) => setAiMode(value)}
                    aria-label={t('hub.dryRun.aiMode')}
                  />
                  {!aiReady ? <AiDisabledNotice compact /> : null}
                </div>
              )}
            </FormField>
            {error ? (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            ) : null}
            <Button
              variant="primary"
              loading={running}
              leadingIcon={<Play className="size-3.5" />}
              onClick={() => {
                void execute();
              }}
            >
              {running ? t('hub.dryRun.running') : t('hub.dryRun.run')}
            </Button>
          </section>
        </div>

        <AutoHeight>
          {running ? (
            <div className="mg-fade flex flex-col gap-2" aria-busy="true">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : null}
          {result && !running ? (
            <StageTimeline key={result.stages.normalized.event.eventId} result={result} />
          ) : null}
          {!result && !running ? (
            <EmptyState
              icon={<FlaskConical className="size-4" />}
              title={t('hub.dryRun.emptyTitle')}
              description={t('hub.dryRun.emptyDesc')}
            />
          ) : null}
        </AutoHeight>
      </div>
    </div>
  );
}
