import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import type { PushProviderType } from '@mg/shared/contracts';
import {
  Button,
  Drawer,
  FormField,
  Input,
  RadioGroup,
  SecretInput,
  Select,
  StickyFormActions,
  Switch,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
} from '@mg/ui';
import { PROVIDER_ACCOUNT_DEFAULTS, RECORD_DEFAULTS } from '../../../defaults';
import { gatewayApi, type ProviderAccount, type ProviderProxyMode } from '../api';
import {
  buildProviderProxyPayload,
  isValidProviderProxyUrl,
  providerProxyModeOf,
  redactProxyUrlCredentials,
} from '../proxy';

export interface ProviderAccountDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAccount: ProviderAccount | null;
  defaultType: PushProviderType;
  globalProxyUrl: string | null;
  onSaved: () => Promise<void>;
}

export function ProviderAccountDrawer({
  open,
  onOpenChange,
  editingAccount,
  defaultType,
  globalProxyUrl,
  onSaved,
}: ProviderAccountDrawerProps) {
  const { t } = useI18n();
  const [formType, setFormType] = useState<PushProviderType>(defaultType);
  const [formName, setFormName] = useState('');
  const [formAppId, setFormAppId] = useState('');
  const [formAppSecret, setFormAppSecret] = useState('');
  const [formSandbox, setFormSandbox] = useState(false);
  const [formBotToken, setFormBotToken] = useState('');
  const [formApiBaseUrl, setFormApiBaseUrl] = useState('');
  const [formProxyMode, setFormProxyMode] = useState<ProviderProxyMode>(
    PROVIDER_ACCOUNT_DEFAULTS.proxyMode,
  );
  const [formProxyUrl, setFormProxyUrl] = useState('');
  const [formEnabled, setFormEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = editingAccount
    ? `gateway:provider-account:${editingAccount.id}`
    : 'gateway:provider-account:new';
  const baseline = useMemo(() => {
    if (editingAccount) {
      return {
        type: editingAccount.providerType,
        name: editingAccount.name,
        appId: typeof editingAccount.config.appId === 'string' ? editingAccount.config.appId : '',
        appSecret: '',
        sandbox: Boolean(editingAccount.config.sandbox),
        botToken: '',
        apiBaseUrl:
          typeof editingAccount.config.apiBaseUrl === 'string'
            ? editingAccount.config.apiBaseUrl
            : '',
        proxyMode: providerProxyModeOf(editingAccount),
        proxyUrl: editingAccount.proxyUrl ?? '',
        enabled: editingAccount.enabled,
      };
    }
    return {
      type: defaultType,
      name: '',
      appId: '',
      appSecret: '',
      sandbox: false,
      botToken: '',
      apiBaseUrl: '',
      proxyMode: PROVIDER_ACCOUNT_DEFAULTS.proxyMode,
      proxyUrl: '',
      enabled: RECORD_DEFAULTS.enabled,
    };
  }, [editingAccount, defaultType]);
  const value = useMemo(
    () => ({
      type: formType,
      name: formName,
      appId: formAppId,
      appSecret: formAppSecret,
      sandbox: formSandbox,
      botToken: formBotToken,
      apiBaseUrl: formApiBaseUrl,
      proxyMode: formProxyMode,
      proxyUrl: formProxyUrl,
      enabled: formEnabled,
    }),
    [
      formType,
      formName,
      formAppId,
      formAppSecret,
      formSandbox,
      formBotToken,
      formApiBaseUrl,
      formProxyMode,
      formProxyUrl,
      formEnabled,
    ],
  );
  const formDraft = useDrawerDraft({ key: draftKey, baseline, value, enabled: open });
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
    const restored = formDraft.restoredValue;
    setFormType(restored?.type ?? formDraft.baselineValue.type);
    setFormName(restored?.name ?? formDraft.baselineValue.name);
    setFormAppId(restored?.appId ?? formDraft.baselineValue.appId);
    setFormAppSecret(restored?.appSecret ?? formDraft.baselineValue.appSecret);
    setFormSandbox(restored?.sandbox ?? formDraft.baselineValue.sandbox);
    setFormBotToken(restored?.botToken ?? formDraft.baselineValue.botToken);
    setFormApiBaseUrl(restored?.apiBaseUrl ?? formDraft.baselineValue.apiBaseUrl);
    setFormProxyMode(restored?.proxyMode ?? formDraft.baselineValue.proxyMode);
    setFormProxyUrl(restored?.proxyUrl ?? formDraft.baselineValue.proxyUrl);
    setFormEnabled(restored?.enabled ?? formDraft.baselineValue.enabled);
    setFormError(null);
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue]);

  const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    setFormError(null);
    if (!formName.trim()) {
      if (!focusDrawerField(formRef.current, 'provider-account-name')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    if (formType === 'qq_official' && !formAppId.trim()) {
      if (!focusDrawerField(formRef.current, 'provider-account-app-id')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    if (!editingAccount && formType === 'qq_official' && !formAppSecret.trim()) {
      if (!focusDrawerField(formRef.current, 'provider-account-app-secret')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    if (!editingAccount && formType === 'telegram' && !formBotToken.trim()) {
      if (!focusDrawerField(formRef.current, 'provider-account-bot-token')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    if (formProxyMode === 'custom' && !isValidProviderProxyUrl(formProxyUrl)) {
      setFormError(t('gateway.providers.proxyUrlInvalid'));
      if (!focusDrawerField(formRef.current, 'provider-account-proxy-url')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    setSaving(true);
    try {
      const config: Record<string, unknown> =
        formType === 'qq_official'
          ? {
              appId: formAppId.trim(),
              sandbox: formSandbox,
              ...(formApiBaseUrl.trim() ? { apiBaseUrl: formApiBaseUrl.trim() } : {}),
            }
          : {
              ...(formApiBaseUrl.trim() ? { apiBaseUrl: formApiBaseUrl.trim() } : {}),
            };
      const secret: Record<string, unknown> =
        formType === 'qq_official'
          ? { appSecret: formAppSecret.trim() }
          : { botToken: formBotToken.trim() };
      const proxy = buildProviderProxyPayload(formProxyMode, formProxyUrl);

      if (editingAccount) {
        await gatewayApi.updateProvider(editingAccount.id, {
          name: formName.trim(),
          enabled: formEnabled,
          config,
          secret,
          ...proxy,
        });
      } else {
        await gatewayApi.createProvider({
          providerType: formType,
          name: formName.trim(),
          enabled: formEnabled,
          config,
          secret,
          ...proxy,
        });
      }

      await onSaved();
      formDraft.markSaved();
      onOpenChange(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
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
      title={
        editingAccount ? t('gateway.providers.editAccount') : t('gateway.providers.addAccount')
      }
    >
      <form
        ref={formRef}
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-3.5"
      >
        {!editingAccount ? (
          <FormField
            label={t('gateway.providers.field.type')}
            htmlFor="provider-account-type"
            required
          >
            {({ id }) => (
              <Select<PushProviderType>
                id={id}
                value={formType}
                onValueChange={setFormType}
                options={[
                  { value: 'qq_official', label: t('gateway.providers.type.qq_official') },
                  { value: 'telegram', label: t('gateway.providers.type.telegram') },
                ]}
              />
            )}
          </FormField>
        ) : null}

        <FormField
          label={t('gateway.providers.field.name')}
          htmlFor="provider-account-name"
          required
        >
          {({ id }) => (
            <Input
              id={id}
              required
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder={t('gateway.providers.field.namePlaceholder')}
            />
          )}
        </FormField>

        {formType === 'qq_official' ? (
          <>
            <FormField
              label={t('gateway.providers.field.appId')}
              htmlFor="provider-account-app-id"
              required
            >
              {({ id }) => (
                <Input
                  id={id}
                  required
                  mono
                  value={formAppId}
                  onChange={(e) => setFormAppId(e.target.value)}
                  placeholder={t('gateway.providers.field.appIdPlaceholder')}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              )}
            </FormField>
            <FormField
              label={t('gateway.providers.field.appSecret')}
              htmlFor="provider-account-app-secret"
              required={!editingAccount}
            >
              {({ id }) => (
                <SecretInput
                  id={id}
                  required={!editingAccount}
                  preserveExisting={Boolean(editingAccount)}
                  value={formAppSecret}
                  onChange={(e) => setFormAppSecret(e.target.value)}
                  placeholder={
                    editingAccount ? undefined : t('gateway.providers.field.appSecretPlaceholder')
                  }
                />
              )}
            </FormField>
            <Switch
              checked={formSandbox}
              onCheckedChange={setFormSandbox}
              label={t('gateway.providers.field.sandbox')}
            />
          </>
        ) : (
          <FormField
            label={t('gateway.providers.field.botToken')}
            htmlFor="provider-account-bot-token"
            required={!editingAccount}
          >
            {({ id }) => (
              <SecretInput
                id={id}
                required={!editingAccount}
                preserveExisting={Boolean(editingAccount)}
                value={formBotToken}
                onChange={(e) => setFormBotToken(e.target.value)}
                placeholder={
                  editingAccount ? undefined : t('gateway.providers.field.botTokenPlaceholder')
                }
              />
            )}
          </FormField>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-fg">
            {t('gateway.providers.field.proxyMode')}
          </span>
          <RadioGroup<ProviderProxyMode>
            value={formProxyMode}
            aria-label={t('gateway.providers.field.proxyMode')}
            options={[
              {
                value: 'inherit',
                label: t('gateway.providers.proxyInherit'),
                description: t('gateway.providers.proxyInheritHint', {
                  proxy: globalProxyUrl
                    ? redactProxyUrlCredentials(globalProxyUrl)
                    : t('gateway.providers.proxyNone'),
                }),
              },
              {
                value: 'direct',
                label: t('gateway.providers.proxyDirect'),
                description: t('gateway.providers.proxyDirectHint'),
              },
              {
                value: 'custom',
                label: t('gateway.providers.proxyCustom'),
                description: t('gateway.providers.proxyCustomHint'),
              },
            ]}
            onValueChange={setFormProxyMode}
          />
          {formProxyMode === 'custom' ? (
            <FormField
              label={t('gateway.providers.field.proxyUrl')}
              htmlFor="provider-account-proxy-url"
              required
            >
              {({ id }) => (
                <Input
                  id={id}
                  type="url"
                  mono
                  required
                  value={formProxyUrl}
                  onChange={(e) => setFormProxyUrl(e.target.value)}
                  placeholder={t('gateway.providers.field.proxyUrlPlaceholder')}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              )}
            </FormField>
          ) : null}
        </div>

        <FormField label={t('gateway.providers.field.apiBaseUrl')}>
          {({ id }) => (
            <Input
              id={id}
              type="url"
              mono
              value={formApiBaseUrl}
              onChange={(e) => setFormApiBaseUrl(e.target.value)}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </FormField>

        <Switch
          checked={formEnabled}
          onCheckedChange={setFormEnabled}
          label={t('gateway.providers.field.enabled')}
        />

        {formError ? (
          <p role="alert" className="text-xs text-danger">
            {formError}
          </p>
        ) : null}

        <StickyFormActions>
          <Button variant="outline" onClick={close} disabled={saving}>
            {t('common.action.cancel')}
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {t('common.action.save')}
          </Button>
        </StickyFormActions>
      </form>
    </Drawer>
  );
}
