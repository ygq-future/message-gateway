import type { InternalMailbox, MailDedupSettingsResponse } from '@mg/shared/contracts';
import { api } from '../../api';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  FormField,
  Input,
  RadioGroup,
  Skeleton,
  Switch,
  drawerDraftsEqual,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import {
  mailDedupSettingsSchema,
  type MailDedupSettings as MailDedupConfig,
  type MailDedupSettings,
} from '@mg/shared/contracts';
import { Mails, Plus, Trash2, X } from 'lucide-react';

export interface DraftGroup {
  key: string;
  name: string;
  accountIds: string[];
}

export interface DedupDraft {
  enabled: boolean;
  mode: MailDedupConfig['mode'];
  windowMinutes: string;
  scope: MailDedupConfig['scope'];
  groups: DraftGroup[];
  stripForwardHeaders: boolean;
  logDuplicates: boolean;
}

export interface DedupIssue {
  path: readonly PropertyKey[];
  message: string;
}

let groupKeySequence = 0;

function nextGroupKey(): string {
  groupKeySequence += 1;
  return `dedup-group-${groupKeySequence}`;
}

function draftFromSettings(settings: MailDedupConfig): DedupDraft {
  return {
    enabled: settings.enabled,
    mode: settings.mode,
    windowMinutes: String(settings.windowMinutes),
    scope: settings.scope,
    groups: settings.groups.map((group) => ({
      key: nextGroupKey(),
      name: group.name,
      accountIds: [...group.accountIds],
    })),
    stripForwardHeaders: settings.stripForwardHeaders,
    logDuplicates: settings.logDuplicates,
  };
}

