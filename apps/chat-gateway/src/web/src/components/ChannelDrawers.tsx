import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import {
  Button,
  Drawer,
  FormField,
  Input,
  Select,
  StickyFormActions,
  Switch,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  type SelectOption,
} from '@mg/ui';
import { PROVIDER_SELECTION, RECORD_DEFAULTS } from '../../../defaults';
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
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = editingAlias
    ? `gateway:channel-alias:${editingAlias.id}`
    : 'gateway:channel-alias:new';
  const baseline = useMemo(
    () => ({
      alias: editingAlias?.alias ?? '',
      displayName: editingAlias?.displayName ?? '',
      description: editingAlias?.description ?? '',
      enabled: editingAlias?.enabled ?? true,
    }),
    [editingAlias],
  );
  const value = useMemo(
    () => ({ alias: aliasSlug, displayName, description, enabled }),
    [aliasSlug, displayName, description, enabled],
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
    setAliasSlug(restored?.alias ?? formDraft.baselineValue.alias);
    setDisplayName(restored?.displayName ?? formDraft.baselineValue.displayName);
    setDescription(restored?.description ?? formDraft.baselineValue.description);
    setEnabled(restored?.enabled ?? formDraft.baselineValue.enabled);
    setError(null);
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue]);

  const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    if (!aliasSlug.trim()) {
      if (!focusDrawerField(formRef.current, 'channel-alias-slug')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    if (!displayName.trim()) {
      if (!focusDrawerField(formRef.current, 'channel-alias-name')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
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
      formDraft.markSaved();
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
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={saving}
      title={editingAlias ? t('gateway.channels.editAlias') : t('gateway.channels.createAlias')}
    >
      <form
        ref={formRef}
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-3.5"
      >
        <FormField
          label={t('gateway.channels.field.alias')}
          htmlFor="channel-alias-slug"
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

        <FormField
          label={t('gateway.channels.field.displayName')}
          htmlFor="channel-alias-name"
          required
        >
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
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = editingBinding
    ? `gateway:channel-binding:${editingBinding.id}`
    : `gateway:channel-binding:new:${channel?.id ?? 'none'}`;
  const baseline = useMemo((): {
    accountId: string;
    targetType: ProviderTargetType;
    targetId: string;
    targetLabel: string;
    enabled: boolean;
  } => {
    if (editingBinding) {
      return {
        accountId: editingBinding.providerAccountId,
        targetType: editingBinding.targetType,
        targetId: editingBinding.targetId,
        targetLabel: editingBinding.targetLabel ?? '',
        enabled: editingBinding.enabled,
      };
    }
    const firstAcc = accounts[0];
    return {
      accountId: firstAcc?.id ?? '',
      targetType:
        firstAcc?.providerType === 'telegram'
          ? PROVIDER_SELECTION.telegramTargetType
          : PROVIDER_SELECTION.qqTargetType,
      targetId: '',
      targetLabel: '',
      enabled: RECORD_DEFAULTS.enabled,
    };
  }, [editingBinding, accounts]);
  const value = useMemo(
    () => ({ accountId, targetType, targetId, targetLabel, enabled }),
    [accountId, targetType, targetId, targetLabel, enabled],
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
    setAccountId(restored?.accountId ?? formDraft.baselineValue.accountId);
    setTargetType(restored?.targetType ?? formDraft.baselineValue.targetType);
    setTargetId(restored?.targetId ?? formDraft.baselineValue.targetId);
    setTargetLabel(restored?.targetLabel ?? formDraft.baselineValue.targetLabel);
    setEnabled(restored?.enabled ?? formDraft.baselineValue.enabled);
    setError(null);
  }, [open, draftKey, formDraft.baselineValue, formDraft.restoredValue]);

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
    if (!channel || saving) return;
    setError(null);
    if (!accountId) {
      if (!focusDrawerField(formRef.current, 'channel-binding-account')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
    if (!targetId.trim()) {
      if (!focusDrawerField(formRef.current, 'channel-binding-target-id')) {
        focusFirstInvalid(formRef.current);
      }
      return;
    }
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
      formDraft.markSaved();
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
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={saving}
      title={editingBinding ? t('gateway.channels.editBinding') : t('gateway.channels.addBinding')}
      description={channel ? `${channel.displayName} (${channel.alias})` : undefined}
    >
      <form
        ref={formRef}
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col gap-3.5"
      >
        <FormField
          label={t('gateway.channels.col.provider')}
          htmlFor="channel-binding-account"
          required
        >
          {({ id }) => (
            <Select
              id={id}
              value={accountId}
              onValueChange={(nextId) => {
                setAccountId(nextId);
                const nextAcc = accounts.find((a) => a.id === nextId);
                if (nextAcc) {
                  setTargetType(
                    nextAcc.providerType === 'telegram'
                      ? PROVIDER_SELECTION.telegramTargetType
                      : PROVIDER_SELECTION.qqTargetType,
                  );
                }
              }}
              options={accountOptions}
              emptyText={t('gateway.providers.emptyTitle')}
              emptyAction={{
                label: t('gateway.providers.addAccount'),
                onClick: () => window.location.assign('/providers'),
              }}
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

        <FormField
          label={t('gateway.channels.col.targetId')}
          htmlFor="channel-binding-target-id"
          required
        >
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
