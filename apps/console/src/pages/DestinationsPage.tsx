import type { ProviderAccount } from '@mg/shared/contracts';
import { api } from '../api';
import { useDestinationColumns } from '../features/routing/destination-columns';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChannelAliasSummary, PushProviderType } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Select,
  ConfirmDialog,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  ResponsiveTable,
  Tabs,
  useDrawerForm,
  useI18n,
  useToast,
} from '@mg/ui';
import { Plus, RefreshCw, Users } from 'lucide-react';
import { ProviderAccountDrawer } from '../features/chat/ProviderAccountDrawer';
import { BotDestinationsPanel } from '../features/destination/BotDestinationsPanel';
import { DestinationQuickWizard } from '../features/destination/DestinationQuickWizard';
import { buildDestinationOptions } from '../features/routing/selection';

const RENAME_FORM_ID = 'destination-rename-form';
const GROUP_FORM_ID = 'destination-group-form';

export function DestinationsPage() {
  const { t } = useI18n();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState('locations');
  const [items, setItems] = useState<ChannelAliasSummary[]>([]);
  const [providers, setProviders] = useState<ProviderAccount[]>([]);
  const [globalProxyUrl, setGlobalProxyUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardProviderId, setWizardProviderId] = useState<string | undefined>(undefined);
  const [providerDrawerOpen, setProviderDrawerOpen] = useState(false);
  const [providerDrawerType, setProviderDrawerType] = useState<PushProviderType>('telegram');
  const [editingProvider, setEditingProvider] = useState<ProviderAccount | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChannelAliasSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [renameTarget, setRenameTarget] = useState<ChannelAliasSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const [groupDrawerOpen, setGroupDrawerOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ChannelAliasSummary | null>(null);
  const [groupName, setGroupName] = useState('');
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [groupBaseline, setGroupBaseline] = useState<{ name: string; members: string[] }>({
    name: '',
    members: [],
  });

  const loadAll = useCallback(async () => {
    try {
      const [destRes, providerRes, settingsRes] = await Promise.all([
        api.chat.listDestinations(),
        api.chat.listProviders(),
        api.chat.getSettings(),
      ]);
      setItems(destRes.destinations ?? []);
      setError(!destRes.ok && destRes.error ? destRes.error : null);
      setProviders(providerRes.accounts ?? []);
      setGlobalProxyUrl(settingsRes.settings.defaultProxyUrl);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([
      api.chat.listDestinations(),
      api.chat.listProviders(),
      api.chat.getSettings(),
    ])
      .then(([destRes, providerRes, settingsRes]) => {
        if (!active) return;
        setItems(destRes.destinations ?? []);
        setError(!destRes.ok && destRes.error ? destRes.error : null);
        setProviders(providerRes.accounts ?? []);
        setGlobalProxyUrl(settingsRes.settings.defaultProxyUrl);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const destinations = items.filter((item) => item.kind !== 'group');
  const groups = items.filter((item) => item.kind === 'group');

  const renameKey = renameTarget
    ? `hub:dest-rename:${renameTarget.id ?? renameTarget.alias}`
    : 'hub:dest-rename:closed';
  const renameBaseline = useMemo(() => ({ name: renameTarget?.displayName ?? '' }), [renameTarget]);
  const renameForm = useDrawerForm({
    draftKey: renameKey,
    open: renameTarget !== null,
    isNew: false,
    baseline: renameBaseline,
    value: { name: renameValue },
    onInitialize: (initial) => setRenameValue(initial.name),
    onClose: () => setRenameTarget(null),
    onSubmit: async () => {
      if (!renameTarget?.id || !renameValue.trim()) return;
      const updated = await api.chat.updateDestination(renameTarget.id, {
        displayName: renameValue.trim(),
      });
      renameForm.markSaved({ name: updated.destination.displayName });
      setRenameTarget(null);
      await loadAll();
    },
    onError: (err) => {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
      return null;
    },
  });

  const groupKey = editingGroup
    ? `hub:dest-group:${editingGroup.id ?? editingGroup.alias}`
    : 'hub:dest-group:new';
  const groupBaselineValue = useMemo(
    () => ({ name: groupBaseline.name, members: [...groupBaseline.members].sort() }),
    [groupBaseline],
  );
  const groupValue = useMemo(
    () => ({ name: groupName, members: [...groupMembers].sort() }),
    [groupName, groupMembers],
  );
  const groupForm = useDrawerForm({
    draftKey: groupKey,
    open: groupDrawerOpen,
    isNew: editingGroup === null,
    baseline: groupBaselineValue,
    value: groupValue,
    onInitialize: (initial) => {
      setGroupName(initial.name);
      setGroupMembers(initial.members);
    },
    onClose: () => setGroupDrawerOpen(false),
    onSubmit: async () => {
      if (!groupName.trim() || groupMembers.length === 0) return;
      if (editingGroup?.id) {
        await api.chat.updateDestinationGroup(editingGroup.id, {
          displayName: groupName.trim(),
          memberAliases: groupMembers,
        });
      } else {
        await api.chat.createDestinationGroup({
          displayName: groupName.trim(),
          enabled: true,
          memberAliases: groupMembers,
        });
      }
      groupForm.markSaved({ name: groupName.trim(), members: [...groupMembers].sort() });
      setGroupDrawerOpen(false);
      await loadAll();
    },
    onError: (err) => {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
      return null;
    },
  });

  const testPush = async (dest: ChannelAliasSummary) => {
    if (!dest.id) return;
    setTestingId(dest.id);
    try {
      const res = await api.chat.testDestination(dest.id, {
        title: 'Message Gateway Test',
        content: `Test notification for ${dest.displayName}`,
      });
      if (res.ok) {
        toast.notify({
          tone: 'success',
          title: t('hub.dest.testSuccess', {
            name: dest.displayName,
            latencyMs: res.latencyMs ?? 0,
          }),
        });
      } else {
        toast.notify({
          tone: 'error',
          title: t('hub.dest.testFailed', { error: res.error ?? 'Failed' }),
        });
      }
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.dest.testFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setTestingId(null);
    }
  };

  const toggleInFlightRef = useRef(new Set<string>());

  const toggleEnabled = async (dest: ChannelAliasSummary, enabled: boolean) => {
    if (!dest.id || toggleInFlightRef.current.has(dest.id) || enabled === dest.enabled) return;
    toggleInFlightRef.current.add(dest.id);
    setBusyId(dest.id);
    try {
      const fn =
        dest.kind === 'group' ? api.chat.updateDestinationGroup : api.chat.updateDestination;
      await fn(dest.id, { enabled });
      await loadAll();
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      toggleInFlightRef.current.delete(dest.id);
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting?.id) return;
    setDeleteBusy(true);
    try {
      await api.chat.deleteDestination(deleting.id);
      setDeleting(null);
      await loadAll();
      toast.notify({ tone: 'success', title: t('hub.ai.deletedToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setDeleteBusy(false);
    }
  };

  const openGroupEditor = (group: ChannelAliasSummary | null) => {
    const baselineName = group?.displayName ?? '';
    let baselineMembers: string[] = [];
    if (group) {
      const groupTargets = group.allTargets ?? group.targets;
      baselineMembers = destinations
        .filter((dest) => {
          const dt = dest.targets[0];
          if (!dt) return false;
          return groupTargets.some(
            (gt) =>
              gt.targetType === dt.targetType &&
              gt.targetId === dt.targetId &&
              (!dt.providerAccountId ||
                !gt.providerAccountId ||
                gt.providerAccountId === dt.providerAccountId),
          );
        })
        .map((dest) => dest.alias);
    }
    setEditingGroup(group);
    setGroupBaseline({ name: baselineName, members: baselineMembers });
    setGroupName(baselineName);
    setGroupMembers(baselineMembers);
    setGroupDrawerOpen(true);
  };

  const { groupColumns } = useDestinationColumns({
    busyId,
    testingId,
    toggleEnabled,
    testPush,
    openGroupEditor,
    setRenameTarget,
    setRenameValue,
    setDeleting,
  });

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title={t('hub.dest.title')}
        meta={
          <Badge tone="neutral" mono>
            {destinations.length + groups.length}
          </Badge>
        }
        actions={
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t('common.action.refresh')}
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={loading}
              onClick={() => {
                void loadAll();
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={destinations.length === 0}
              leadingIcon={<Users className="size-3.5" />}
              onClick={() => openGroupEditor(null)}
            >
              {t('hub.dest.createGroup')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setWizardProviderId(undefined);
                setWizardOpen(true);
              }}
            >
              {t('hub.dest.add')}
            </Button>
          </>
        }
        sticky
      />

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        actions={
          activeTab === 'locations' ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setEditingProvider(null);
                setProviderDrawerType('telegram');
                setProviderDrawerOpen(true);
              }}
            >
              {t('gateway.providers.addAccount')}
            </Button>
          ) : null
        }
        items={[
          {
            value: 'locations',
            label: t('hub.dest.tab.locations', { count: destinations.length }),
            content: (
              <BotDestinationsPanel
                providers={providers}
                destinations={destinations}
                loading={loading}
                busyDestId={busyId}
                testingDestId={testingId}
                onRefresh={loadAll}
                onEditProvider={(account) => {
                  setEditingProvider(account);
                  setProviderDrawerType(account.providerType);
                  setProviderDrawerOpen(true);
                }}
                onBindProvider={(account) => {
                  setWizardProviderId(account.id);
                  setWizardOpen(true);
                }}
                onAddDestination={() => {
                  setWizardProviderId(undefined);
                  setWizardOpen(true);
                }}
                onToggleDestEnabled={toggleEnabled}
                onTestDest={testPush}
                onRenameDest={(dest) => {
                  setRenameTarget(dest);
                  setRenameValue(dest.displayName);
                }}
                onDeleteDest={setDeleting}
              />
            ),
          },
          {
            value: 'groups',
            label: t('hub.dest.tab.groups', { count: groups.length }),
            content: (
              <ResponsiveTable
                columns={groupColumns}
                rows={groups}
                getRowKey={(row) => row.id ?? row.alias}
                loading={loading}
                caption={t('hub.dest.tab.groups', { count: groups.length })}
                emptyTitle={t('hub.dest.createGroup')}
                emptyDescription={t('hub.dest.subtitle')}
                emptyAction={
                  <Button
                    type="button"
                    variant="outline"
                    disabled={destinations.length === 0}
                    onClick={() => openGroupEditor(null)}
                  >
                    {t('hub.dest.createGroup')}
                  </Button>
                }
              />
            ),
          },
        ]}
      />

      <ProviderAccountDrawer
        open={providerDrawerOpen}
        onOpenChange={setProviderDrawerOpen}
        editingAccount={editingProvider}
        defaultType={providerDrawerType}
        globalProxyUrl={globalProxyUrl}
        onSaved={async () => {
          await loadAll();
          toast.notify({ tone: 'success', title: t('gateway.providers.savedToast') });
        }}
      />

      <DestinationQuickWizard
        open={wizardOpen}
        onOpenChange={(open) => {
          setWizardOpen(open);
          if (!open) setWizardProviderId(undefined);
        }}
        initialProviderId={wizardProviderId}
        onCompleted={() => {
          setWizardProviderId(undefined);
          void loadAll();
        }}
      />

      <FormDrawer
        open={groupDrawerOpen}
        onOpenChange={setGroupDrawerOpen}
        onClose={groupForm.close}
        formId={GROUP_FORM_ID}
        saving={groupForm.submitting}
        submitDisabled={!groupForm.canSubmit || !groupName.trim() || groupMembers.length === 0}
        title={editingGroup ? t('hub.dest.editGroup') : t('hub.dest.createGroup')}
      >
        <form
          id={GROUP_FORM_ID}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void groupForm.submit();
          }}
        >
          <FormField label={t('hub.dest.group.name')} required>
            {({ id }) => (
              <Input id={id} value={groupName} onChange={(e) => setGroupName(e.target.value)} />
            )}
          </FormField>
          <FormField label={t('hub.dest.group.members')} required>
            {({ id }) => (
              <Select
                id={id}
                multiple
                searchable
                options={buildDestinationOptions(destinations, t)}
                value={groupMembers}
                onValueChange={setGroupMembers}
                disabled={groupForm.submitting}
                aria-label={t('hub.dest.group.members')}
              />
            )}
          </FormField>
        </form>
      </FormDrawer>

      <FormDrawer
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) renameForm.close();
        }}
        onClose={renameForm.close}
        formId={RENAME_FORM_ID}
        saving={renameForm.submitting}
        submitDisabled={!renameForm.canSubmit || !renameValue.trim()}
        title={t('hub.dest.action.rename')}
      >
        <form
          id={RENAME_FORM_ID}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void renameForm.submit();
          }}
        >
          <FormField label={t('hub.dest.col.name')} required>
            {({ id }) => (
              <Input id={id} value={renameValue} onChange={(e) => setRenameValue(e.target.value)} />
            )}
          </FormField>
        </form>
      </FormDrawer>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t('hub.dest.action.delete')}
        description={t('hub.dest.deleteConfirm', { name: deleting?.displayName ?? '' })}
        variant="danger"
        loading={deleteBusy}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
