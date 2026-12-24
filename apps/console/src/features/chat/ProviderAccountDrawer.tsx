import type { ProviderAccount, ProxyMode, PushProviderType } from '@mg/shared/contracts';
import { normalizeHttpProxyUrl, proxyModeOf as providerProxyModeOf } from '@mg/shared/proxy';
import { api, buildProviderProxyPayload } from '../../api';
import { ProxyFields } from '../../shared/ProxyFields';
import { errorMessage } from '../../shared/error-message';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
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

const PROVIDER_ACCOUNT_FORM_ID = 'provider-account-form';

interface ProviderAccountDraft {
  type: PushProviderType;
  name: string;
  appId: string;
  appSecret: string;
  sandbox: boolean;
  botToken: string;
  apiBaseUrl: string;
  proxyMode: ProxyMode;
  proxyUrl: string;
  enabled: boolean;
}

function draftFromAccount(account: ProviderAccount): ProviderAccountDraft {
  return {
    type: account.providerType,
    name: account.name,
    appId: typeof account.config.appId === 'string' ? account.config.appId : '',
    appSecret: '',
    sandbox: Boolean(account.config.sandbox),
    botToken: '',
    apiBaseUrl: typeof account.config.apiBaseUrl === 'string' ? account.config.apiBaseUrl : '',
    proxyMode: providerProxyModeOf(account),
    proxyUrl: account.proxyUrl ?? '',
    enabled: account.enabled,
  };
}

function emptyDraft(defaultType: PushProviderType): ProviderAccountDraft {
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
}

