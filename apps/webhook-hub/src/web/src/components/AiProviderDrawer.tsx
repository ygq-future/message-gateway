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
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { hubApi, type AiProviderAdmin } from '../api';

interface ProviderDraft {
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: string;
  priority: string;
  enabled: boolean;
}

function toDraft(provider: AiProviderAdmin | null): ProviderDraft {
  return {
    name: provider?.name ?? '',
    baseUrl: provider?.baseUrl ?? 'https://api.openai.com/v1',
    model: provider?.model ?? '',
    apiKey: '',
    timeoutMs: String(provider?.timeoutMs ?? 8000),
    priority: String(provider?.priority ?? 100),
    enabled: provider?.enabled ?? true,
  };
}

export interface AiProviderDrawerProps {
  open: boolean;
  provider: AiProviderAdmin | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (provider: AiProviderAdmin) => void;
}

export function AiProviderDrawer({ open, provider, onOpenChange, onSaved }: AiProviderDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [draft, setDraft] = useState<ProviderDraft>(() => toDraft(provider));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = provider ? `hub:ai-provider:${provider.id}` : 'hub:ai-provider:new';
  const baseline = useMemo(() => toDraft(provider), [provider]);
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

  const patch = (next: Partial<ProviderDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const fetchModels = async () => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      const result = await hubApi.listAiModels({
        baseUrl: draft.baseUrl.trim(),
        ...(provider ? { providerId: provider.id } : {}),
        ...(!provider && draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      });
      if (!result.ok) {
        setModelsError(
          t('hub.ai.fetchModelsFailed', {
            message: result.error ?? result.status ?? '',
          }),
        );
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
    if (!draft.name.trim()) {
      fail(t('hub.ai.error.nameRequired'), 'ai-provider-name');
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(draft.baseUrl.trim())) {
      fail(t('hub.ai.error.baseUrlInvalid'), 'ai-provider-base-url');
      return;
    }
    if (!draft.model.trim()) {
      fail(t('hub.ai.error.modelRequired'), 'ai-provider-model');
      return;
    }
    if (!provider && !draft.apiKey.trim()) {
      fail(t('hub.ai.error.apiKeyRequired'), 'ai-provider-api-key');
      return;
    }
    const timeoutMs = Number(draft.timeoutMs);
    const priority = Number(draft.priority);
    if (!Number.isInteger(timeoutMs)) {
      fail(t('hub.ai.error.number'), 'ai-provider-timeout');
      return;
    }
    if (!Number.isInteger(priority)) {
      fail(t('hub.ai.error.number'), 'ai-provider-priority');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: draft.name.trim(),
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        timeoutMs,
        priority,
        enabled: draft.enabled,
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      };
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

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      dismissible={false}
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
                value={draft.timeoutMs}
                inputMode="numeric"
                onChange={(event) => patch({ timeoutMs: event.target.value })}
                className="font-mono"
              />
            )}
          </FormField>
        </div>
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
