import { useEffect, useState, type SubmitEvent } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  Drawer,
  FormField,
  Input,
  RadioGroup,
  SecretInput,
  Select,
  Switch,
  useI18n,
  useToast,
} from '@mg/ui';
import { PlugZap, X } from 'lucide-react';
import { collectorApi, type MailAccount, type MailProviderPreset, type ProbeFolder } from '../api';
import {
  accountToForm,
  applyPresetToForm,
  buildCreatePayload,
  buildUpdatePayload,
  emptyAccountForm,
  toggleFolder,
  validateAccountForm,
  type AccountFormIssue,
  type AccountFormState,
} from '../presentation';

export interface AccountDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAccount: MailAccount | null;
  presets: ReadonlyArray<MailProviderPreset>;
  onSaved: () => Promise<void>;
}

export function AccountDrawer({
  open,
  onOpenChange,
  editingAccount,
  presets,
  onSaved,
}: AccountDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [form, setForm] = useState<AccountFormState>(emptyAccountForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeFolders, setProbeFolders] = useState<ProbeFolder[] | null>(null);
  const [probeLatency, setProbeLatency] = useState<number | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const base = editingAccount ? accountToForm(editingAccount) : emptyAccountForm();
      const defaultPreset = presets.find(
        (preset) => preset.id === (editingAccount?.providerPreset ?? presets[0]?.id),
      );
      setForm(!editingAccount && defaultPreset ? applyPresetToForm(base, defaultPreset) : base);
      setSaving(false);
      setFormError(null);
      setProbing(false);
      setProbeFolders(null);
      setProbeLatency(null);
      setProbeError(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, editingAccount, presets]);

  const issueMessage = (issue: AccountFormIssue): string => {
    switch (issue) {
      case 'required':
        return t('collector.accounts.form.required');
      case 'invalidPort':
        return t('collector.accounts.form.invalidPort');
      case 'invalidPollInterval':
        return t('collector.accounts.form.invalidPollInterval');
      case 'invalidLatestN':
        return t('collector.accounts.form.invalidLatestN');
      case 'invalidBodyMaxChars':
        return t('collector.accounts.form.invalidBodyMaxChars');
      default:
        return t('collector.accounts.form.noFolders');
    }
  };

  const connectionFieldsChanged = (): boolean => {
    if (!editingAccount) return true;
    return (
      form.imapHost.trim() !== editingAccount.imapHost ||
      form.imapPort.trim() !== String(editingAccount.imapPort) ||
      form.imapSecure !== editingAccount.imapSecure ||
      form.username.trim() !== editingAccount.username
    );
  };

  const handleProbe = async () => {
    setProbeError(null);
    setProbeFolders(null);
    setProbeLatency(null);
    const typedPassword = form.password;
    const needsTypedPassword = connectionFieldsChanged() || !editingAccount;
    if (needsTypedPassword && typedPassword.trim().length === 0) {
      setProbeError(t('collector.accounts.form.probeNeedPassword'));
      return;
    }
    if (form.imapHost.trim().length === 0 || form.username.trim().length === 0) {
      setProbeError(t('collector.accounts.form.required'));
      return;
    }
    const port = Number(form.imapPort.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      setProbeError(t('collector.accounts.form.invalidPort'));
      return;
    }

    setProbing(true);
    try {
      const response =
        editingAccount && !connectionFieldsChanged()
          ? await collectorApi.probeAccount(
              editingAccount.id,
              typedPassword.trim().length > 0 ? typedPassword : undefined,
            )
          : await collectorApi.probeConnection({
              imapHost: form.imapHost.trim(),
              imapPort: Number(form.imapPort),
              imapSecure: form.imapSecure,
              username: form.username.trim(),
              password: typedPassword,
            });
      setProbeFolders(response.folders);
      setProbeLatency(response.latencyMs);
      toast.notify({
        tone: 'success',
        title: t('collector.accounts.form.probeDone', { count: response.folders.length }),
      });
    } catch (err) {
      setProbeError(
        t('collector.accounts.form.probeFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    const issue = validateAccountForm(form, { requirePassword: !editingAccount });
    if (issue) {
      setFormError(issueMessage(issue));
      return;
    }

    setSaving(true);
    try {
      if (editingAccount) {
        await collectorApi.updateAccount(editingAccount.id, buildUpdatePayload(form));
      } else {
        await collectorApi.createAccount(buildCreatePayload(form));
      }
      toast.notify({ tone: 'success', title: t('collector.accounts.form.saved') });
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setFormError(
        t('collector.accounts.form.saveFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setSaving(false);
    }
  };

  const activePreset = presets.find((preset) => preset.id === form.providerPreset);

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={
        editingAccount ? t('collector.accounts.editTitle') : t('collector.accounts.createTitle')
      }
      description={
        editingAccount ? editingAccount.emailAddress : t('collector.accounts.form.presetHint')
      }
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            {t('common.action.cancel')}
          </Button>
          <Button type="submit" form="mail-account-form" loading={saving}>
            {editingAccount
              ? t('collector.accounts.form.save')
              : t('collector.accounts.form.create')}
          </Button>
        </>
      }
    >
      <form
        id="mail-account-form"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormField label={t('collector.accounts.form.preset')} hint={activePreset?.hint}>
          {({ id }) => (
            <Select
              id={id}
              value={form.providerPreset}
              options={presets.map((preset) => ({
                value: preset.id,
                label: preset.label,
                description: preset.hint,
              }))}
              onValueChange={(value) => {
                const preset = presets.find((item) => item.id === value);
                if (preset) setForm((prev) => applyPresetToForm(prev, preset));
              }}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('collector.accounts.form.name')} required>
            {({ id }) => (
              <Input
                id={id}
                value={form.name}
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              />
            )}
          </FormField>
          <FormField label={t('collector.accounts.form.email')} required>
            {({ id }) => (
              <Input
                id={id}
                value={form.emailAddress}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, emailAddress: event.target.value }))
                }
              />
            )}
          </FormField>
        </div>

        <FormField label={t('collector.accounts.form.imapHost')} required>
          {({ id }) => (
            <Input
              id={id}
              value={form.imapHost}
              mono
              onChange={(event) => setForm((prev) => ({ ...prev, imapHost: event.target.value }))}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[120px_1fr]">
          <FormField label={t('collector.accounts.form.imapPort')} required>
            {({ id }) => (
              <Input
                id={id}
                value={form.imapPort}
                inputMode="numeric"
                mono
                onChange={(event) => setForm((prev) => ({ ...prev, imapPort: event.target.value }))}
              />
            )}
          </FormField>
          <div className="flex min-h-8 items-center pb-0.5">
            <Switch
              checked={form.imapSecure}
              label={t('collector.accounts.form.imapSecure')}
              onCheckedChange={(checked) => setForm((prev) => ({ ...prev, imapSecure: checked }))}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('collector.accounts.form.username')} required>
            {({ id }) => (
              <Input
                id={id}
                value={form.username}
                mono
                onChange={(event) => setForm((prev) => ({ ...prev, username: event.target.value }))}
              />
            )}
          </FormField>
          <FormField
            label={t('collector.accounts.form.password')}
            required={!editingAccount}
            hint={editingAccount ? t('collector.accounts.form.passwordHintKeep') : undefined}
          >
            {({ id }) => (
              <SecretInput
                id={id}
                value={form.password}
                preserveExisting={Boolean(editingAccount)}
                onChange={(event) => setForm((prev) => ({ ...prev, password: event.target.value }))}
              />
            )}
          </FormField>
        </div>

        <FormField label={t('collector.accounts.form.hubSourceKey')}>
          {({ id }) => (
            <Input
              id={id}
              value={form.hubSourceKey}
              mono
              onChange={(event) =>
                setForm((prev) => ({ ...prev, hubSourceKey: event.target.value }))
              }
            />
          )}
        </FormField>

        <section className="flex flex-col gap-2 rounded-md border border-border bg-canvas/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg">
              {t('collector.accounts.form.folders')}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<PlugZap className="size-3.5" />}
              loading={probing}
              onClick={() => {
                void handleProbe();
              }}
            >
              {probing ? t('collector.accounts.form.probing') : t('collector.accounts.form.probe')}
            </Button>
          </div>
          <p className="text-[11px] leading-snug text-fg-muted">
            {t('collector.accounts.form.foldersHint')}
          </p>

          <div className="flex flex-wrap gap-1.5">
            {form.folders.map((folder) => (
              <span
                key={folder}
                className="inline-flex items-center gap-1 rounded border border-border bg-surface py-0.5 pr-1 pl-2 font-mono text-[11px] text-fg"
              >
                {folder}
                <button
                  type="button"
                  aria-label={t('collector.accounts.form.removeFolder', { folder })}
                  className="inline-flex size-4 items-center justify-center rounded text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      folders: prev.folders.filter((item) => item !== folder),
                    }))
                  }
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>

          {probeLatency !== null ? (
            <Badge tone="success" mono>
              {t('collector.accounts.form.probeLatency', { ms: probeLatency })}
            </Badge>
          ) : null}

          {probeFolders ? (
            probeFolders.length === 0 ? (
              <p className="text-xs text-fg-muted">{t('collector.accounts.form.probeEmpty')}</p>
            ) : (
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium tracking-wide text-fg-muted uppercase">
                  {t('collector.accounts.form.probeFolders')}
                </span>
                <div className="grid max-h-56 grid-cols-1 gap-0.5 overflow-y-auto sm:grid-cols-2">
                  {probeFolders.map((folder) => (
                    <Checkbox
                      key={folder.path}
                      checked={form.folders.includes(folder.path)}
                      label={folder.path}
                      description={t('collector.accounts.form.folderMeta', {
                        exists: folder.exists,
                        uidNext: folder.uidNext,
                      })}
                      onCheckedChange={(checked) =>
                        setForm((prev) => ({
                          ...prev,
                          folders: toggleFolder(prev.folders, folder.path, checked),
                        }))
                      }
                    />
                  ))}
                </div>
              </div>
            )
          ) : null}

          {probeError ? (
            <p role="alert" className="text-xs text-danger">
              {probeError}
            </p>
          ) : null}
        </section>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('collector.accounts.form.pollInterval')}>
            {({ id }) => (
              <Input
                id={id}
                value={form.pollIntervalSeconds}
                inputMode="numeric"
                mono
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, pollIntervalSeconds: event.target.value }))
                }
              />
            )}
          </FormField>
          <FormField label={t('collector.accounts.form.bodyMaxChars')}>
            {({ id }) => (
              <Input
                id={id}
                value={form.bodyMaxChars}
                inputMode="numeric"
                mono
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, bodyMaxChars: event.target.value }))
                }
              />
            )}
          </FormField>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-fg">
            {t('collector.accounts.form.firstSync')}
          </span>
          <RadioGroup
            value={form.firstSyncPolicy}
            options={[
              {
                value: 'future_only',
                label: t('collector.accounts.form.firstSyncFuture'),
                description: t('collector.accounts.form.firstSyncFutureHint'),
              },
              {
                value: 'latest_n',
                label: t('collector.accounts.form.firstSyncLatest'),
                description: t('collector.accounts.form.firstSyncLatestHint'),
              },
            ]}
            onValueChange={(value) => setForm((prev) => ({ ...prev, firstSyncPolicy: value }))}
            aria-label={t('collector.accounts.form.firstSync')}
          />
          {form.firstSyncPolicy === 'latest_n' ? (
            <FormField label={t('collector.accounts.form.latestN')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={form.latestN}
                  inputMode="numeric"
                  mono
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, latestN: event.target.value }))
                  }
                />
              )}
            </FormField>
          ) : null}
        </div>

        <Switch
          checked={form.enabled}
          label={t('collector.accounts.form.enabled')}
          onCheckedChange={(checked) => setForm((prev) => ({ ...prev, enabled: checked }))}
        />

        {formError ? (
          <p role="alert" className="text-xs text-danger">
            {formError}
          </p>
        ) : null}
      </form>
    </Drawer>
  );
}
