import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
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
  drawerDraftsEqual,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { PlugZap, X } from 'lucide-react';
import { MAIL_ACCOUNT_LIMITS } from '@mg/shared/defaults';
import {
  type MailMonitoring,
  collectorApi,
  type MailAccount,
  type MailProviderPreset,
  type ProbeFolder,
} from './api';
import {
  accountToForm,
  applyEmailToForm,
  applyPresetToForm,
  buildCreatePayload,
  buildUpdatePayload,
  emptyAccountForm,
  imapFailureText,
  isValidProxyUrl,
  normalizeFormSecret,
  redactProxyUrlCredentials,
  toggleFolder,
  validateAccountForm,
  type AccountFormIssue,
  type AccountFormState,
} from './presentation';

export interface AccountDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAccount: MailAccount | null;
  presets: ReadonlyArray<MailProviderPreset>;
  globalProxyUrl: string | null;
  onSaved: () => Promise<void>;
}

export function AccountDrawer({
  open,
  onOpenChange,
  editingAccount,
  presets,
  globalProxyUrl,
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
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initializedKeyRef = useRef<string | null>(null);
  const appliedBaselineRef = useRef<AccountFormState | null>(null);

  const draftKey = editingAccount
    ? `collector:account:${editingAccount.id}`
    : 'collector:account:new';
  const baseline = useMemo(() => {
    const base = editingAccount ? accountToForm(editingAccount) : emptyAccountForm();
    const defaultPreset = presets.find(
      (preset) => preset.id === (editingAccount?.providerPreset ?? presets[0]?.id),
    );
    return !editingAccount && defaultPreset ? applyPresetToForm(base, defaultPreset) : base;
  }, [editingAccount, presets]);
  const draft = useDrawerDraft({ key: draftKey, baseline, value: form, enabled: open });
  const close = useDrawerCloseGuard({
    isDirty: draft.isDirty,
    saving,
    onClose: () => onOpenChange(false),
    onDiscard: draft.discard,
    onRetain: draft.retain,
  });

  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      appliedBaselineRef.current = null;
      return;
    }
    const isNewKey = initializedKeyRef.current !== draftKey;
    const baselineChanged =
      appliedBaselineRef.current !== null &&
      !drawerDraftsEqual(appliedBaselineRef.current, draft.baselineValue);
    const untouched =
      appliedBaselineRef.current !== null && drawerDraftsEqual(form, appliedBaselineRef.current);
    if (!isNewKey && !(baselineChanged && untouched)) return;
    initializedKeyRef.current = draftKey;
    appliedBaselineRef.current = draft.baselineValue;
    const timer = window.setTimeout(() => {
      const nextForm = draft.restoredValue ?? draft.baselineValue;
      setForm(nextForm);
      setAdvancedOpen(
        editingAccount !== null ||
          nextForm.providerPreset === 'custom' ||
          nextForm.name.trim().length > 0 ||
          nextForm.username.trim().length > 0,
      );
      setSaving(false);
      setFormError(null);
      setProbing(false);
      setProbeFolders(null);
      setProbeLatency(null);
      setProbeError(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, draftKey, draft.baselineValue, draft.restoredValue, form, editingAccount]);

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
      case 'invalidProxyUrl':
        return t('collector.accounts.form.invalidProxyUrl');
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
    const normalizedPassword = normalizeFormSecret(form.providerPreset, typedPassword);
    const username = form.username.trim() || form.emailAddress.trim();
    const needsTypedPassword = connectionFieldsChanged() || !editingAccount;
    if (needsTypedPassword && normalizedPassword.length === 0) {
      setProbeError(t('collector.accounts.form.probeNeedPassword'));
      return;
    }
    if (form.imapHost.trim().length === 0 || username.length === 0) {
      setProbeError(t('collector.accounts.form.required'));
      return;
    }
    const port = Number(form.imapPort.trim());
    if (
      !Number.isInteger(port) ||
      port < MAIL_ACCOUNT_LIMITS.imapPortMin ||
      port > MAIL_ACCOUNT_LIMITS.imapPortMax
    ) {
      setProbeError(t('collector.accounts.form.invalidPort'));
      return;
    }
    if (form.proxyMode === 'custom' && !isValidProxyUrl(form.proxyUrl)) {
      setProbeError(t('collector.accounts.form.invalidProxyUrl'));
      return;
    }

    const proxyMode = form.proxyMode;
    const proxyUrl = proxyMode === 'custom' ? form.proxyUrl.trim() : null;
    setProbing(true);
    try {
      const response =
        editingAccount && !connectionFieldsChanged()
          ? await collectorApi.probeAccount(editingAccount.id, {
              ...(normalizedPassword.length > 0 ? { password: normalizedPassword } : {}),
              proxyMode,
              proxyUrl,
            })
          : await collectorApi.probeConnection({
              providerPreset: form.providerPreset,
              imapHost: form.imapHost.trim(),
              imapPort: Number(form.imapPort),
              imapSecure: form.imapSecure,
              username,
              password: normalizedPassword,
              proxyMode,
              proxyUrl,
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
          message: imapFailureText(t, err),
        }),
      );
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    const issue = validateAccountForm(form, { requirePassword: !editingAccount });
    if (issue) {
      setFormError(issueMessage(issue));
      const fieldId =
        issue === 'required'
          ? !form.emailAddress.trim()
            ? 'account-email'
            : normalizeFormSecret(form.providerPreset, form.password).length === 0
              ? 'account-password'
              : 'account-imap-host'
          : issue === 'invalidPort'
            ? 'account-imap-port'
            : issue === 'invalidPollInterval'
              ? 'account-poll-interval'
              : issue === 'invalidLatestN'
                ? 'account-latest-n'
                : issue === 'invalidBodyMaxChars'
                  ? 'account-body-max'
                  : issue === 'invalidProxyUrl'
                    ? 'account-proxy-url'
                    : 'account-probe-folders';
      if (issue === 'required' && fieldId === 'account-imap-host') {
        setAdvancedOpen(true);
        window.setTimeout(() => {
          if (!focusDrawerField(formRef.current, fieldId)) focusFirstInvalid(formRef.current);
        }, 0);
      } else if (!focusDrawerField(formRef.current, fieldId)) {
        focusFirstInvalid(formRef.current);
      }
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
      draft.markSaved();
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
  const isGmail = form.providerPreset === 'gmail';

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={saving}
      title={
        editingAccount ? t('collector.accounts.editTitle') : t('collector.accounts.createTitle')
      }
      description={
        editingAccount ? editingAccount.emailAddress : t('collector.accounts.form.presetHint')
      }
      footer={
        <>
          <Button type="button" variant="outline" onClick={close} disabled={saving}>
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
        autoComplete="off"
        data-bwignore="true"
        data-1p-ignore="true"
        data-lpignore="true"
        id="mail-account-form"
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <FormField
          label={t('collector.accounts.form.preset')}
          htmlFor="account-provider-preset"
          hint={isGmail ? t('collector.accounts.form.emailGmailHint') : activePreset?.hint}
        >
          {({ id }) => (
            <Select
              id={id}
              value={form.providerPreset}
              options={presets.map((preset) => ({
                value: preset.id,
                label: preset.label,
                description:
                  preset.id === 'gmail' ? t('collector.accounts.form.emailGmailHint') : preset.hint,
              }))}
              onValueChange={(value) => {
                const preset = presets.find((item) => item.id === value);
                if (preset) {
                  setForm((prev) => applyPresetToForm(prev, preset));
                  if (preset.id === 'custom') setAdvancedOpen(true);
                }
              }}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('collector.accounts.form.email')} htmlFor="account-email" required>
            {({ id }) => (
              <Input
                id={id}
                type="email"
                autoComplete="off"
                data-bwignore="true"
                data-1p-ignore="true"
                data-lpignore="true"
                value={form.emailAddress}
                onChange={(event) =>
                  setForm((prev) => applyEmailToForm(prev, event.target.value, presets))
                }
              />
            )}
          </FormField>
          <FormField
            label={
              isGmail
                ? t('collector.accounts.form.appPassword')
                : t('collector.accounts.form.password')
            }
            htmlFor="account-password"
            required={!editingAccount}
            hint={
              editingAccount
                ? t('collector.accounts.form.passwordHintKeep')
                : isGmail
                  ? t('collector.accounts.form.appPasswordHint')
                  : undefined
            }
          >
            {({ id }) => (
              <SecretInput
                id={id}
                autoComplete="off"
                data-bwignore="true"
                data-1p-ignore="true"
                data-lpignore="true"
                value={form.password}
                preserveExisting={Boolean(editingAccount)}
                placeholder={isGmail && !editingAccount ? 'xxxx xxxx xxxx xxxx' : undefined}
                onChange={(event) => setForm((prev) => ({ ...prev, password: event.target.value }))}
              />
            )}
          </FormField>
        </div>

        <details
          open={advancedOpen}
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
          className="rounded-md border border-border bg-canvas/40"
        >
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 [&::-webkit-details-marker]:hidden">
            <span className="text-xs font-medium text-fg">
              {t('collector.accounts.form.advanced')}
            </span>
            <span className="text-[11px] text-fg-muted">
              {t('collector.accounts.form.advancedHint')}
            </span>
          </summary>
          <div className="flex flex-col gap-3 border-t border-border p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField
                label={t('collector.accounts.form.name')}
                htmlFor="account-name"
                hint={t('collector.accounts.form.nameHint')}
              >
                {({ id }) => (
                  <Input
                    id={id}
                    value={form.name}
                    onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                  />
                )}
              </FormField>
              <FormField
                label={t('collector.accounts.form.username')}
                htmlFor="account-username"
                hint={t('collector.accounts.form.usernameHint')}
              >
                {({ id }) => (
                  <Input
                    id={id}
                    autoComplete="off"
                    data-bwignore="true"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    value={form.username}
                    mono
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, username: event.target.value }))
                    }
                  />
                )}
              </FormField>
            </div>

            <FormField
              label={t('collector.accounts.form.imapHost')}
              htmlFor="account-imap-host"
              required={form.providerPreset === 'custom'}
              hint={t('collector.accounts.form.imapHostHint')}
            >
              {({ id }) => (
                <Input
                  id={id}
                  value={form.imapHost}
                  mono
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, imapHost: event.target.value }))
                  }
                />
              )}
            </FormField>

            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[120px_1fr]">
              <FormField
                label={t('collector.accounts.form.imapPort')}
                htmlFor="account-imap-port"
                required
              >
                {({ id }) => (
                  <Input
                    id={id}
                    value={form.imapPort}
                    inputMode="numeric"
                    mono
                    onChange={(event) =>
                      setForm((prev) => ({ ...prev, imapPort: event.target.value }))
                    }
                  />
                )}
              </FormField>
              <div className="flex min-h-8 items-center pb-0.5">
                <Switch
                  checked={form.imapSecure}
                  label={t('collector.accounts.form.imapSecure')}
                  onCheckedChange={(checked) =>
                    setForm((prev) => ({ ...prev, imapSecure: checked }))
                  }
                />
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-fg">
                {t('collector.accounts.form.proxyMode')}
              </span>
              <RadioGroup
                value={form.proxyMode}
                options={[
                  {
                    value: 'inherit',
                    label: t('collector.accounts.form.proxyInherit'),
                    description: t('collector.accounts.form.proxyInheritHint', {
                      proxy: globalProxyUrl
                        ? redactProxyUrlCredentials(globalProxyUrl)
                        : t('collector.accounts.form.proxyNone'),
                    }),
                  },
                  {
                    value: 'direct',
                    label: t('collector.accounts.form.proxyDirect'),
                    description: t('collector.accounts.form.proxyDirectHint'),
                  },
                  {
                    value: 'custom',
                    label: t('collector.accounts.form.proxyCustom'),
                    description: t('collector.accounts.form.proxyCustomHint'),
                  },
                ]}
                onValueChange={(value) => setForm((prev) => ({ ...prev, proxyMode: value }))}
                aria-label={t('collector.accounts.form.proxyMode')}
              />
              {form.proxyMode === 'custom' ? (
                <FormField
                  label={t('collector.accounts.form.proxyUrl')}
                  htmlFor="account-proxy-url"
                >
                  {({ id }) => (
                    <Input
                      id={id}
                      value={form.proxyUrl}
                      mono
                      placeholder={t('collector.accounts.form.proxyUrlPlaceholder')}
                      onChange={(event) =>
                        setForm((prev) => ({ ...prev, proxyUrl: event.target.value }))
                      }
                    />
                  )}
                </FormField>
              ) : null}
            </div>
          </div>
        </details>

        <section className="flex flex-col gap-2 rounded-md border border-border bg-canvas/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg">
              {t('collector.accounts.form.folders')}
            </span>
            <Button
              id="account-probe-folders"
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
          <FormField
            label={t('collector.accounts.form.pollInterval')}
            htmlFor="account-poll-interval"
          >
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
          <FormField label={t('collector.accounts.form.bodyMaxChars')} htmlFor="account-body-max">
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
            <FormField label={t('collector.accounts.form.latestN')} htmlFor="account-latest-n">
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

export function MonitoringBadge({
  status,
}: {
  status: MailMonitoring | 'disabled' | 'unavailable' | 'waiting';
}) {
  const { t } = useI18n();
  if (typeof status !== 'string' && status.mode === 'idle') {
    return (
      <span title={status.folders.join(', ')}>
        <Badge tone="success" dot>
          {status.total === 1
            ? t('collector.accounts.monitoring.idle')
            : t('collector.accounts.monitoring.coverage', {
                count: status.folders.length,
                total: status.total,
              })}
        </Badge>
      </span>
    );
  }
  const mode = typeof status === 'string' ? status : status.mode;
  const tone =
    mode === 'error'
      ? 'danger'
      : mode === 'reconnecting' || mode === 'unavailable'
        ? 'warning'
        : 'neutral';
  return (
    <Badge tone={tone} dot>
      {t(`collector.accounts.monitoring.${mode}`)}
    </Badge>
  );
}
