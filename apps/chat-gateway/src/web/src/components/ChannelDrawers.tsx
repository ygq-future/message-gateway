import { useEffect, useState, type SubmitEvent } from 'react';
import {
  Button,
  Drawer,
  FormField,
  Input,
  Select,
  StickyFormActions,
  Switch,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import {
  gatewayApi,
  type ChannelAlias,
  type ChannelBinding,
  type ProviderAccount,
  type ProviderTargetType,
} from '../api';

export interface ChannelAliasDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAlias: ChannelAlias | null;
  onSaved: () => Promise<void>;
}

export function ChannelAliasDrawer({
  open,
  onOpenChange,
  editingAlias,
  onSaved,
}: ChannelAliasDrawerProps) {
  const { t } = useI18n();
  const [aliasSlug, setAliasSlug] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setAliasSlug(editingAlias?.alias ?? '');
      setDisplayName(editingAlias?.displayName ?? '');
      setDescription(editingAlias?.description ?? '');
      setEnabled(editingAlias?.enabled ?? true);
      setError(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, editingAlias]);

  const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = {
        alias: aliasSlug.trim(),
        displayName: displayName.trim(),
        description: description.trim() || null,
        enabled,
      };
      if (editingAlias) {
        await gatewayApi.updateChannel(editingAlias.id, payload);
      } else {
        await gatewayApi.createChannel(payload);
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={editingAlias ? t('gateway.channels.editAlias') : t('gateway.channels.createAlias')}
    >
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-3.5"
      >
        <FormField
          label={t('gateway.channels.field.alias')}
          hint={t('gateway.channels.field.aliasHint')}
          required
        >
          {({ id, describedBy }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              required
              mono
              value={aliasSlug}
              onChange={(e) => setAliasSlug(e.target.value)}
              placeholder={t('gateway.channels.field.aliasPlaceholder')}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </FormField>

        <FormField label={t('gateway.channels.field.displayName')} required>
          {({ id }) => (
            <Input
              id={id}
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={t('gateway.channels.field.displayNamePlaceholder')}
            />
          )}
        </FormField>

        <FormField label={t('gateway.channels.field.description')}>
          {({ id }) => (
            <Input
              id={id}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('gateway.channels.field.descriptionPlaceholder')}
            />
          )}
        </FormField>

        <Switch
          checked={enabled}
          onCheckedChange={setEnabled}
          label={t('gateway.channels.field.enabled')}
        />

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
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

export interface ChannelBindingDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channel: ChannelAlias | null;
  editingBinding: ChannelBinding | null;
  accounts: ProviderAccount[];
  onSaved: () => Promise<void>;
}

export function ChannelBindingDrawer({
  open,
  onOpenChange,
  channel,
  editingBinding,
  accounts,
  onSaved,
}: ChannelBindingDrawerProps) {
  const { t } = useI18n();
  const [accountId, setAccountId] = useState('');
  const [targetType, setTargetType] = useState<ProviderTargetType>('c2c');
  const [targetId, setTargetId] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (editingBinding) {
        setAccountId(editingBinding.providerAccountId);
        setTargetType(editingBinding.targetType);
        setTargetId(editingBinding.targetId);
        setTargetLabel(editingBinding.targetLabel ?? '');
        setEnabled(editingBinding.enabled);
      } else {
        const firstAcc = accounts[0];
        setAccountId(firstAcc?.id ?? '');
        setTargetType(firstAcc?.providerType === 'telegram' ? 'chat' : 'c2c');
        setTargetId('');
        setTargetLabel('');
        setEnabled(true);
      }
      setError(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, editingBinding, accounts]);

  const selectedAccount = accounts.find((a) => a.id === accountId);
  const accountOptions: SelectOption[] = accounts.map((a) => ({
    value: a.id,
    label: `${a.name} (${a.providerType === 'qq_official' ? 'QQ' : 'Telegram'})`,
  }));
  const targetTypeOptions: SelectOption<ProviderTargetType>[] =
    selectedAccount?.providerType === 'telegram'
      ? [{ value: 'chat', label: t('gateway.wizard.targetType.chat') }]
      : [
          { value: 'c2c', label: t('gateway.wizard.targetType.c2c') },
          { value: 'group', label: t('gateway.wizard.targetType.group') },
        ];

  const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!channel) return;
    setError(null);
    setSaving(true);
    try {
      const payload = {
        providerAccountId: accountId,
        targetType,
        targetId: targetId.trim(),
        targetLabel: targetLabel.trim() || null,
        enabled,
      };
      if (editingBinding) {
        await gatewayApi.updateBinding(editingBinding.id, payload);
      } else {
        await gatewayApi.createBinding(channel.id, payload);
      }
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={editingBinding ? t('gateway.channels.editBinding') : t('gateway.channels.addBinding')}
      description={channel ? `${channel.displayName} (${channel.alias})` : undefined}
    >
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-3.5"
      >
        <FormField label={t('gateway.channels.col.provider')} required>
          {({ id }) => (
            <Select
              id={id}
              value={accountId}
              onValueChange={(nextId) => {
                setAccountId(nextId);
                const nextAcc = accounts.find((a) => a.id === nextId);
                if (nextAcc) {
                  setTargetType(nextAcc.providerType === 'telegram' ? 'chat' : 'c2c');
                }
              }}
              options={accountOptions}
            />
          )}
        </FormField>

        <FormField label={t('gateway.channels.col.targetType')} required>
          {({ id }) => (
            <Select<ProviderTargetType>
              id={id}
              value={targetType}
              onValueChange={setTargetType}
              options={targetTypeOptions}
            />
          )}
        </FormField>

        <FormField label={t('gateway.channels.col.targetId')} required>
          {({ id }) => (
            <Input
              id={id}
              required
              mono
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </FormField>

        <FormField label={t('gateway.channels.col.label')}>
          {({ id }) => (
            <Input
              id={id}
              value={targetLabel}
              onChange={(e) => setTargetLabel(e.target.value)}
              placeholder={t('gateway.wizard.targetLabelPlaceholder')}
            />
          )}
        </FormField>

        <Switch checked={enabled} onCheckedChange={setEnabled} label={t('common.status.enabled')} />

        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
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
