import { DESTINATION_DRAFT_KEY } from './DestinationQuickWizard';
import { ProxyFields } from './ProxyFields';
import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Drawer,
  FormField,
  Input,
  RadioGroup,
  SecretInput,
  Select,
  StickyFormActions,
  Switch,
  useDrawerCloseGuard,
  useDrawerDraft,
  useI18n,
  useToast,
} from '@mg/ui';
import { ChevronDown } from 'lucide-react';
import {
  hubApi,
  type MailProviderPreset,
  type InternalMailbox,
  type SourceNotificationSummary,
} from '../api';
import { collectorApi, type MailProxyMode } from '../mail/api';
import { isValidProxyUrl } from '../mail/presentation';
import { SourceNotificationSection } from './SourceNotificationSection';
import {
  applyNotificationPlan,
  initialNotifyDraft,
  planNotificationSave,
} from './source/notifications';
import type { SourceNotificationDraft } from './source/model';

export interface MailboxDrawerProps {
  open: boolean;
  mailbox: InternalMailbox | null;
  notificationSummary?: SourceNotificationSummary;
  destinations: ReadonlyArray<ChannelAliasSummary>;
  onDestinationCreated: (created: ChannelAliasSummary) => void;
  onOpenChange: (open: boolean) => void;
  onSaved: (mailbox: InternalMailbox) => void;
}

function proxyModeOf(value: string | undefined): MailProxyMode {
  return value === 'direct' || value === 'custom' ? value : 'inherit';
}

import { detectMailboxPresetId, emailDomain } from './source/model';
function presetById(
  presets: readonly MailProviderPreset[],
  id: string,
): MailProviderPreset | undefined {
  return presets.find((preset) => preset.id === id);
}

