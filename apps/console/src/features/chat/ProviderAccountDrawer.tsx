import { ProxyFields } from '../../shared/ProxyFields';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import type { PushProviderType } from '@mg/shared/contracts';
import {
  Button,
  Drawer,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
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
import { hubApi } from '../../api';
import { gatewayApi, type ProviderAccount, type ProviderProxyMode } from '../../api/chat';
import {
  buildProviderProxyPayload,
  isValidProviderProxyUrl,
  providerProxyModeOf,
} from '../../api/chat';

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
  const [formProxyMode, setFormProxyMode] = useState<ProviderProxyMode>('inherit');
  const [formProxyUrl, setFormProxyUrl] = useState('');
  const [formEnabled, setFormEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<{ ok: boolean; text: string } | null>(null);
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
      proxyMode: 'inherit',
      proxyUrl: '',
      enabled: true,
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
    setFormProxyMode(
      (restored?.proxyMode ?? formDraft.baselineValue.proxyMode) as ProviderProxyMode,
    );
    setFormProxyUrl(restored?.proxyUrl ?? formDraft.baselineValue.proxyUrl);
    setFormEnabled(restored?.enabled ?? formDraft.baselineValue.enabled);
    setFormError(null);
    setVerifyMessage(null);
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue]);

  const handleVerifyBeforeSave = async () => {
    if (verifying || saving) return;
    setFormError(null);
    setVerifyMessage(null);
    if (formType === 'qq_official' && !formAppId.trim()) {
      focusDrawerField(formRef.current, 'provider-account-app-id');
      return;
    }
    if (formProxyMode === 'custom' && !isValidProviderProxyUrl(formProxyUrl)) {
      setFormError(t('gateway.providers.proxyUrlInvalid'));
      focusDrawerField(formRef.current, 'provider-account-proxy-url');
      return;
    }
    setVerifying(true);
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
      const res = editingAccount
        ? await gatewayApi.verifySavedProvider(editingAccount.id, { config, secret, ...proxy })
        : await hubApi.verifyGatewayProvider({
            providerType: formType,
            config,
            secret,
            ...proxy,
          });
      if (res.ok && res.result) {
        const identity = res.result.identity as {
          id?: string;
          name?: string;
          username?: string;
          tokenExpiresInSec?: number;
        };
        const detail =
          res.result.providerType === 'qq_official'
            ? t('gateway.providers.verifyIdentityQq', {
                id: identity.id ?? '—',
                ttl: identity.tokenExpiresInSec ?? 0,
              })
            : t('gateway.providers.verifyIdentityTg', {
                name: identity.name ?? 'Bot',
                username: identity.username ?? 'unknown',
                id: identity.id ?? '—',
              });
        setVerifyMessage({
          ok: true,
          text: `${t('gateway.providers.verifySuccess', { latencyMs: res.result.latencyMs })} · ${detail}`,
        });
      } else {
        const diagnosticTitle =
          'diagnostic' in res &&
          res.diagnostic &&
          typeof res.diagnostic === 'object' &&
          'title' in res.diagnostic &&
          typeof res.diagnostic.title === 'string'
            ? res.diagnostic.title
            : undefined;
        setVerifyMessage({
          ok: false,
          text:
            res.error ??
            diagnosticTitle ??
            t('gateway.error.requestFailed', { message: 'verification failed' }),
        });
      }
    } catch (err) {
      setVerifyMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setVerifying(false);
    }
  };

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
        {...PASSWORD_MANAGER_IGNORE}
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
              {...PASSWORD_MANAGER_IGNORE}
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
                  inputMode="numeric"
                  {...PASSWORD_MANAGER_IGNORE}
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

        <ProxyFields
          mode={formProxyMode}
          url={formProxyUrl}
          onModeChange={setFormProxyMode}
          onUrlChange={setFormProxyUrl}
          globalUrl={globalProxyUrl}
          fieldId="provider-account-proxy-url"
        />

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

        {verifyMessage ? (
          <p
            role="status"
            className={verifyMessage.ok ? 'text-xs text-success' : 'text-xs text-danger'}
          >
            {verifyMessage.text}
          </p>
        ) : null}

        {formError ? (
          <p role="alert" className="text-xs text-danger">
            {formError}
          </p>
        ) : null}

        <StickyFormActions>
          <Button
            type="button"
            variant="outline"
            loading={verifying}
            disabled={saving}
            onClick={() => {
              void handleVerifyBeforeSave();
            }}
          >
            {t('gateway.providers.action.verify')}
          </Button>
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
