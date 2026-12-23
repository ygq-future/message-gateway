import { ProxyFields } from '../../shared/ProxyFields';
import { useMemo, useRef, useState, type SubmitEvent } from 'react';
import type { PushProviderType } from '@mg/shared/contracts';
import {
  Button,
  FormDrawer,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  SecretInput,
  Select,
  Switch,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerForm,
  useI18n,
} from '@mg/ui';
import { hubApi } from '../../api';
import { gatewayApi, type ProviderAccount, type ProviderProxyMode } from '../../api/chat';
import {
  buildProviderProxyPayload,
  isValidProviderProxyUrl,
  providerProxyModeOf,
} from '../../api/chat';

const PROVIDER_ACCOUNT_FORM_ID = 'provider-account-form';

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
  const [verifying, setVerifying] = useState(false);
  const verifyInFlightRef = useRef(false);
  const [verifyMessage, setVerifyMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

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
  const form = useDrawerForm({
    draftKey,
    open,
    isNew: editingAccount === null,
    baseline,
    value,
    onInitialize: (initial) => {
      setFormType(initial.type);
      setFormName(initial.name);
      setFormAppId(initial.appId);
      setFormAppSecret(initial.appSecret);
      setFormSandbox(initial.sandbox);
      setFormBotToken(initial.botToken);
      setFormApiBaseUrl(initial.apiBaseUrl);
      setFormProxyMode(initial.proxyMode as ProviderProxyMode);
      setFormProxyUrl(initial.proxyUrl);
      setFormEnabled(initial.enabled);
      setVerifyMessage(null);
    },
    onClose: () => onOpenChange(false),
    onSubmit: async () => {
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
        form.setError(t('gateway.providers.proxyUrlInvalid'));
        if (!focusDrawerField(formRef.current, 'provider-account-proxy-url')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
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
        const res = await gatewayApi.updateProvider(editingAccount.id, {
          name: formName.trim(),
          enabled: formEnabled,
          config,
          secret,
          ...proxy,
        });
        const acc = res.account;
        form.markSaved({
          type: acc.providerType,
          name: acc.name,
          appId: typeof acc.config.appId === 'string' ? acc.config.appId : '',
          appSecret: '',
          sandbox: Boolean(acc.config.sandbox),
          botToken: '',
          apiBaseUrl: typeof acc.config.apiBaseUrl === 'string' ? acc.config.apiBaseUrl : '',
          proxyMode: providerProxyModeOf(acc),
          proxyUrl: acc.proxyUrl ?? '',
          enabled: acc.enabled,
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
        form.markSaved();
      }
      await onSaved();
      onOpenChange(false);
    },
  });
  const saving = form.submitting;
  const setFormError = form.setError;

  const handleVerifyBeforeSave = async () => {
    if (verifyInFlightRef.current || form.isInFlight()) return;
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
    verifyInFlightRef.current = true;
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
      verifyInFlightRef.current = false;
      setVerifying(false);
    }
  };

  const handleSubmit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void form.submit();
  };

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={form.close}
      formId={PROVIDER_ACCOUNT_FORM_ID}
      saving={saving}
      submitDisabled={!form.canSubmit}
      error={form.error}
      title={
        editingAccount ? t('gateway.providers.editAccount') : t('gateway.providers.addAccount')
      }
      footerExtra={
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
      }
    >
      <form
        id={PROVIDER_ACCOUNT_FORM_ID}
        ref={formRef}
        {...PASSWORD_MANAGER_IGNORE}
        onSubmit={handleSubmit}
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
      </form>
    </FormDrawer>
  );
}