export function MailboxDrawer({
  open,
  mailbox,
  notificationSummary,
  destinations,
  onDestinationCreated,
  onOpenChange,
  onSaved,
}: MailboxDrawerProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [presets, setPresets] = useState<readonly MailProviderPreset[]>([]);
  const [savedAccount, setSavedAccount] = useState<InternalMailbox | null>(mailbox);
  const [emailAddress, setEmailAddress] = useState(mailbox?.emailAddress ?? '');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(mailbox?.name ?? '');
  const [providerPreset, setProviderPreset] = useState(mailbox?.providerPreset ?? 'custom');
  const [manualPreset, setManualPreset] = useState(Boolean(mailbox));
  const [imapHost, setImapHost] = useState(mailbox?.imapHost ?? '');
  const [imapPort, setImapPort] = useState(String(mailbox?.imapPort ?? 993));
  const [imapSecure, setImapSecure] = useState(mailbox?.imapSecure ?? true);
  const [proxyMode, setProxyMode] = useState<MailProxyMode>(proxyModeOf(mailbox?.proxyMode));
  const [formProxyUrl, setFormProxyUrl] = useState(mailbox?.proxyUrl ?? '');
  const [fetchedGlobalProxyUrl, setFetchedGlobalProxyUrl] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(mailbox?.enabled ?? true);
  const [firstSyncPolicy, setFirstSyncPolicy] = useState<'future_only' | 'latest_n'>(
    mailbox?.firstSyncPolicy ?? 'future_only',
  );
  const [notifyDraft, setNotifyDraft] = useState<SourceNotificationDraft>(() =>
    initialNotifyDraft(notificationSummary),
  );
  const [notifyBaseline, setNotifyBaseline] = useState<SourceNotificationDraft>(() =>
    initialNotifyDraft(notificationSummary),
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);

  const [probeMessage, setProbeMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [partialError, setPartialError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastDomainRef = useRef(emailDomain(mailbox?.emailAddress ?? ''));
  const initializedKeyRef = useRef<string | null>(null);

  const draftKey = mailbox ? `hub:mailbox:${mailbox.id}` : 'hub:mailbox:new';
  const baseline = useMemo(
    () => ({
      emailAddress: mailbox?.emailAddress ?? '',
      password: '',
      name: mailbox?.name ?? '',
      providerPreset: mailbox?.providerPreset ?? 'custom',
      manualPreset: Boolean(mailbox),
      imapHost: mailbox?.imapHost ?? '',
      imapPort: String(mailbox?.imapPort ?? 993),
      imapSecure: mailbox?.imapSecure ?? true,
      proxyMode: proxyModeOf(mailbox?.proxyMode),
      proxyUrl: mailbox?.proxyUrl ?? '',
      enabled: mailbox?.enabled ?? true,
      firstSyncPolicy: mailbox?.firstSyncPolicy ?? 'future_only',
      notify: initialNotifyDraft(notificationSummary),
    }),
    [mailbox, notificationSummary],
  );
  const value = {
    emailAddress,
    password,
    name,
    providerPreset,
    manualPreset,
    imapHost,
    imapPort,
    imapSecure,
    proxyMode,
    proxyUrl: formProxyUrl,
    enabled,
    firstSyncPolicy,
    notify: notifyDraft,
  };
  const formDraft = useDrawerDraft({ key: draftKey, baseline, value, enabled: open });
  const close = useDrawerCloseGuard({
    isDirty: formDraft.isDirty,
    saving,
    nestedDraftKey: DESTINATION_DRAFT_KEY,
    onClose: () => {
      if (savedAccount && savedAccount !== mailbox) onSaved(savedAccount);
      else onOpenChange(false);
    },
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
    const restored = formDraft.restoredValue ?? baseline;
    setEmailAddress(restored.emailAddress);
    setPassword(restored.password);
    setName(restored.name);
    setProviderPreset(restored.providerPreset);
    setManualPreset(restored.manualPreset);
    setImapHost(restored.imapHost);
    setImapPort(restored.imapPort);
    setImapSecure(restored.imapSecure);
    setProxyMode(restored.proxyMode);
    setFormProxyUrl(restored.proxyUrl);
    setEnabled(restored.enabled);
    setFirstSyncPolicy(restored.firstSyncPolicy);
    setNotifyDraft(restored.notify);
    setNotifyBaseline(baseline.notify);
    setError(null);
    setPartialError(null);
    setProbeMessage(null);
  }, [open, draftKey, baseline, formDraft.restoredValue]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void hubApi
      .getMailboxPresets()
      .then((res) => {
        if (active) setPresets(res.presets);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });

    void collectorApi
      .getSettings()
      .then((res) => {
        if (active) setFetchedGlobalProxyUrl(res.settings.proxyUrl);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [open]);

  const detectedPresetId = detectMailboxPresetId(emailAddress);
  const effectivePresetId = manualPreset
    ? providerPreset
    : (detectedPresetId ?? mailbox?.providerPreset ?? 'custom');
  const activePreset = presetById(presets, effectivePresetId);
  const isCustom = effectivePresetId === 'custom' && (manualPreset || Boolean(detectedPresetId));
  const username =
    mailbox?.username && mailbox.emailAddress === emailAddress.trim()
      ? mailbox.username
      : emailAddress.trim();

  const applyPreset = (id: string) => {
    setProviderPreset(id);
    const preset = presetById(presets, id);
    if (id === 'custom') {
      setImapHost((prev) =>
        presets.some((p) => p.id !== 'custom' && p.host === prev) ? '' : prev,
      );
      setImapPort('993');
      setImapSecure(true);
      return;
    }
    if (preset?.host) {
      setImapHost(preset.host);
      setImapPort(String(preset.port));
      setImapSecure(preset.secure);
    }
  };

  const handleEmailChange = (value: string) => {
    setProbeMessage(null);
    setEmailAddress(value);
    const domain = emailDomain(value);
    if (domain === lastDomainRef.current) return;
    lastDomainRef.current = domain;
    if (manualPreset) return;
    const next = detectMailboxPresetId(value);
    if (next) applyPreset(next);
  };

  const connectionFieldsChanged = (account: InternalMailbox): boolean =>
    emailAddress.trim() !== account.emailAddress ||
    imapHost.trim() !== (account.imapHost ?? '') ||
    (Number(imapPort) || 993) !== (account.imapPort ?? 993) ||
    imapSecure !== (account.imapSecure ?? true);

  const nextProxyUrl = proxyMode === 'custom' ? formProxyUrl.trim() : null;
  const proxyFieldsChanged = (account: InternalMailbox): boolean =>
    proxyMode !== proxyModeOf(account.proxyMode) ||
    nextProxyUrl !== (account.proxyMode === 'custom' ? (account.proxyUrl ?? '') : null);

  const verifyConnection = async (): Promise<{ ok: boolean; text: string }> => {
    const host = imapHost.trim() || activePreset?.host || '';
    if (proxyMode === 'custom' && !isValidProxyUrl(formProxyUrl)) {
      return { ok: false, text: t('hub.sources.mailbox.proxyUrlInvalid') };
    }
    try {
      if (savedAccount && !password.trim()) {
        if (connectionFieldsChanged(savedAccount)) {
          return { ok: false, text: t('hub.sources.mailbox.passwordRequired') };
        }
        const res = await hubApi.probeSavedMailbox(savedAccount.id, {
          proxyMode,
          proxyUrl: nextProxyUrl,
        });
        return res.ok
          ? {
              ok: true,
              text: t('hub.sources.mailbox.testSuccess', { folders: res.folders?.length ?? 0 }),
            }
          : { ok: false, text: res.error ?? 'Connection test failed' };
      }
      const res = await hubApi.probeMailbox({
        providerPreset: effectivePresetId,
        imapHost: host,
        imapPort: Number(imapPort) || 993,
        imapSecure,
        username,
        password: password.trim(),
        proxyMode,
        proxyUrl: nextProxyUrl,
      });
      return res.ok
        ? {
            ok: true,
            text: t('hub.sources.mailbox.testSuccess', { folders: res.folders?.length ?? 0 }),
          }
        : { ok: false, text: res.error ?? 'Connection test failed' };
    } catch (err) {
      return { ok: false, text: err instanceof Error ? err.message : String(err) };
    }
  };

  const handleManualProbe = async () => {
    setVerifying(true);
    setProbeMessage(null);
    const result = await verifyConnection();
    setProbeMessage(result);
    setVerifying(false);
  };

  const applyNotification = async (account: InternalMailbox) => {
    const plan = planNotificationSave(notificationSummary, notifyBaseline, notifyDraft);
    if (plan.kind === 'none') return;
    await applyNotificationPlan(`mailbox:${account.id}`, account.name, plan, notifyDraft);
    setNotifyBaseline(notifyDraft);
  };

  const submitAccount = async () => {
    if (saving) return;
    setError(null);
    setPartialError(null);

    const email = emailAddress.trim();
    if (!email || !email.includes('@')) {
      setError(t('hub.sources.mailbox.emailRequired'));
      return;
    }
    if (!savedAccount && !password.trim()) {
      setError(t('hub.sources.mailbox.passwordRequired'));
      return;
    }
    if (!imapHost.trim() && !activePreset?.host) {
      setError(t('hub.sources.mailbox.customHint'));
      return;
    }
    if (proxyMode === 'custom' && !isValidProxyUrl(formProxyUrl)) {
      setError(t('hub.sources.mailbox.proxyUrlInvalid'));
      return;
    }
    if (
      notificationSummary?.kind !== 'complex' &&
      notifyDraft.enableNotify &&
      notifyDraft.targetChannelAliases.length === 0
    ) {
      setError(t('hub.routing.error.channelRequired'));
      return;
    }

    setSaving(true);
    if (
      !savedAccount ||
      password.trim() ||
      connectionFieldsChanged(savedAccount) ||
      proxyFieldsChanged(savedAccount)
    ) {
      setVerifying(true);
      setProbeMessage(null);
      const result = await verifyConnection();
      setVerifying(false);
      if (!result.ok) {
        setProbeMessage(result);
        setError(t('hub.sources.mailbox.verifyFailed', { error: result.text }));
        setSaving(false);
        return;
      }
      if (result.text) setProbeMessage(result);
    }

    let account = savedAccount;
    try {
      const payload: Record<string, unknown> = {
        providerPreset: effectivePresetId,
        name: name.trim() || email,
        emailAddress: email,
        username,
        imapHost: imapHost.trim() || activePreset?.host || '',
        imapPort: Number(imapPort) || 993,
        imapSecure,
        proxyMode,
        proxyUrl: nextProxyUrl,
        enabled,
        firstSyncPolicy,
        ...(password.trim() ? { password: password.trim() } : {}),
      };
      if (account) {
        account = (await hubApi.updateMailbox(account.id, payload)).account;
      } else {
        account = (await hubApi.createMailbox(payload)).account;
      }
      setSavedAccount(account);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
      return;
    }

    try {
      await applyNotification(account);
      formDraft.markSaved();
      toast.notify({ tone: 'success', title: t('hub.sources.mailbox.savedNotice') });
      onSaved(account);
    } catch (err) {
      setPartialError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRetryNotification = async () => {
    if (!savedAccount) return;
    setSaving(true);
    setPartialError(null);
    try {
      await applyNotification(savedAccount);
      formDraft.markSaved();
      toast.notify({ tone: 'success', title: t('hub.sources.mailbox.savedNotice') });
      onSaved(savedAccount);
    } catch (err) {
      setPartialError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitAccount();
  };

  const providerSummary =
    detectedPresetId !== null ? (
      isCustom ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge tone="neutral">{t('hub.sources.mailbox.customServer')}</Badge>
          <span className="text-fg-muted">{t('hub.sources.mailbox.customHint')}</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-fg-muted">{t('hub.sources.mailbox.detected')}</span>
          <Badge tone="accent">{activePreset?.label ?? effectivePresetId}</Badge>
        </div>
      )
    ) : null;

  const customFields = (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
        <FormField label={t('hub.sources.mailbox.imapHost')} required>
          {({ id }) => (
            <Input
              id={id}
              value={imapHost}
              mono
              onChange={(event) => setImapHost(event.target.value)}
              placeholder="imap.example.com"
            />
          )}
        </FormField>
        <FormField label={t('hub.sources.mailbox.imapPort')}>
          {({ id }) => (
            <Input
              id={id}
              value={imapPort}
              inputMode="numeric"
              mono
              onChange={(event) => setImapPort(event.target.value)}
            />
          )}
        </FormField>
      </div>
      <Switch
        checked={imapSecure}
        onCheckedChange={setImapSecure}
        label={t('hub.sources.mailbox.tls')}
      />
    </>
  );

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
      saving={saving}
      title={mailbox ? t('hub.sources.mailbox.editTitle') : t('hub.sources.mailbox.createTitle')}
    >
      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        <section className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.sources.mailbox.email')} required>
              {({ id }) => (
                <Input
                  id={id}
                  type="email"
                  autoComplete="email"
                  value={emailAddress}
                  onChange={(event) => handleEmailChange(event.target.value)}
                  placeholder="name@example.com"
                />
              )}
            </FormField>
            <FormField
              label={t('hub.sources.mailbox.password')}
              required={!savedAccount}
              hint={savedAccount ? t('common.form.leaveBlankToKeep') : undefined}
            >
              {({ id }) => (
                <SecretInput
                  id={id}
                  autoComplete="off"
                  value={password}
                  onChange={(event) => {
                    setProbeMessage(null);
                    setPassword(event.target.value);
                  }}
                />
              )}
            </FormField>
          </div>
          {providerSummary}
          {isCustom ? customFields : null}
          {verifying ? (
            <p className="text-xs text-fg-muted">{t('hub.sources.mailbox.verifying')}</p>
          ) : probeMessage && probeMessage.text ? (
            <p className={`text-xs ${probeMessage.ok ? 'text-success' : 'text-danger'}`}>
              {probeMessage.text}
            </p>
          ) : null}
          {!savedAccount && !isCustom ? (
            <p className="text-[11px] text-fg-muted">{t('hub.sources.mailbox.authCodeHint')}</p>
          ) : null}
        </section>

        {notificationSummary?.kind === 'complex' ? (
          <p className="text-xs text-fg-muted">
            {t('hub.sources.notify.status.complex', { count: notificationSummary.rules.length })}
          </p>
        ) : (
          <SourceNotificationSection
            draft={notifyDraft}
            onChange={setNotifyDraft}
            destinations={destinations}
            onDestinationCreated={onDestinationCreated}
            isNew={!mailbox && !savedAccount}
            hasExistingRule={notificationSummary?.kind === 'simple'}
            partialSaveError={partialError}
            retrying={saving}
            onRetry={() => {
              void handleRetryNotification();
            }}
          />
        )}

        <details
          className="group rounded-lg border border-border bg-subtle/40"
          open={advancedOpen}
          onToggle={(event) => setAdvancedOpen((event.target as HTMLDetailsElement).open)}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
            <span>{t('hub.sources.mailbox.advanced')}</span>
            <ChevronDown
              className="size-3.5 shrink-0 text-fg-muted transition-transform group-open:rotate-180 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </summary>
          <div className="flex flex-col gap-3 border-t border-border p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField
                label={t('hub.sources.mailbox.name')}
                hint={t('hub.sources.mailbox.nameOptionalHint')}
              >
                {({ id }) => (
                  <Input
                    id={id}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={emailAddress.trim() || 'Personal Inbox'}
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.mailbox.preset')}>
                {({ id }) => (
                  <Select
                    id={id}
                    value={effectivePresetId}
                    options={presets.map((preset) => ({ value: preset.id, label: preset.label }))}
                    onValueChange={(value) => {
                      setManualPreset(true);
                      applyPreset(value);
                    }}
                  />
                )}
              </FormField>
            </div>
            {!isCustom ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
                  <FormField label={t('hub.sources.mailbox.imapHost')} required>
                    {({ id }) => (
                      <Input
                        id={id}
                        value={imapHost}
                        mono
                        onChange={(event) => setImapHost(event.target.value)}
                      />
                    )}
                  </FormField>
                  <FormField label={t('hub.sources.mailbox.imapPort')}>
                    {({ id }) => (
                      <Input
                        id={id}
                        value={imapPort}
                        inputMode="numeric"
                        mono
                        onChange={(event) => setImapPort(event.target.value)}
                      />
                    )}
                  </FormField>
                </div>
                <Switch
                  checked={imapSecure}
                  onCheckedChange={setImapSecure}
                  label={t('hub.sources.mailbox.tls')}
                />
              </>
            ) : null}
            <ProxyFields
              mode={proxyMode}
              url={formProxyUrl}
              onModeChange={setProxyMode}
              onUrlChange={setFormProxyUrl}
              globalUrl={fetchedGlobalProxyUrl}
            />
            {!mailbox ? (
              <FormField label={t('hub.sources.mailbox.firstSync')}>
                {() => (
                  <RadioGroup
                    value={firstSyncPolicy}
                    options={[
                      {
                        value: 'future_only',
                        label: t('hub.sources.mailbox.firstSync.future_only'),
                      },
                      {
                        value: 'latest_n',
                        label: t('hub.sources.mailbox.firstSync.latest_n'),
                      },
                    ]}
                    onValueChange={setFirstSyncPolicy}
                  />
                )}
              </FormField>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Switch
                checked={enabled}
                onCheckedChange={setEnabled}
                label={t('hub.sources.field.enabled')}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={verifying}
                onClick={() => {
                  void handleManualProbe();
                }}
              >
                {t('hub.sources.mailbox.testBtn')}
              </Button>
            </div>
          </div>
        </details>

        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-danger">{error}</p>
          </div>
        ) : null}

        <StickyFormActions>
          <Button type="button" variant="outline" onClick={close} disabled={saving}>
            {t('common.action.cancel')}
          </Button>
          <Button
            type="submit"
            disabled={verifying || (!activePreset && !isCustom)}
            loading={saving}
          >
            {t('hub.sources.mailbox.saveAndVerify')}
          </Button>
        </StickyFormActions>
      </form>
    </Drawer>
  );
}
