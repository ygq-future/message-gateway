import type { MailAccount, MailProviderPreset, ProbeFolder } from '@mg/shared/contracts';
import { api } from '../../api';
import { useEffect, useMemo, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import {
  Button,
  FormDrawer,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  RadioGroup,
  SecretInput,
  Select,
  Switch,
  focusDrawerField,
  focusFirstInvalid,
  useDrawerCloseGuard,
  useDrawerDraft,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import { Trash2 } from 'lucide-react';
import { MAIL_ACCOUNT_LIMITS } from '@mg/shared/defaults';
import { AccountDrawerAdvanced, AccountDrawerFolders } from './AccountDrawerSections';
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
  toggleFolder,
  validateAccountForm,
  type AccountFormIssue,
  type AccountFormState,
} from '../../shared/mail-presentation';

import { planAccountFormInit, type AccountFormApplied } from '../../shared/mail-presentation';
import { errorMessage } from '../../shared/error-message';
export interface AccountDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAccount: MailAccount | null;
  presets: ReadonlyArray<MailProviderPreset>;
  globalProxyUrl: string | null;
  onSaved: () => Promise<void>;
  onDelete?: () => void;
  rulesSection?: ReactNode;
}

export function AccountDrawer({
  open,
  onOpenChange,
  editingAccount,
  presets,
  globalProxyUrl,
  onSaved,
  onDelete,
  rulesSection,
}: AccountDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [form, setForm] = useState<AccountFormState>(emptyAccountForm);
  const [probing, setProbing] = useState(false);
  const [probeFolders, setProbeFolders] = useState<ProbeFolder[] | null>(null);
  const [probeLatency, setProbeLatency] = useState<number | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const appliedRef = useRef<AccountFormApplied | null>(null);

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

  const submission = useFormSubmission<[], void>({
    isDirty: draft.dirty,
    allowCleanSubmit: editingAccount === null,
    onSubmit: async () => {
      const issue = validateAccountForm(form, { requirePassword: !editingAccount });
      if (issue) {
        submission.setError(issueMessage(issue));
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

      if (editingAccount) {
        const res = await api.mail.updateAccount(editingAccount.id, buildUpdatePayload(form));
        draft.markSaved(accountToForm(res.account));
      } else {
        await api.mail.createAccount(buildCreatePayload(form));
        draft.markSaved();
      }
      toast.notify({ tone: 'success', title: t('collector.accounts.form.saved') });
      await onSaved();
      onOpenChange(false);
    },
    onError: (err) =>
      t('collector.accounts.form.saveFailed', {
        message: errorMessage(err),
      }),
  });
  const saving = submission.submitting;
  const formError = submission.error;
  const setFormError = submission.setError;

  const close = useDrawerCloseGuard({
    isDirty: draft.isDirty,
    saving,
    onClose: () => onOpenChange(false),
    onDiscard: draft.discard,
    onRetain: draft.retain,
  });

  useEffect(() => {
    if (!open) {
      appliedRef.current = null;
      return;
    }
    const plan = planAccountFormInit({
      applied: appliedRef.current,
      draftKey,
      baseline: draft.baselineValue,
      form,
      restored: draft.restoredValue,
    });
    if (!plan) return;
    appliedRef.current = plan.applied;
    const nextForm = plan.nextForm;
    setForm(nextForm);
    setAdvancedOpen(
      editingAccount !== null ||
        nextForm.providerPreset === 'custom' ||
        nextForm.name.trim().length > 0 ||
        nextForm.username.trim().length > 0,
    );
    setFormError(null);
    setProbing(false);
    setProbeFolders(null);
    setProbeLatency(null);
    setProbeError(null);
  }, [
    open,
    draftKey,
    draft.baselineValue,
    draft.restoredValue,
    form,
    editingAccount,
    setFormError,
  ]);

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
          ? await api.mail.probeAccount(editingAccount.id, {
              ...(normalizedPassword.length > 0 ? { password: normalizedPassword } : {}),
              proxyMode,
              proxyUrl,
            })
          : await api.mail.probeConnection({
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

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submission.submit();
  };

  const activePreset = presets.find((preset) => preset.id === form.providerPreset);
  const isGmail = form.providerPreset === 'gmail';

  return (
    <FormDrawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={close}
      formId="mail-account-form"
      saving={saving}
      submitDisabled={!submission.canSubmit}
      error={formError}
      submitLabel={
        editingAccount ? t('collector.accounts.form.save') : t('collector.accounts.form.create')
      }
      title={
        editingAccount ? t('collector.accounts.editTitle') : t('collector.accounts.createTitle')
      }
      description={
        editingAccount ? editingAccount.emailAddress : t('collector.accounts.form.presetHint')
      }
      footerLeading={
        editingAccount && onDelete ? (
          <Button
            type="button"
            variant="danger"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={saving}
            onClick={onDelete}
          >
            {t('common.action.delete')}
          </Button>
        ) : undefined
      }
    >
      <form
        {...PASSWORD_MANAGER_IGNORE}
        id="mail-account-form"
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={handleSubmit}
      >
        <div className="flex items-center justify-between gap-3">
          <Switch
            id="account-enabled"
            checked={form.enabled}
            label={t('collector.accounts.form.enabled')}
            onCheckedChange={(checked) => setForm((prev) => ({ ...prev, enabled: checked }))}
          />
        </div>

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
                {...PASSWORD_MANAGER_IGNORE}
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
                value={form.password}
                preserveExisting={Boolean(editingAccount)}
                placeholder={isGmail && !editingAccount ? 'xxxx xxxx xxxx xxxx' : undefined}
                onChange={(event) => setForm((prev) => ({ ...prev, password: event.target.value }))}
              />
            )}
          </FormField>
        </div>

        <AccountDrawerAdvanced
          open={advancedOpen}
          onToggle={setAdvancedOpen}
          form={form}
          globalProxyUrl={globalProxyUrl}
          onChange={setForm}
        />

        <AccountDrawerFolders
          folders={form.folders}
          probing={probing}
          probeLatency={probeLatency}
          probeFolders={probeFolders}
          probeError={probeError}
          onProbe={() => {
            void handleProbe();
          }}
          onRemoveFolder={(folder) =>
            setForm((prev) => ({
              ...prev,
              folders: prev.folders.filter((item) => item !== folder),
            }))
          }
          onToggleFolder={(folderPath, checked) =>
            setForm((prev) => ({
              ...prev,
              folders: toggleFolder(prev.folders, folderPath, checked),
            }))
          }
        />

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

        {rulesSection}
      </form>
    </FormDrawer>
  );
}
