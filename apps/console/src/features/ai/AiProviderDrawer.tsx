import {
  AI_LIMITS,
  AI_RESPONSE_LANGUAGE_PRESETS,
  PROXY_UNAVAILABLE_CODE,
} from '@mg/shared/contracts';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  Drawer,
  FormField,
  Input,
  SecretInput,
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
import {
  LANGUAGE_LABEL_KEYS,
  canFetchProviderModels,
  toProviderDraft,
  toProviderPayload,
  validateProviderDraft,
  type LanguageChoice,
  type ProviderDraft,
} from './ai-provider-model';
import { hubApi, type AiProviderAdmin } from '../../api';
import { ProxyFields } from '../../shared/ProxyFields';

/** Field ids the drawer focuses when validation fails. */
const FIELD_IDS = {
  name: 'ai-provider-name',
  baseUrl: 'ai-provider-base-url',
  apiKey: 'ai-provider-api-key',
  model: 'ai-provider-model',
  language: 'ai-provider-language-custom',
  timeout: 'ai-provider-timeout',
  priority: 'ai-provider-priority',
  proxy: 'ai-provider-proxy-url',
} as const;

export interface AiProviderDrawerProps {
  open: boolean;
  provider: AiProviderAdmin | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (provider: AiProviderAdmin) => void;
}

