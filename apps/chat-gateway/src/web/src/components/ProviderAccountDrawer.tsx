import { useEffect, useState, type SubmitEvent } from 'react';
import type { PushProviderType } from '@mg/shared/contracts';
import {
  Button,
  Drawer,
  FormField,
  Input,
  SecretInput,
  Select,
  StickyFormActions,
  Switch,
  useI18n,
} from '@mg/ui';
import { gatewayApi, type ProviderAccount } from '../api';

export interface ProviderAccountDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAccount: ProviderAccount | null;
  defaultType: PushProviderType;
  onSaved: () => Promise<void>;
}

export function ProviderAccountDrawer({
  open,
  onOpenChange,
  editingAccount,
  defaultType,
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
  const [formProxyUrl, setFormProxyUrl] = useState('');
  const [formEnabled, setFormEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (editingAccount) {
        setFormType(editingAccount.providerType);
        setFormName(editingAccount.name);
        setFormAppId(
          typeof editingAccount.config.appId === 'string' ? editingAccount.config.appId : '',
        );
        setFormAppSecret('');
        setFormSandbox(Boolean(editingAccount.config.sandbox));
        setFormBotToken('');
        setFormApiBaseUrl(
          typeof editingAccount.config.apiBaseUrl === 'string'
            ? editingAccount.config.apiBaseUrl
            : '',
        );
        setFormProxyUrl(editingAccount.proxyUrl ?? '');
        setFormEnabled(editingAccount.enabled);
      } else {
        setFormType(defaultType);
        setFormName('');
        setFormAppId('');
        setFormAppSecret('');
        setFormSandbox(false);
        setFormBotToken('');
        setFormApiBaseUrl('');
        setFormProxyUrl('');
        setFormEnabled(true);
      }
      setFormError(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, editingAccount, defaultType]);

  const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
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
      const proxyUrl = formProxyUrl.trim() || null;

      if (editingAccount) {
        await gatewayApi.updateProvider(editingAccount.id, {
          name: formName.trim(),
          enabled: formEnabled,
          config,
          secret,
          proxyUrl,
        });
      } else {
        await gatewayApi.createProvider({
          providerType: formType,
          name: formName.trim(),
          enabled: formEnabled,
          config,
          secret,
          proxyUrl,
        });
      }

      await onSaved();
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
      onOpenChange={onOpenChange}
      title={
        editingAccount ? t('gateway.providers.editAccount') : t('gateway.providers.addAccount')
      }
    >
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-3.5"
      >
        {!editingAccount ? (
          <FormField label={t('gateway.providers.field.type')} required>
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

        <FormField label={t('gateway.providers.field.name')} required>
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
            <FormField label={t('gateway.providers.field.appId')} required>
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
            <FormField label={t('gateway.providers.field.appSecret')} required={!editingAccount}>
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
          <FormField label={t('gateway.providers.field.botToken')} required={!editingAccount}>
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

        <FormField label={t('gateway.providers.field.proxyUrl')}>
          {({ id }) => (
            <Input
              id={id}
              type="url"
              mono
              value={formProxyUrl}
              onChange={(e) => setFormProxyUrl(e.target.value)}
              placeholder={t('gateway.providers.field.proxyUrlPlaceholder')}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </FormField>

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
          <Button variant="outline" onClick={() => onOpenChange(false)}>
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
