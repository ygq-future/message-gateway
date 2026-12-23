import {
  SYSTEM_ONE_LIMITS,
  isLocalSystemOneUrl,
  type SystemOneProbeResult,
  type SystemOneSettingsView,
} from '@mg/shared/contracts';
import {
  Badge,
  Button,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  SecretInput,
  Skeleton,
  Switch,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import { Activity, CheckCircle2, RefreshCw, Trash2, Zap } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { ProxyFields } from '../../shared/ProxyFields';
import { errorMessage } from '../../shared/error-message';
import { useAsyncResource } from '../../shared/use-async-resource';
import {
  SYSTEM_ONE_KIND_LABEL_KEYS,
  SYSTEM_ONE_TEST_STATE_LABEL_KEYS,
  SYSTEM_ONE_TEST_STATE_TONES,
  formatProbability,
  isSystemOneConnectionDirty,
  isSystemOneDirty,
  toSystemOneDraft,
  toSystemOnePayload,
  toSystemOneProbePayload,
  validateSystemOneDraft,
  type SystemOneDraft,
  type SystemOneFieldErrors,
} from './systemone-model';
import { SystemOneTestCard, type SystemOneTestState } from './SystemOneTestCard';

export interface SystemOnePanelViewProps {
  settings: SystemOneSettingsView;
  draft: SystemOneDraft;
  fieldErrors: SystemOneFieldErrors;
  globalProxyUrl: string | null;
  dirty: boolean;
  saving: boolean;
  clearingKey: boolean;
  probing: boolean;
  refreshing: boolean;
  saveError: string | null;
  probeResult: SystemOneProbeResult | null;
  test: SystemOneTestState;
  onChange: (patch: Partial<SystemOneDraft>) => void;
  onRefresh: () => void;
  onSave: () => void;
  onClearApiKey: () => void;
  onProbe: () => void;
  onTestChange: (
    patch: Partial<Pick<SystemOneTestState, 'sourceType' | 'title' | 'content'>>,
  ) => void;
  onRunTest: () => void;
}

export function SystemOnePanelView({
  settings,
  draft,
  fieldErrors,
  globalProxyUrl,
  dirty,
  saving,
  clearingKey,
  probing,
  refreshing,
  saveError,
  probeResult,
  test,
  onChange,
  onRefresh,
  onSave,
  onClearApiKey,
  onProbe,
  onTestChange,
  onRunTest,
}: SystemOnePanelViewProps) {
  const { t } = useI18n();
  const busy = saving || clearingKey || probing;
  const hasErrors = Object.keys(fieldErrors).length > 0;
  const connectionDirty = isSystemOneConnectionDirty(draft, settings);
  const isLocalEndpoint = isLocalSystemOneUrl(draft.baseUrl);
  const hasEffectiveApiKey = settings.hasApiKey || draft.apiKey.trim().length > 0;
  const needsApiKey = !isLocalEndpoint && !hasEffectiveApiKey;
  const canEnableLayer1 = settings.qualified && !connectionDirty;
  const layer1Locked = !draft.enabled && !canEnableLayer1;
  const probeBlocked =
    connectionDirty ||
    (!isLocalEndpoint && !settings.hasApiKey) ||
    Boolean(fieldErrors.baseUrl || fieldErrors.model || fieldErrors.proxyUrl);
  const layer1LockHint = connectionDirty
    ? t('hub.ai.fastPath.lockedNeedSave')
    : needsApiKey
      ? t('hub.ai.fastPath.lockedNeedKey')
      : !settings.qualified
        ? t('hub.ai.fastPath.lockedNeedProbe')
        : null;

  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted">
              <Zap className="size-4" aria-hidden="true" />
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">{t('hub.ai.fastPath.title')}</h2>
              <Badge tone={draft.enabled ? 'success' : 'neutral'} dot>
                {t(draft.enabled ? 'hub.ai.fastPath.badgeActive' : 'hub.ai.fastPath.badgeOff')}
              </Badge>
              <Badge tone={SYSTEM_ONE_TEST_STATE_TONES[settings.testState]} dot>
                {t(SYSTEM_ONE_TEST_STATE_LABEL_KEYS[settings.testState])}
              </Badge>
              {dirty ? <Badge tone="warning">{t('hub.ai.fastPath.unsaved')}</Badge> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={refreshing}
              disabled={busy}
              onClick={onRefresh}
            >
              {t('common.action.refresh')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Activity className="size-3.5" />}
              loading={probing}
              disabled={busy || probeBlocked}
              onClick={onProbe}
            >
              {probing ? t('hub.ai.fastPath.probing') : t('hub.ai.fastPath.probe')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={saving}
              disabled={busy || hasErrors || !dirty}
              onClick={onSave}
            >
              {saving ? t('hub.ai.fastPath.saving') : t('hub.ai.fastPath.save')}
            </Button>
          </div>
        </div>

        <div className="grid gap-2.5 border-t border-border/70 pt-3 md:grid-cols-2">
          <div className="flex flex-col gap-1.5 rounded-md border border-border bg-subtle/35 p-2.5">
            <Switch
              checked={draft.enabled}
              disabled={busy || layer1Locked}
              onCheckedChange={(enabled) => onChange({ enabled })}
              label={t('hub.ai.fastPath.systemOneTitle')}
              description={t('hub.ai.fastPath.systemOneHint')}
            />
            {layer1LockHint ? <p className="text-[11px] text-warning">{layer1LockHint}</p> : null}
          </div>
          <div className="flex flex-col gap-1.5 rounded-md border border-border bg-subtle/35 p-2.5">
            <Switch
              checked={draft.routeSecurityAlerts}
              disabled={busy}
              onCheckedChange={(routeSecurityAlerts) => onChange({ routeSecurityAlerts })}
              label={t('hub.ai.fastPath.field.routeSecurityAlerts')}
              description={t('hub.ai.fastPath.field.routeSecurityAlertsHint')}
            />
          </div>
        </div>

        <div className="grid gap-3 border-t border-border/70 pt-3 sm:grid-cols-2">
          <FormField
            label={t('hub.ai.fastPath.field.baseUrl')}
            error={fieldErrors.baseUrl ? t(fieldErrors.baseUrl) : undefined}
            required
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                type="url"
                mono
                value={draft.baseUrl}
                invalid={invalid}
                aria-describedby={describedBy}
                disabled={busy}
                onChange={(event) => onChange({ baseUrl: event.target.value })}
                placeholder="https://api.typesafe.ai/v1"
                spellCheck={false}
                {...PASSWORD_MANAGER_IGNORE}
              />
            )}
          </FormField>

          <FormField
            label={t('hub.ai.fastPath.field.model')}
            error={fieldErrors.model ? t(fieldErrors.model) : undefined}
            required
          >
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                mono
                value={draft.model}
                invalid={invalid}
                aria-describedby={describedBy}
                disabled={busy}
                onChange={(event) => onChange({ model: event.target.value })}
                placeholder="jev-latest"
                spellCheck={false}
                {...PASSWORD_MANAGER_IGNORE}
              />
            )}
          </FormField>

          <div className="flex flex-col gap-1.5">
            <FormField label={t('hub.ai.fastPath.field.apiKey')}>
              {({ id }) => (
                <SecretInput
                  id={id}
                  value={draft.apiKey}
                  disabled={busy}
                  onChange={(event) => onChange({ apiKey: event.target.value })}
                  placeholder={t('hub.ai.fastPath.field.apiKeyPlaceholder')}
                  name="systemone-api-key"
                  {...PASSWORD_MANAGER_IGNORE}
                />
              )}
            </FormField>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge
                tone={settings.hasApiKey ? 'success' : isLocalEndpoint ? 'neutral' : 'warning'}
                dot
              >
                {t(
                  settings.hasApiKey
                    ? 'hub.ai.fastPath.field.apiKeySet'
                    : isLocalEndpoint
                      ? 'hub.ai.fastPath.field.apiKeyMissingLocal'
                      : 'hub.ai.fastPath.field.apiKeyMissing',
                )}
              </Badge>
              {settings.hasApiKey ? (
                <Button
                  size="sm"
                  variant="ghost"
                  leadingIcon={<Trash2 className="size-3.5" />}
                  loading={clearingKey}
                  disabled={busy}
                  onClick={onClearApiKey}
                >
                  {t('hub.ai.fastPath.clearApiKey')}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <FormField
              label={t('hub.ai.fastPath.field.instantThreshold')}
              error={
                fieldErrors.instantVerifyThreshold
                  ? t(fieldErrors.instantVerifyThreshold)
                  : undefined
              }
            >
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  type="numeric"
                  inputMode="decimal"
                  mono
                  value={draft.instantVerifyThreshold}
                  invalid={invalid}
                  aria-describedby={describedBy}
                  disabled={busy}
                  onChange={(event) => onChange({ instantVerifyThreshold: event.target.value })}
                />
              )}
            </FormField>
            <FormField
              label={t('hub.ai.fastPath.field.securityThreshold')}
              error={
                fieldErrors.securityAlertThreshold
                  ? t(fieldErrors.securityAlertThreshold)
                  : undefined
              }
            >
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  type="numeric"
                  inputMode="decimal"
                  mono
                  value={draft.securityAlertThreshold}
                  invalid={invalid}
                  aria-describedby={describedBy}
                  disabled={busy}
                  onChange={(event) => onChange({ securityAlertThreshold: event.target.value })}
                />
              )}
            </FormField>
            <FormField
              label={t('hub.ai.fastPath.field.timeoutMs')}
              error={
                fieldErrors.timeoutMs
                  ? t(fieldErrors.timeoutMs, {
                      min: SYSTEM_ONE_LIMITS.minTimeoutMs,
                      max: SYSTEM_ONE_LIMITS.maxTimeoutMs,
                    })
                  : undefined
              }
            >
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  type="numeric"
                  inputMode="numeric"
                  mono
                  value={draft.timeoutMs}
                  invalid={invalid}
                  aria-describedby={describedBy}
                  disabled={busy}
                  onChange={(event) => onChange({ timeoutMs: event.target.value })}
                />
              )}
            </FormField>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 border-t border-border/70 pt-3">
          <ProxyFields
            mode={draft.proxyMode}
            url={draft.proxyUrl}
            globalUrl={globalProxyUrl}
            fieldId="systemone-proxy-url"
            onModeChange={(proxyMode) =>
              onChange({ proxyMode, ...(proxyMode !== 'custom' ? { proxyUrl: '' } : {}) })
            }
            onUrlChange={(proxyUrl) => onChange({ proxyUrl })}
          />
          {fieldErrors.proxyUrl ? (
            <p role="alert" className="text-xs text-danger">
              {t(fieldErrors.proxyUrl)}
            </p>
          ) : null}
        </div>

        {saveError ? (
          <p role="alert" className="text-xs text-danger">
            {saveError}
          </p>
        ) : null}

        {probeResult ? (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-subtle/40 px-2.5 py-2 text-xs"
          >
            {probeResult.available ? (
              <>
                <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                <span className="font-mono text-fg tabular-nums">
                  {t('hub.ai.fastPath.probeOk', {
                    latencyMs: probeResult.latencyMs,
                    model: probeResult.model ?? draft.model,
                  })}
                </span>
                {probeResult.instantVerifyProbability !== undefined && probeResult.kind ? (
                  <Badge tone="info" mono>
                    {t('hub.ai.fastPath.probeSample', {
                      prob: formatProbability(probeResult.instantVerifyProbability),
                      kind: t(SYSTEM_ONE_KIND_LABEL_KEYS[probeResult.kind]),
                    })}
                  </Badge>
                ) : null}
              </>
            ) : (
              <p role="alert" className="text-danger">
                {t('hub.ai.fastPath.probeFailed', { message: probeResult.error ?? 'unknown' })}
              </p>
            )}
          </div>
        ) : null}
      </section>

      <SystemOneTestCard test={test} onTestChange={onTestChange} onRunTest={onRunTest} />
    </div>
  );
}