function settingsFromDraft(draft: DedupDraft): MailDedupConfig {
  return {
    enabled: draft.enabled,
    mode: draft.mode,
    windowMinutes: Number(draft.windowMinutes.trim()),
    scope: draft.scope,
    groups: draft.groups.map((group) => ({
      name: group.name.trim(),
      accountIds: Array.from(
        new Set(group.accountIds.map((accountId) => accountId.trim()).filter(Boolean)),
      ),
    })),
    stripForwardHeaders: draft.stripForwardHeaders,
    logDuplicates: draft.logDuplicates,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function MailDedupSettings() {
  const { t } = useI18n();
  const toast = useToast();
  const titleId = useId();
  const [data, setData] = useState<MailDedupSettingsResponse | null>(null);
  const [draft, setDraft] = useState<DedupDraft | null>(null);
  const [mailboxes, setMailboxes] = useState<InternalMailbox[]>([]);
  const [mailboxDiscoveryFailed, setMailboxDiscoveryFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const clearInFlightRef = useRef(false);

  const dirty =
    draft !== null && data !== null && !drawerDraftsEqual(settingsFromDraft(draft), data.settings);

  const saveForm = useFormSubmission<[], void>({
    isDirty: dirty,
    allowCleanSubmit: false,
    onSubmit: async () => {
      if (!draft) return;
      const parsed = mailDedupSettingsSchema.safeParse(settingsFromDraft(draft));
      if (!parsed.success) {
        saveForm.setError(issueText(parsed.error.issues[0] ?? { path: [], message: '' }));
        return;
      }
      const response = await api.settings.updateMailDedup(parsed.data);
      setData(response);
      setDraft(draftFromSettings(response.settings));
      toast.notify({ tone: 'success', title: t('hub.settings.dedup.saved') });
    },
    onError: errorMessage,
  });
  const saving = saveForm.submitting;
  const error = saveForm.error;
  const setError = saveForm.setError;

  useEffect(() => {
    let active = true;
    void Promise.allSettled([api.settings.getMailDedup(), api.routing.listMailboxes()]).then(
      ([settingsResult, mailboxResult]) => {
        if (!active) return;
        if (settingsResult.status === 'fulfilled') {
          setData(settingsResult.value);
          setDraft(draftFromSettings(settingsResult.value.settings));
          setError(null);
        } else {
          setError(
            t('hub.settings.dedup.loadFailed', { message: errorMessage(settingsResult.reason) }),
          );
        }
        if (mailboxResult.status === 'fulfilled') {
          setMailboxes(mailboxResult.value.mailboxes);
          setMailboxDiscoveryFailed(false);
        } else {
          setMailboxes([]);
          setMailboxDiscoveryFailed(true);
        }
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [t, reloadKey, setError]);

  const mailboxIds = useMemo(() => new Set(mailboxes.map((mailbox) => mailbox.id)), [mailboxes]);

  const accountGroupIndex = useMemo(() => {
    const index = new Map<string, number>();
    draft?.groups.forEach((group, groupIndex) => {
      group.accountIds.forEach((accountId) => index.set(accountId, groupIndex));
    });
    return index;
  }, [draft?.groups]);

  const patch = (next: Partial<DedupDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...next } : prev));
    setError(null);
  };

  const patchGroup = (groupIndex: number, next: Partial<DraftGroup>) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            groups: prev.groups.map((group, index) =>
              index === groupIndex ? { ...group, ...next } : group,
            ),
          }
        : prev,
    );
    setError(null);
  };

  const addGroup = () => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            groups: [...prev.groups, { key: nextGroupKey(), name: '', accountIds: [] }],
          }
        : prev,
    );
    setError(null);
  };

  const removeGroup = (groupIndex: number) => {
    setDraft((prev) =>
      prev ? { ...prev, groups: prev.groups.filter((_, index) => index !== groupIndex) } : prev,
    );
    setError(null);
  };

  const toggleAccount = (groupIndex: number, accountId: string, checked: boolean) => {
    const group = draft?.groups[groupIndex];
    if (!group) return;
    patchGroup(groupIndex, {
      accountIds: checked
        ? [...group.accountIds, accountId]
        : group.accountIds.filter((id) => id !== accountId),
    });
  };

  const issueText = (issue: DedupIssue): string => {
    const [root, index, field] = issue.path;
    if (root === 'windowMinutes') return t('hub.settings.dedup.error.window');
    if (root === 'groups') {
      if (issue.path.length === 1) return t('hub.settings.dedup.error.groupsRequired');
      if (field === 'name') {
        const group = typeof index === 'number' ? draft?.groups[index] : undefined;
        return issue.message === 'Duplicate group name'
          ? t('hub.settings.dedup.error.duplicateName', { name: group?.name.trim() ?? '' })
          : t('hub.settings.dedup.error.groupName');
      }
      if (field === 'accountIds') {
        return issue.message === 'A mailbox may belong to only one group'
          ? t('hub.settings.dedup.error.accountReused')
          : t('hub.settings.dedup.error.groupMinAccounts', { count: 2 });
      }
    }
    return t('hub.settings.dedup.error.invalid');
  };

  const save = async () => {
    await saveForm.submit();
  };

  const clearRecords = async () => {
    if (clearInFlightRef.current || saveForm.isInFlight()) return;
    clearInFlightRef.current = true;
    setError(null);
    setClearing(true);
    try {
      const response = await api.settings.clearMailDedupRecords();
      setData(response);
      if (!dirty) setDraft(draftFromSettings(response.settings));
      setConfirmClearOpen(false);
      toast.notify({ tone: 'success', title: t('hub.settings.dedup.cleared') });
    } catch (err) {
      setConfirmClearOpen(false);
      setError(errorMessage(err));
    } finally {
      clearInFlightRef.current = false;
      setClearing(false);
    }
  };

  if (loading) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-28 w-full" />
      </section>
    );
  }

  if (!data || !draft) {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <Mails className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('hub.settings.dedup.title')}</h2>
        </div>
        <p role="alert" className="text-xs text-danger">
          {error ?? t('hub.settings.dedup.loadFailed', { message: '' })}
        </p>
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setLoading(true);
              setReloadKey((key) => key + 1);
            }}
          >
            {t('hub.settings.dedup.retry')}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Mails className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id={titleId} className="text-sm font-semibold text-fg">
              {t('hub.settings.dedup.title')}
            </h2>
            <p className="text-xs text-fg-muted">{t('hub.settings.dedup.desc')}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone="neutral" mono title={t('hub.settings.dedup.todayHint')}>
            {t('hub.settings.dedup.today', { count: data.todayCount })}
          </Badge>
          <Switch
            checked={draft.enabled}
            onCheckedChange={(enabled) => patch({ enabled })}
            label={t('hub.settings.dedup.enabled')}
            disabled={saving || clearing}
          />
        </div>
      </div>

      <div className="divide-y divide-border/60">
        <div className="grid grid-cols-1 gap-4 py-3 md:grid-cols-[minmax(0,1fr)_14rem] md:items-start">
          <FormField label={t('hub.settings.dedup.mode')} asGroup>
            {() => (
              <RadioGroup<MailDedupSettings['mode']>
                value={draft.mode}
                options={[
                  {
                    value: 'exact',
                    label: t('hub.settings.dedup.mode.exact'),
                    description: t('hub.settings.dedup.mode.exactDesc'),
                  },
                  {
                    value: 'normalized',
                    label: t('hub.settings.dedup.mode.normalized'),
                    description: t('hub.settings.dedup.mode.normalizedDesc'),
                  },
                ]}
                onValueChange={(mode) => patch({ mode })}
                aria-label={t('hub.settings.dedup.mode')}
              />
            )}
          </FormField>
          <FormField
            label={t('hub.settings.dedup.window')}
            hint={t('hub.settings.dedup.windowHint')}
          >
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                type="numeric"
                inputMode="numeric"
                mono
                value={draft.windowMinutes}
                disabled={saving || clearing}
                onChange={(event) => patch({ windowMinutes: event.target.value })}
              />
            )}
          </FormField>
        </div>

        <div className="flex flex-col gap-3 py-3">
          <FormField label={t('hub.settings.dedup.scope')} asGroup>
            {() => (
              <RadioGroup<MailDedupSettings['scope']>
                value={draft.scope}
                options={[
                  {
                    value: 'all',
                    label: t('hub.settings.dedup.scope.all'),
                    description: t('hub.settings.dedup.scope.allDesc'),
                  },
                  {
                    value: 'account',
                    label: t('hub.settings.dedup.scope.account'),
                    description: t('hub.settings.dedup.scope.accountDesc'),
                  },
                  {
                    value: 'groups',
                    label: t('hub.settings.dedup.scope.groups'),
                    description: t('hub.settings.dedup.scope.groupsDesc'),
                  },
                ]}
                onValueChange={(scope) => patch({ scope })}
                aria-label={t('hub.settings.dedup.scope')}
              />
            )}
          </FormField>

          {draft.scope === 'groups' || draft.groups.length > 0 ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/30 p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-fg">
                    {t('hub.settings.dedup.groups.title')}
                  </h3>
                  <p className="text-[11px] text-fg-muted">{t('hub.settings.dedup.groups.desc')}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  leadingIcon={<Plus className="size-3.5" />}
                  disabled={saving || clearing}
                  onClick={addGroup}
                >
                  {t('hub.settings.dedup.groups.add')}
                </Button>
              </div>

              {draft.scope !== 'groups' ? (
                <p className="text-[11px] text-fg-muted">
                  {t('hub.settings.dedup.groups.inactive')}
                </p>
              ) : null}

              {mailboxDiscoveryFailed ? (
                <p className="text-[11px] text-warning">
                  {t('hub.settings.dedup.groups.discoveryFailed')}
                </p>
              ) : mailboxes.length === 0 ? (
                <p className="text-[11px] text-fg-muted">
                  {t('hub.settings.dedup.groups.noMailboxes')}
                </p>
              ) : null}

              {draft.groups.length === 0 ? (
                <p className="text-xs text-fg-muted">{t('hub.settings.dedup.groups.empty')}</p>
              ) : null}

              {draft.groups.map((group, groupIndex) => {
                const offlineIds = group.accountIds.filter(
                  (accountId) => !mailboxIds.has(accountId),
                );
                return (
                  <div
                    key={group.key}
                    className="flex flex-col gap-2 rounded-md border border-border bg-surface p-2.5"
                  >
                    <div className="flex items-end gap-2">
                      <FormField
                        className="min-w-0 flex-1"
                        label={t('hub.settings.dedup.groups.name')}
                      >
                        {({ id }) => (
                          <Input
                            id={id}
                            value={group.name}
                            maxLength={100}
                            placeholder={t('hub.settings.dedup.groups.namePlaceholder')}
                            disabled={saving || clearing}
                            onChange={(event) =>
                              patchGroup(groupIndex, { name: event.target.value })
                            }
                          />
                        )}
                      </FormField>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t('hub.settings.dedup.groups.remove')}
                        disabled={saving || clearing}
                        onClick={() => removeGroup(groupIndex)}
                      >
                        <Trash2 className="size-3.5 text-danger" />
                      </Button>
                    </div>

                    <span className="text-[11px] font-medium text-fg-muted">
                      {t('hub.settings.dedup.groups.accounts')}
                    </span>

                    {mailboxes.length > 0 ? (
                      <div className="grid max-h-36 grid-cols-1 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                        {mailboxes.map((mailbox) => {
                          const owner = accountGroupIndex.get(mailbox.id) ?? -1;
                          const usedElsewhere = owner >= 0 && owner !== groupIndex;
                          return (
                            <Checkbox
                              key={mailbox.id}
                              checked={group.accountIds.includes(mailbox.id)}
                              disabled={saving || clearing || usedElsewhere}
                              label={mailbox.name}
                              description={
                                usedElsewhere
                                  ? t('hub.settings.dedup.groups.usedIn', {
                                      group:
                                        draft.groups[owner]?.name.trim() ||
                                        t('hub.settings.dedup.groups.unnamed'),
                                    })
                                  : mailbox.emailAddress
                              }
                              onCheckedChange={(checked) =>
                                toggleAccount(groupIndex, mailbox.id, checked)
                              }
                            />
                          );
                        })}
                      </div>
                    ) : null}

                    {offlineIds.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {offlineIds.map((accountId) => (
                          <button
                            key={accountId}
                            type="button"
                            disabled={saving || clearing}
                            aria-label={t('hub.settings.dedup.groups.removeAccount', {
                              account: accountId,
                            })}
                            onClick={() => toggleAccount(groupIndex, accountId, false)}
                            className="inline-flex max-w-full items-center gap-1 rounded-full border border-warning/30 bg-warning-soft px-2 py-1 text-[11px] text-fg hover:text-danger disabled:opacity-50"
                          >
                            <span className="truncate font-mono">{accountId}</span>
                            <span className="shrink-0 text-warning">
                              {t('hub.settings.dedup.groups.offline')}
                            </span>
                            <X aria-hidden="true" className="size-3 shrink-0" />
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              <p className="text-[11px] text-fg-muted">{t('hub.settings.dedup.groups.bypass')}</p>
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2.5 py-3 sm:grid-cols-2">
          <div className="rounded-md border border-border/80 bg-subtle/20 px-3 py-2">
            <Switch
              checked={draft.stripForwardHeaders}
              onCheckedChange={(stripForwardHeaders) => patch({ stripForwardHeaders })}
              label={t('hub.settings.dedup.stripForward')}
              description={t('hub.settings.dedup.stripForwardHint')}
              disabled={saving || clearing}
            />
          </div>
          <div className="rounded-md border border-border/80 bg-subtle/20 px-3 py-2">
            <Switch
              checked={draft.logDuplicates}
              onCheckedChange={(logDuplicates) => patch({ logDuplicates })}
              label={t('hub.settings.dedup.logDuplicates')}
              description={t('hub.settings.dedup.logDuplicatesHint')}
              disabled={saving || clearing}
            />
          </div>
        </div>
      </div>

      {error ? (
        <p role="alert" className="pb-2 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            loading={saving}
            disabled={!dirty || saving || clearing}
            onClick={() => {
              void save();
            }}
          >
            {t('hub.settings.dedup.save')}
          </Button>
          {dirty ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={saving || clearing}
              onClick={() => {
                setDraft(draftFromSettings(data.settings));
                setError(null);
              }}
            >
              {t('hub.settings.dedup.discard')}
            </Button>
          ) : null}
        </div>
        <Button
          size="sm"
          variant="outline"
          leadingIcon={<Trash2 className="size-3.5" />}
          disabled={saving || clearing}
          onClick={() => setConfirmClearOpen(true)}
        >
          {t('hub.settings.dedup.clear')}
        </Button>
      </div>

      <ConfirmDialog
        open={confirmClearOpen}
        onOpenChange={setConfirmClearOpen}
        title={t('hub.settings.dedup.clearTitle')}
        description={t('hub.settings.dedup.clearDesc')}
        confirmLabel={t('hub.settings.dedup.clear')}
        variant="danger"
        loading={clearing}
        onConfirm={clearRecords}
      />
    </section>
  );
}