function buildProviderCredentials(draft: ProviderAccountDraft) {
  const apiBaseUrl = draft.apiBaseUrl.trim();
  const config: Record<string, unknown> =
    draft.type === 'qq_official'
      ? {
          appId: draft.appId.trim(),
          sandbox: draft.sandbox,
          ...(apiBaseUrl ? { apiBaseUrl } : {}),
        }
      : {
          ...(apiBaseUrl ? { apiBaseUrl } : {}),
        };
  const secret: Record<string, unknown> =
    draft.type === 'qq_official'
      ? { appSecret: draft.appSecret.trim() }
      : { botToken: draft.botToken.trim() };
  const proxy = buildProviderProxyPayload(draft.proxyMode, draft.proxyUrl);
  return { config, secret, proxy };
}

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
  const [draft, setDraft] = useState<ProviderAccountDraft>(() => emptyDraft(defaultType));
  const [verifying, setVerifying] = useState(false);
  const verifyInFlightRef = useRef(false);
  const verifySeqRef = useRef(0);
  const mountedRef = useRef(true);
  const [verifyMessage, setVerifyMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      verifySeqRef.current += 1;
    };
  }, []);

  const updateDraft = (patch: Partial<ProviderAccountDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const draftKey = editingAccount
    ? `gateway:provider-account:${editingAccount.id}`
    : 'gateway:provider-account:new';
  const baseline = useMemo(
    () => (editingAccount ? draftFromAccount(editingAccount) : emptyDraft(defaultType)),
    [editingAccount, defaultType],
  );
  const form = useDrawerForm({
    draftKey,
    open,
    isNew: editingAccount === null,
    baseline,
    value: draft,
    onInitialize: (initial) => {
      verifySeqRef.current += 1;
      verifyInFlightRef.current = false;
      setVerifying(false);
      setDraft(initial);
      setVerifyMessage(null);
    },
    onClose: () => onOpenChange(false),
    onSubmit: async () => {
      if (!draft.name.trim()) {
        if (!focusDrawerField(formRef.current, 'provider-account-name')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      if (draft.type === 'qq_official' && !draft.appId.trim()) {
        if (!focusDrawerField(formRef.current, 'provider-account-app-id')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      if (!editingAccount && draft.type === 'qq_official' && !draft.appSecret.trim()) {
        if (!focusDrawerField(formRef.current, 'provider-account-app-secret')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      if (!editingAccount && draft.type === 'telegram' && !draft.botToken.trim()) {
        if (!focusDrawerField(formRef.current, 'provider-account-bot-token')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      if (draft.proxyMode === 'custom' && normalizeHttpProxyUrl(draft.proxyUrl) === null) {
        form.setError(t('gateway.providers.proxyUrlInvalid'));
        if (!focusDrawerField(formRef.current, 'provider-account-proxy-url')) {
          focusFirstInvalid(formRef.current);
        }
        return;
      }
      const { config, secret, proxy } = buildProviderCredentials(draft);

      if (editingAccount) {
        const res = await api.chat.updateProvider(editingAccount.id, {
          name: draft.name.trim(),
          enabled: draft.enabled,
          config,
          secret,
          ...proxy,
        });
        form.markSaved(draftFromAccount(res.account));
      } else {
        await api.chat.createProvider({
          providerType: draft.type,
          name: draft.name.trim(),
          enabled: draft.enabled,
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
    if (draft.type === 'qq_official' && !draft.appId.trim()) {
      focusDrawerField(formRef.current, 'provider-account-app-id');
      return;
    }
    if (draft.proxyMode === 'custom' && normalizeHttpProxyUrl(draft.proxyUrl) === null) {
      setFormError(t('gateway.providers.proxyUrlInvalid'));
      focusDrawerField(formRef.current, 'provider-account-proxy-url');
      return;
    }
    const seq = ++verifySeqRef.current;
    verifyInFlightRef.current = true;
    setVerifying(true);
    try {
      const { config, secret, proxy } = buildProviderCredentials(draft);
      const res = editingAccount
        ? await api.chat.verifySavedProvider(editingAccount.id, { config, secret, ...proxy })
        : await api.chat.verifyProvider({
            providerType: draft.type,
            config,
            secret,
            ...proxy,
          });
      if (!mountedRef.current || seq !== verifySeqRef.current) return;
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
      if (!mountedRef.current || seq !== verifySeqRef.current) return;
      setVerifyMessage({ ok: false, text: errorMessage(err) });
    } finally {
      if (seq === verifySeqRef.current) {
        verifyInFlightRef.current = false;
        if (mountedRef.current) setVerifying(false);
      }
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
                value={draft.type}
                onValueChange={(type) => updateDraft({ type })}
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
              value={draft.name}
              onChange={(e) => updateDraft({ name: e.target.value })}
              placeholder={t('gateway.providers.field.namePlaceholder')}
            />
          )}
        </FormField>

        {draft.type === 'qq_official' ? (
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
                  value={draft.appId}
                  onChange={(e) => updateDraft({ appId: e.target.value })}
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
                  value={draft.appSecret}
                  onChange={(e) => updateDraft({ appSecret: e.target.value })}
                  placeholder={
                    editingAccount ? undefined : t('gateway.providers.field.appSecretPlaceholder')
                  }
                />
              )}
            </FormField>
            <Switch
              checked={draft.sandbox}
              onCheckedChange={(sandbox) => updateDraft({ sandbox })}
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
                value={draft.botToken}
                onChange={(e) => updateDraft({ botToken: e.target.value })}
                placeholder={
                  editingAccount ? undefined : t('gateway.providers.field.botTokenPlaceholder')
                }
              />
            )}
          </FormField>
        )}

        <ProxyFields
          mode={draft.proxyMode}
          url={draft.proxyUrl}
          onModeChange={(proxyMode) => updateDraft({ proxyMode })}
          onUrlChange={(proxyUrl) => updateDraft({ proxyUrl })}
          globalUrl={globalProxyUrl}
          fieldId="provider-account-proxy-url"
        />

        <FormField label={t('gateway.providers.field.apiBaseUrl')}>
          {({ id }) => (
            <Input
              id={id}
              type="url"
              mono
              value={draft.apiBaseUrl}
              onChange={(e) => updateDraft({ apiBaseUrl: e.target.value })}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </FormField>

        <Switch
          checked={draft.enabled}
          onCheckedChange={(enabled) => updateDraft({ enabled })}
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
