import { useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  FormField,
  Input,
  SecretInput,
  Select,
  Skeleton,
  Switch,
  Textarea,
  useI18n,
  useToast,
} from '@mg/ui';
import {
  SYSTEM_ONE_LIMITS,
  isLocalSystemOneUrl,
  type SystemOneProbeResult,
  type SystemOneSettingsView,
  type SystemOneTestRequest,
  type SystemOneTestResult,
} from '@mg/shared/contracts';
import { Activity, CheckCircle2, RefreshCw, ShieldCheck, Trash2, Zap } from 'lucide-react';
import { hubApi } from '../../api';
import { ProxyFields } from '../../shared/ProxyFields';
import {
  FAST_PATH_REASON_LABEL_KEYS,
  SYSTEM_ONE_KIND_LABEL_KEYS,
  SYSTEM_ONE_TEST_SOURCES,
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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Keeps password managers (Bitwarden, 1Password, LastPass) from treating API config fields as login credentials. */
const PASSWORD_MANAGER_IGNORE = {
  autoComplete: 'off',
  'data-bwignore': 'true',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-form-type': 'other',
} as const;

export interface SystemOneTestState {
  sourceType: SystemOneTestRequest['sourceType'];
  title: string;
  content: string;
  busy: boolean;
  result: SystemOneTestResult | null;
  error: string | null;
}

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
  const anyActive = draft.localFastPathEnabled || draft.enabled;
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
              <Badge tone={anyActive ? 'success' : 'neutral'} dot>
                {t(anyActive ? 'hub.ai.fastPath.badgeActive' : 'hub.ai.fastPath.badgeOff')}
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
          <div className="rounded-md border border-border bg-subtle/35 p-2.5">
            <Switch
              checked={draft.localFastPathEnabled}
              disabled={busy}
              onCheckedChange={(localFastPathEnabled) => onChange({ localFastPathEnabled })}
              label={t('hub.ai.fastPath.localTitle')}
              description={t('hub.ai.fastPath.localHint')}
            />
          </div>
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
          <Switch
            checked={draft.routeSecurityAlerts}
            disabled={busy}
            onCheckedChange={(routeSecurityAlerts) => onChange({ routeSecurityAlerts })}
            label={t('hub.ai.fastPath.field.routeSecurityAlerts')}
            description={t('hub.ai.fastPath.field.routeSecurityAlertsHint')}
          />
          <ProxyFields
            mode={draft.proxyMode}
            url={draft.proxyUrl}
            globalUrl={globalProxyUrl}
            fieldId="systemone-proxy-url"
            onModeChange={(proxyMode) =>
              onChange({ proxyMode, ...(proxyMode !== 'custom' ? { proxyUrl: '' } : {}) })
            }
            onUrlChange={(_proxyUrl) => onChange({ proxyUrl: _proxyUrl })}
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
                  test.result.skipReason === 'untested'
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
    </div>
  );
}

export function SystemOnePanel() {
  const { t } = useI18n();
  const toast = useToast();
  const [settings, setSettings] = useState<SystemOneSettingsView | null>(null);
  const [draft, setDraft] = useState<SystemOneDraft>(() => toSystemOneDraft(null));
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [clearingKey, setClearingKey] = useState(false);
  const [probing, setProbing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<SystemOneProbeResult | null>(null);
  const [test, setTest] = useState<SystemOneTestState>({
    sourceType: 'email',
    title: '',
    content: '',
    busy: false,
    result: null,
    error: null,
  });

  const load = () => {
    setLoading(true);
    setLoadError(null);
    void Promise.all([hubApi.getSystemOne(), hubApi.getSettings().catch(() => null)])
      .then(([res, hubSettings]) => {
        setSettings(res.settings);
        setDraft(toSystemOneDraft(res.settings));
        setGlobalProxyUrl(hubSettings?.defaultProxyUrl ?? null);
      })
      .catch((err) => {
        setLoadError(t('hub.ai.fastPath.loadFailed', { message: errorMessage(err) }));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let active = true;
    void Promise.all([hubApi.getSystemOne(), hubApi.getSettings().catch(() => null)])
      .then(([res, hubSettings]) => {
        if (!active) return;
        setSettings(res.settings);
        setDraft(toSystemOneDraft(res.settings));
        setGlobalProxyUrl(hubSettings?.defaultProxyUrl ?? null);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(t('hub.ai.fastPath.loadFailed', { message: errorMessage(err) }));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const fieldErrors = useMemo(() => validateSystemOneDraft(draft), [draft]);
  const dirty = useMemo(() => isSystemOneDirty(draft, settings), [draft, settings]);

  const handleSave = () => {
    if (saving || Object.keys(fieldErrors).length > 0) return;
    setSaving(true);
    setSaveError(null);
    void hubApi
      .updateSystemOne(toSystemOnePayload(draft))
      .then((res) => {
        setSettings(res.settings);
        setDraft(toSystemOneDraft(res.settings));
        toast.notify({ tone: 'success', title: t('hub.ai.fastPath.savedToast') });
      })
      .catch((err) => {
        setSaveError(t('hub.ai.fastPath.saveFailed', { message: errorMessage(err) }));
      })
      .finally(() => setSaving(false));
  };

  const handleClearApiKey = () => {
    if (clearingKey) return;
    setClearingKey(true);
    setSaveError(null);
    void hubApi
      .updateSystemOne({ clearApiKey: true })
      .then((res) => {
        setSettings(res.settings);
        setDraft((prev) => ({ ...prev, apiKey: '' }));
        toast.notify({ tone: 'success', title: t('hub.ai.fastPath.apiKeyCleared') });
      })
      .catch((err) => {
        setSaveError(t('hub.ai.fastPath.saveFailed', { message: errorMessage(err) }));
      })
      .finally(() => setClearingKey(false));
  };

  const handleProbe = () => {
    if (probing) return;
    setProbing(true);
    setProbeResult(null);
    void hubApi
      .probeSystemOne(toSystemOneProbePayload(draft))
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
    void hubApi
      .testSystemOne({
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
        {loadError ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-xs text-danger">
              {loadError}
            </p>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={loading}
              onClick={load}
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
      saving={saving}
      clearingKey={clearingKey}
      probing={probing}
      refreshing={loading}
      saveError={saveError}
      probeResult={probeResult}
      test={test}
      onChange={(patch) => {
        setDraft((prev) => ({ ...prev, ...patch }));
        setSaveError(null);
      }}
      onRefresh={load}
      onSave={handleSave}
      onClearApiKey={handleClearApiKey}
      onProbe={handleProbe}
      onTestChange={(patch) => setTest((prev) => ({ ...prev, ...patch }))}
      onRunTest={handleRunTest}
    />
  );
}