export function AiProviderDrawer({ open, provider, onOpenChange, onSaved }: AiProviderDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<ProviderDraft>(() => toProviderDraft(provider));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = provider ? `hub:ai-provider:${provider.id}` : 'hub:ai-provider:new';
  const baseline = useMemo(() => toProviderDraft(provider), [provider]);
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

  useEffect(() => {
    if (!open) return;
    let active = true;
    hubApi
      .getSettings()
      .then((settings) => {
        if (active) setGlobalProxyUrl(settings.defaultProxyUrl);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [open]);

  const patch = (next: Partial<ProviderDraft>) => setDraft((prev) => ({ ...prev, ...next }));
  const canFetchModels = canFetchProviderModels(draft, provider);

  const fetchModels = async () => {
    if (!canFetchModels) return;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const apiKey = draft.apiKey.trim();
      const result = await hubApi.listAiModels({
        baseUrl: draft.baseUrl.trim(),
        ...(provider ? { providerId: provider.id } : {}),
        ...(apiKey ? { apiKey } : {}),
        proxyMode: draft.proxyMode,
        proxyUrl: draft.proxyMode === 'custom' ? draft.proxyUrl.trim() : null,
      });
      if (!result.ok) {
        const message =
          result.code === PROXY_UNAVAILABLE_CODE
            ? t('hub.ai.proxyUnavailable')
            : (result.error ?? result.status ?? '');
        setModelsError(t('hub.ai.fetchModelsFailed', { message }));
        return;
      }
      setModels(result.models);
      if (result.models.length === 0) {
        setModelsError(t('hub.ai.modelsEmpty'));
      } else if (!draft.model && result.models[0]) {
        patch({ model: result.models[0] });
      }
    } catch (err) {
      setModelsError(
        t('hub.ai.fetchModelsFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setModelsLoading(false);
    }
  };

  const fail = (message: string, fieldId: string) => {
    setError(message);
    if (!focusDrawerField(formRef.current, fieldId)) focusFirstInvalid(formRef.current);
  };

  const handleSave = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setError(null);
    const invalid = validateProviderDraft(draft, { isNew: provider === null });
    if (invalid) {
      const message =
        invalid.errorKey === 'hub.ai.error.timeoutRange'
          ? t(invalid.errorKey, {
              min: AI_LIMITS.minTimeoutMs / 1000,
              max: AI_LIMITS.maxTimeoutMs / 1000,
            })
          : t(invalid.errorKey);
      fail(message, FIELD_IDS[invalid.field]);
      return;
    }

    setSaving(true);
    try {
      const payload = toProviderPayload(draft);
      const saved = provider
        ? await hubApi.updateAiProvider(provider.id, payload)
        : await hubApi.createAiProvider({ ...payload, apiKey: draft.apiKey.trim() });
      toast.notify({ tone: 'success', title: t('hub.ai.savedToast') });
      formDraft.markSaved();
      onSaved(saved.provider);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const modelValues =
    draft.model && !models.includes(draft.model) ? [draft.model, ...models] : models;
  const modelOptions = modelValues.map((value) => ({ value, label: value }));
  const languageOptions: { value: LanguageChoice; label: string }[] = [
    ...AI_RESPONSE_LANGUAGE_PRESETS.map((value) => ({
      value,
      label: t(LANGUAGE_LABEL_KEYS[value]),
    })),
    { value: 'custom', label: t('hub.ai.language.custom') },
  ];

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={saving}
      title={provider ? t('hub.ai.editProvider') : t('hub.ai.add')}
    >
      <form
        ref={formRef}
        className="flex flex-col gap-3.5"
        onSubmit={(event) => {
          void handleSave(event);
        }}
      >
        <FormField label={t('hub.ai.field.name')} htmlFor="ai-provider-name" required>
          {({ id }) => (
            <Input
              id={id}
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
              placeholder={t('hub.ai.field.namePlaceholder')}
            />
          )}
        </FormField>
        <FormField
          label={t('hub.ai.field.baseUrl')}
          htmlFor="ai-provider-base-url"
          hint={t('hub.ai.field.baseUrlHint')}
          required
        >
          {({ id }) => (
            <Input
              id={id}
              value={draft.baseUrl}
              onChange={(event) => patch({ baseUrl: event.target.value })}
              className="font-mono"
            />
          )}
        </FormField>
        <FormField
          label={t('hub.ai.field.apiKey')}
          htmlFor="ai-provider-api-key"
          hint={provider ? t('hub.ai.field.apiKeyEditHint') : t('hub.ai.field.apiKeyHint')}
          required={!provider}
        >
          {({ id }) => (
            <SecretInput
              id={id}
              value={draft.apiKey}
              onChange={(event) => patch({ apiKey: event.target.value })}
            />
          )}
        </FormField>
        <FormField
          label={t('hub.ai.field.model')}
          htmlFor="ai-provider-model"
          hint={models.length === 0 && !modelsError ? t('hub.ai.field.modelHint') : undefined}
          required
        >
          {({ id }) => (
            <div className="flex items-center gap-2">
              <Select
                id={id}
                value={draft.model || null}
                options={modelOptions}
                placeholder={t('hub.ai.field.modelPlaceholder')}
                onValueChange={(value) => patch({ model: value })}
                loading={modelsLoading}
                disabled={modelsLoading}
                className="flex-1"
              />
              <Button
                type="button"
                variant="outline"
                loading={modelsLoading}
                disabled={!canFetchModels || modelsLoading}
                onClick={() => {
                  void fetchModels();
                }}
              >
                {modelsLoading ? t('hub.ai.fetchingModels') : t('hub.ai.fetchModels')}
              </Button>
            </div>
          )}
        </FormField>
        {modelsError ? (
          <p role="alert" className="text-xs text-danger">
            {modelsError}
          </p>
        ) : null}
        <FormField label={t('hub.ai.field.responseLanguage')} htmlFor="ai-provider-language">
          {({ id }) => (
            <Select<LanguageChoice>
              id={id}
              value={draft.responseLanguageChoice}
              options={languageOptions}
              onValueChange={(value) => patch({ responseLanguageChoice: value })}
            />
          )}
        </FormField>
        {draft.responseLanguageChoice === 'custom' ? (
          <FormField
            label={t('hub.ai.field.responseLanguageCustom')}
            htmlFor="ai-provider-language-custom"
            hint={t('hub.ai.field.responseLanguageCustomHint')}
          >
            {({ id }) => (
              <Textarea
                id={id}
                rows={2}
                value={draft.responseLanguageCustom}
                onChange={(event) => patch({ responseLanguageCustom: event.target.value })}
                placeholder={t('hub.ai.field.responseLanguageCustomPlaceholder')}
              />
            )}
          </FormField>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('hub.ai.field.priority')} htmlFor="ai-provider-priority">
            {({ id }) => (
              <Input
                id={id}
                value={draft.priority}
                inputMode="numeric"
                onChange={(event) => patch({ priority: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>

          <FormField label={t('hub.ai.field.timeout')} htmlFor="ai-provider-timeout">
            {({ id }) => (
              <Input
                id={id}
                value={draft.timeoutSeconds}
                inputMode="decimal"
                onChange={(event) => patch({ timeoutSeconds: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
        </div>
        <ProxyFields
          mode={draft.proxyMode}
          url={draft.proxyUrl}
          onModeChange={(mode) => patch({ proxyMode: mode })}
          onUrlChange={(url) => patch({ proxyUrl: url })}
          globalUrl={globalProxyUrl}
          fieldId={FIELD_IDS.proxy}
        />
        <Switch
          checked={draft.enabled}
          onCheckedChange={(checked) => patch({ enabled: checked })}
          label={t('hub.ai.field.enabled')}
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