interface SystemOneSnapshot {
  settings: SystemOneSettingsView;
  globalProxyUrl: string | null;
}

export function SystemOnePanel() {
  const { t } = useI18n();
  const toast = useToast();
  const [settings, setSettings] = useState<SystemOneSettingsView | null>(null);
  const [draft, setDraft] = useState<SystemOneDraft>(() => toSystemOneDraft(null));
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [clearingKey, setClearingKey] = useState(false);
  const clearKeyInFlightRef = useRef(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<SystemOneProbeResult | null>(null);
  const [test, setTest] = useState<SystemOneTestState>({
    sourceType: 'email',
    title: '',
    content: '',
    busy: false,
    result: null,
    error: null,
  });

  const resource = useAsyncResource<SystemOneSnapshot>(
    async () => {
      const [res, hubSettings] = await Promise.all([
        api.systemOne.get(),
        api.settings.get().catch(() => null),
      ]);
      return {
        settings: res.settings,
        globalProxyUrl: hubSettings?.defaultProxyUrl ?? null,
      };
    },
    {
      onSuccess: (snapshot) => {
        setSettings(snapshot.settings);
        setDraft(toSystemOneDraft(snapshot.settings));
        setGlobalProxyUrl(snapshot.globalProxyUrl);
      },
      onError: (err) => t('hub.ai.fastPath.loadFailed', { message: errorMessage(err) }),
    },
  );

  const fieldErrors = useMemo(() => validateSystemOneDraft(draft), [draft]);
  const dirty = useMemo(() => isSystemOneDirty(draft, settings), [draft, settings]);

  const saveForm = useFormSubmission<[], void>({
    isDirty: dirty,
    allowCleanSubmit: false,
    onSubmit: async () => {
      if (Object.keys(fieldErrors).length > 0) return;
      const res = await api.systemOne.update(toSystemOnePayload(draft));
      setSettings(res.settings);
      setDraft(toSystemOneDraft(res.settings));
      toast.notify({ tone: 'success', title: t('hub.ai.fastPath.savedToast') });
    },
    onError: (err) => t('hub.ai.fastPath.saveFailed', { message: errorMessage(err) }),
  });

  const handleClearApiKey = () => {
    if (clearKeyInFlightRef.current || saveForm.isInFlight()) return;
    clearKeyInFlightRef.current = true;
    setClearingKey(true);
    saveForm.setError(null);
    void api.systemOne
      .update({ clearApiKey: true })
      .then((res) => {
        setSettings(res.settings);
        setDraft((prev) => ({ ...prev, apiKey: '' }));
        toast.notify({ tone: 'success', title: t('hub.ai.fastPath.apiKeyCleared') });
      })
      .catch((err) => {
        saveForm.setError(t('hub.ai.fastPath.saveFailed', { message: errorMessage(err) }));
      })
      .finally(() => {
        clearKeyInFlightRef.current = false;
        setClearingKey(false);
      });
  };

  const handleProbe = () => {
    if (probing) return;
    setProbing(true);
    setProbeResult(null);
    void api.systemOne
      .probe(toSystemOneProbePayload(draft))
      .then((res) => {
        setSettings(res.settings);
        setProbeResult({
          available: res.available,
          latencyMs: res.latencyMs,
          ...(res.model ? { model: res.model } : {}),
          ...(res.instantVerifyProbability !== undefined
            ? { instantVerifyProbability: res.instantVerifyProbability }
            : {}),
          ...(res.kind ? { kind: res.kind } : {}),
          ...(res.error ? { error: res.error } : {}),
        });
      })
      .catch((err) => {
        setProbeResult({ available: false, latencyMs: 0, error: errorMessage(err) });
      })
      .finally(() => setProbing(false));
  };

  const handleRunTest = () => {
    if (test.busy || test.content.trim().length === 0) return;
    setTest((prev) => ({ ...prev, busy: true, error: null, result: null }));
    void api.systemOne
      .test({
        sourceType: test.sourceType,
        title: test.title,
        content: test.content,
      })
      .then((res) => {
        setTest((prev) => ({
          ...prev,
          busy: false,
          result: {
            layer: res.layer,
            matched: res.matched,
            ...(res.reason ? { reason: res.reason } : {}),
            latencyMs: res.latencyMs,
            ...(res.decision ? { decision: res.decision } : {}),
            redactionTypes: res.redactionTypes,
            ...(res.redactionMs !== undefined ? { redactionMs: res.redactionMs } : {}),
            ...(res.apiLatencyMs !== undefined ? { apiLatencyMs: res.apiLatencyMs } : {}),
            ...(res.skippedSystemOne ? { skippedSystemOne: res.skippedSystemOne } : {}),
            ...(res.skipReason ? { skipReason: res.skipReason } : {}),
            ...(res.error ? { error: res.error } : {}),
          },
        }));
      })
      .catch((err) => {
        setTest((prev) => ({ ...prev, busy: false, error: errorMessage(err) }));
      });
  };

  if (!settings) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5">
        {resource.error ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-xs text-danger">
              {resource.error}
            </p>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={resource.loading}
              onClick={() => void resource.reload()}
            >
              {t('common.action.retry')}
            </Button>
          </div>
        ) : (
          <Skeleton className="h-44 w-full" />
        )}
      </section>
    );
  }

  return (
    <SystemOnePanelView
      settings={settings}
      draft={draft}
      fieldErrors={fieldErrors}
      globalProxyUrl={globalProxyUrl}
      dirty={dirty}
      saving={saveForm.submitting}
      clearingKey={clearingKey}
      probing={probing}
      refreshing={resource.loading}
      saveError={saveForm.error}
      probeResult={probeResult}
      test={test}
      onChange={(patch) => {
        setDraft((prev) => ({ ...prev, ...patch }));
        saveForm.setError(null);
      }}
      onRefresh={() => void resource.reload()}
      onSave={() => void saveForm.submit()}
      onClearApiKey={handleClearApiKey}
      onProbe={handleProbe}
      onTestChange={(patch) => setTest((prev) => ({ ...prev, ...patch }))}
      onRunTest={handleRunTest}
    />
  );
}
