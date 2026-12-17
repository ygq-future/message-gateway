import { useDestinationColumns } from '../components/routing/destination-columns';
import { useCallback, useEffect, useState } from 'react';
import type { ChannelAliasSummary } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Drawer,
  FormField,
  Input,
  PageHeader,
  ResponsiveTable,
  Select,
  StickyFormActions,
  Tabs,
  openModule,
  useI18n,
  useToast,
} from '@mg/ui';
import { ExternalLink, Plus, RefreshCw, Users } from 'lucide-react';
import { hubApi, type GatewayProviderAccount } from '../api';
import { DestinationQuickWizard } from '../components/DestinationQuickWizard';
import { PROVIDER_TYPE_KEYS } from '../components/routing/model';

export function DestinationsPage({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { t } = useI18n();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState('locations');
  const [items, setItems] = useState<ChannelAliasSummary[]>([]);
  const [providers, setProviders] = useState<GatewayProviderAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ruleUsageCount, setRuleUsageCount] = useState<Record<string, number>>({});

  const [wizardOpen, setWizardOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ChannelAliasSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [renameTarget, setRenameTarget] = useState<ChannelAliasSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);

  const [groupDrawerOpen, setGroupDrawerOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ChannelAliasSummary | null>(null);
  const [groupName, setGroupName] = useState('');
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [groupSaving, setGroupSaving] = useState(false);

  const [switchTarget, setSwitchTarget] = useState<ChannelAliasSummary | null>(null);
  const [switchProviderId, setSwitchProviderId] = useState('');
  const [switchingBot, setSwitchingBot] = useState(false);

  const loadAll = useCallback(() => {
    return Promise.all([
      hubApi.listDestinations(),
      hubApi.listGatewayProviders(),
      hubApi.listRoutingRules(),
    ])
      .then(([destRes, providerRes, rulesRes]) => {
        setError(null);
        setItems(destRes.destinations ?? []);
        setOffline(Boolean(destRes.offline || !destRes.ok));
        if (!destRes.ok && destRes.error) setError(destRes.error);
        setProviders(providerRes.accounts ?? []);

        const counts: Record<string, number> = {};
        for (const rule of rulesRes.rules) {
          const aliases =
            rule.targetChannelAliases.length > 0
              ? rule.targetChannelAliases
              : [rule.targetChannelAlias];
          for (const alias of aliases) {
            counts[alias] = (counts[alias] ?? 0) + 1;
          }
        }
        setRuleUsageCount(counts);
      })
      .catch((err: unknown) => {
        setOffline(true);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const destinations = items.filter((item) => item.kind !== 'group');
  const groups = items.filter((item) => item.kind === 'group');

  const testPush = async (dest: ChannelAliasSummary) => {
    if (!dest.id) return;
    setTestingId(dest.id);
    try {
      const res = await hubApi.testDestination(dest.id, {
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

  const toggleEnabled = async (dest: ChannelAliasSummary, enabled: boolean) => {
    if (!dest.id) return;
    setBusyId(dest.id);
    try {
      const fn = dest.kind === 'group' ? hubApi.updateDestinationGroup : hubApi.updateDestination;
      await fn(dest.id, { enabled });
      await loadAll();
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting?.id) return;
    setDeleteBusy(true);
    try {
      await hubApi.deleteDestination(deleting.id);
      setDeleting(null);
      await loadAll();
      toast.notify({ tone: 'success', title: t('hub.ai.deletedToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setDeleteBusy(false);
    }
  };

  const submitRename = async () => {
    if (!renameTarget?.id || !renameValue.trim()) return;
    setRenameSaving(true);
    try {
      await hubApi.updateDestination(renameTarget.id, { displayName: renameValue.trim() });
      setRenameTarget(null);
      await loadAll();
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setRenameSaving(false);
    }
  };

  const openGroupEditor = (group: ChannelAliasSummary | null) => {
    setEditingGroup(group);
    setGroupName(group?.displayName ?? '');
    if (group) {
      const groupTargets = group.allTargets ?? group.targets;
      const matched = destinations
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
      setGroupMembers(matched);
    } else {
      setGroupMembers([]);
    }
    setGroupDrawerOpen(true);
  };

  const saveGroup = async () => {
    if (!groupName.trim() || groupMembers.length === 0) return;
    setGroupSaving(true);
    try {
      if (editingGroup?.id) {
        await hubApi.updateDestinationGroup(editingGroup.id, {
          displayName: groupName.trim(),
          memberAliases: groupMembers,
        });
      } else {
        await hubApi.createDestinationGroup({
          displayName: groupName.trim(),
          enabled: true,
          memberAliases: groupMembers,
        });
      }
      setGroupDrawerOpen(false);
      await loadAll();
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setGroupSaving(false);
    }
  };

  const submitSwitchBot = async () => {
    if (!switchTarget || !switchProviderId) return;
    const bindingId = switchTarget.targets?.[0]?.bindingId;
    if (!bindingId) return;
    setSwitchingBot(true);
    try {
      const res = await hubApi.switchBindingProvider(bindingId, {
        newProviderAccountId: switchProviderId,
        sendTestMessage: true,
      });
      if (!res.ok) {
        toast.notify({ tone: 'error', title: res.error ?? 'Switch failed' });
        return;
      }
      setSwitchTarget(null);
      await loadAll();
      toast.notify({ tone: 'success', title: t('hub.dest.switchBot.success') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setSwitchingBot(false);
    }
  };

  const { destinationColumns, groupColumns } = useDestinationColumns({
    providers,
    busyId,
    testingId,
    toggleEnabled,
    testPush,
    openGroupEditor,
    setSwitchTarget,
    setSwitchProviderId,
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
              disabled={offline || destinations.length === 0}
              leadingIcon={<Users className="size-3.5" />}
              onClick={() => openGroupEditor(null)}
            >
              {t('hub.dest.createGroup')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={offline}
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => setWizardOpen(true)}
            >
              {t('hub.dest.add')}
            </Button>
          </>
        }
        sticky
      />

      {offline ? (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning-soft/45 px-3.5 py-2.5 text-xs"
        >
          <span className="text-fg">
            {error ? `${t('hub.dest.gatewayOffline')} (${error})` : t('hub.dest.gatewayOffline')}
          </span>
          {onOpenSettings ? (
            <Button type="button" size="sm" variant="outline" onClick={onOpenSettings}>
              {t('hub.dest.gatewayOfflineLink')}
            </Button>
          ) : null}
        </section>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={setActiveTab}
        items={[
          {
            value: 'locations',
            label: t('hub.dest.tab.locations', { count: destinations.length }),
            content: (
              <ResponsiveTable
                columns={destinationColumns}
                rows={destinations}
                getRowKey={(row) => row.id ?? row.alias}
                loading={loading}
                caption={t('hub.dest.title')}
                emptyTitle={t('hub.dest.emptyTitle')}
                emptyDescription={t('hub.dest.emptyDesc')}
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
                    disabled={offline || destinations.length === 0}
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

      <details className="group rounded-lg border border-border bg-surface">
        <summary className="flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-xs font-semibold text-fg select-none">
          <span>{t('hub.dest.tab.advanced')}</span>
          <Badge tone="neutral" mono>
            {providers.length}
          </Badge>
        </summary>
        <div className="flex flex-col gap-2 border-t border-border px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-fg-muted">{t('hub.dest.col.bot')}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<ExternalLink className="size-3.5" />}
              onClick={() => openModule('gateway', 'channels')}
            >
              {t('hub.dest.openGatewayAdmin')}
            </Button>
          </div>
          {providers.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {providers.map((bot) => (
                <li
                  key={bot.id}
                  className="flex items-center justify-between gap-2 rounded border border-border bg-subtle/40 px-2.5 py-1.5"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-fg">{bot.name}</span>
                    <Badge tone="neutral">{t(PROVIDER_TYPE_KEYS[bot.providerType])}</Badge>
                  </span>
                  <Badge tone={bot.enabled ? 'success' : 'neutral'}>
                    {bot.enabled ? t('common.status.enabled') : t('common.status.disabled')}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </details>

      <DestinationQuickWizard
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        onCompleted={() => {
          void loadAll();
        }}
      />

      <Drawer
        open={groupDrawerOpen}
        onOpenChange={setGroupDrawerOpen}
        saving={groupSaving}
        title={editingGroup ? t('hub.dest.editGroup') : t('hub.dest.createGroup')}
      >
        <div className="flex flex-col gap-3">
          <FormField label={t('hub.dest.group.name')} required>
            {({ id }) => (
              <Input id={id} value={groupName} onChange={(e) => setGroupName(e.target.value)} />
            )}
          </FormField>
          <FormField label={t('hub.dest.group.members')} required>
            {() => (
              <div className="flex flex-col gap-1.5">
                {destinations.map((dest) => (
                  <Checkbox
                    key={dest.id}
                    checked={groupMembers.includes(dest.alias)}
                    onCheckedChange={(checked) => {
                      setGroupMembers((prev) =>
                        checked
                          ? Array.from(new Set([...prev, dest.alias]))
                          : prev.filter((a) => a !== dest.alias),
                      );
                    }}
                    label={dest.displayName}
                  />
                ))}
              </div>
            )}
          </FormField>
          <StickyFormActions>
            <Button type="button" variant="outline" onClick={() => setGroupDrawerOpen(false)}>
              {t('common.action.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={groupSaving}
              disabled={!groupName.trim() || groupMembers.length === 0}
              onClick={() => {
                void saveGroup();
              }}
            >
              {t('common.action.save')}
            </Button>
          </StickyFormActions>
        </div>
      </Drawer>

      <Drawer
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
        saving={renameSaving}
        title={t('hub.dest.action.rename')}
      >
        <div className="flex flex-col gap-3">
          <FormField label={t('hub.dest.col.name')} required>
            {({ id }) => (
              <Input id={id} value={renameValue} onChange={(e) => setRenameValue(e.target.value)} />
            )}
          </FormField>
          <StickyFormActions>
            <Button type="button" variant="outline" onClick={() => setRenameTarget(null)}>
              {t('common.action.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={renameSaving}
              onClick={() => {
                void submitRename();
              }}
            >
              {t('common.action.save')}
            </Button>
          </StickyFormActions>
        </div>
      </Drawer>

      <Drawer
        open={switchTarget !== null}
        onOpenChange={(open) => {
          if (!open) setSwitchTarget(null);
        }}
        saving={switchingBot}
        title={t('hub.dest.switchBot.title')}
      >
        <div className="flex flex-col gap-3">
          {switchTarget?.targets?.[0] ? (
            <p className="text-xs text-fg-muted">
              {t('hub.dest.switchBot.hint', {
                targetType: switchTarget.targets[0].targetType,
                targetId: switchTarget.targets[0].targetId,
              })}
            </p>
          ) : null}
          <p className="text-xs text-warning">
            {t('hub.dest.switchBot.impact', {
              count: switchTarget ? (ruleUsageCount[switchTarget.alias] ?? 0) : 0,
            })}
          </p>
          <FormField label={t('hub.dest.switchBot.select')} required>
            {({ id }) => {
              const pt = switchTarget?.targets?.[0]?.providerType;
              const opts = providers
                .filter((p) => p.enabled && (!pt || p.providerType === pt))
                .map((p) => ({ value: p.id, label: p.name }));
              return (
                <Select
                  id={id}
                  value={switchProviderId || null}
                  options={opts}
                  onValueChange={setSwitchProviderId}
                />
              );
            }}
          </FormField>
          <StickyFormActions>
            <Button type="button" variant="outline" onClick={() => setSwitchTarget(null)}>
              {t('common.action.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={switchingBot}
              onClick={() => {
                void submitSwitchBot();
              }}
            >
              {t('hub.dest.switchBot.confirm')}
            </Button>
          </StickyFormActions>
        </div>
      </Drawer>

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
