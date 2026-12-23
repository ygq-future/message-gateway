import { useEffect, useRef, useState } from 'react';
import {
  DrawerPresence,
  Badge,
  Button,
  CodeBlock,
  ConfirmDialog,
  PageHeader,
  ResponsiveTable,
  Skeleton,
  Switch,
  Tabs,
  useI18n,
  useToast,
  type TableColumn,
} from '@mg/ui';
import { PROXY_UNAVAILABLE_CODE } from '@mg/shared/contracts';
import { Bot, FlaskConical, Pencil, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import {
  formatTimestamp,
  hubApi,
  type AiPolicy,
  type AiProviderAdmin,
  type AiProviderTestResult,
  type AiReadinessState,
} from '../api';
import { useAiReadiness } from '../features/ai/ai-readiness-context';
import { providerStatsView } from '../shared/presentation';
import { AiProviderDrawer } from '../features/ai/AiProviderDrawer';
import { AiPolicyDrawer } from '../features/ai/AiPolicyDrawer';
import { AiFailureHistoryPanel } from '../features/ai/AiFailureHistory';
import { SystemOnePanel } from '../features/ai/SystemOnePanel';
import type { TranslateFn } from '@mg/ui';

const EXPECTED_JSON = `{
  "shouldNotify": true,
  "urgency": "normal",
  "category": "work",
  "title": "Short headline",
  "summary": "placeholder-safe summary",
  "keyPoints": ["deploy finished"],
  "actions": ["verify the release"],
  "reason": "classification reason",
  "tags": ["deploy"]
}`;

/** Preset labels come from the typed dictionary; anything else is the operator's own guidance. */
function languageLabel(responseLanguage: string, t: TranslateFn): string {
  switch (responseLanguage) {
    case 'zh-CN':
      return t('hub.ai.language.zh-CN');
    case 'zh-TW':
      return t('hub.ai.language.zh-TW');
    case 'en':
      return t('hub.ai.language.en');
    case 'ja':
      return t('hub.ai.language.ja');
    case 'ko':
      return t('hub.ai.language.ko');
    case 'original':
      return t('hub.ai.language.original');
    default:
      return responseLanguage;
  }
}
import { customizedPolicySections } from '../features/ai/ai-policy-model';

export function AiPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const { readiness, canEnableMaster, refresh: refreshReadiness } = useAiReadiness();
  const [activeTab, setActiveTab] = useState<string>('nodes');
  const [providers, setProviders] = useState<AiProviderAdmin[]>([]);
  const [masterEnabled, setMasterEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [diagnostic, setDiagnostic] = useState<{
    provider: AiProviderAdmin;
    result: AiProviderTestResult;
  } | null>(null);
  const [policy, setPolicy] = useState<AiPolicy | null>(null);
  const [policyDefaults, setPolicyDefaults] = useState<AiPolicy | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AiProviderAdmin | null>(null);
  const [deleting, setDeleting] = useState<AiProviderAdmin | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const loadProviders = () => {
    setLoading(true);
    setError(null);
    void Promise.all([hubApi.listAiProviders(), hubApi.getAiSettings(), hubApi.getAiPolicy()])
      .then(([list, settings, policyResponse]) => {
        setProviders(list.providers);
        setMasterEnabled(settings.enabled);
        setPolicy(policyResponse.policy);
        setPolicyDefaults(policyResponse.defaults);
      })
      .catch((err: unknown) =>
        setError(
          t('hub.ai.loadFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        ),
      )
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let active = true;
    Promise.all([hubApi.listAiProviders(), hubApi.getAiSettings(), hubApi.getAiPolicy()])
      .then(([list, settings, policyResponse]) => {
        if (!active) return;
        setProviders(list.providers);
        setMasterEnabled(settings.enabled);
        setPolicy(policyResponse.policy);
        setPolicyDefaults(policyResponse.defaults);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.ai.loadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const masterInFlightRef = useRef(false);
  const providerBusyRef = useRef(new Set<string>());

  const toggleMaster = async (enabled: boolean) => {
    if (masterInFlightRef.current || enabled === masterEnabled) return;
    masterInFlightRef.current = true;
    setSwitching(true);
    try {
      const response = await hubApi.updateAiSettings(enabled);
      setMasterEnabled(response.enabled);
      await refreshReadiness();
      toast.notify({ tone: 'success', title: t('hub.ai.masterUpdated') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      masterInFlightRef.current = false;
      setSwitching(false);
    }
  };

  const toggleProvider = async (provider: AiProviderAdmin, enabled: boolean) => {
    if (providerBusyRef.current.has(provider.id) || enabled === provider.enabled) return;
    providerBusyRef.current.add(provider.id);
    setBusyId(provider.id);
    try {
      const response = await hubApi.updateAiProvider(provider.id, { enabled });
      setProviders((prev) => prev.map((row) => (row.id === provider.id ? response.provider : row)));
      await refreshReadiness();
      toast.notify({ tone: 'success', title: t('hub.ai.savedToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      providerBusyRef.current.delete(provider.id);
      setBusyId(null);
    }
  };

  const testProvider = async (provider: AiProviderAdmin) => {
    setTestingId(provider.id);
    try {
      const result = await hubApi.testAiProvider(provider.id);
      if (result.provider) {
        const updated = result.provider;
        setProviders((prev) => prev.map((row) => (row.id === provider.id ? updated : row)));
      } else {
        loadProviders();
      }
      await refreshReadiness();
      setDiagnostic({ provider: result.provider ?? provider, result });
      const failureMessage =
        result.code === PROXY_UNAVAILABLE_CODE
          ? t('hub.ai.proxyUnavailable')
          : (result.error ?? result.status);
      toast.notify({
        tone: result.ok ? 'success' : 'error',
        title: result.ok
          ? t('hub.ai.testOk', { latencyMs: result.latencyMs })
          : t('hub.ai.testFailed', { message: failureMessage }),
      });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingId(null);
    }
  };

  const testAll = async () => {
    setTestingAll(true);
    try {
      const response = await hubApi.testAllAiProviders();
      setProviders(response.providers);
      await refreshReadiness();
      toast.notify({
        tone: 'info',
        title: t('hub.ai.testAllDone', { tested: response.results.length }),
      });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingAll(false);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await hubApi.deleteAiProvider(deleting.id);
      setProviders((prev) => prev.filter((row) => row.id !== deleting.id));
      await refreshReadiness();
      toast.notify({ tone: 'success', title: t('hub.ai.deletedToast') });
      setDeleting(null);
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setDeleteBusy(false);
    }
  };

  const policyCustomizedCount =
    policy && policyDefaults ? customizedPolicySections(policy, policyDefaults).length : 0;

  const columns: TableColumn<AiProviderAdmin>[] = [
    {
      key: 'name',
      header: t('hub.ai.col.name'),
      mobilePrimary: true,
      cell: (provider) => {
        const testTone =
          provider.testState === 'passed'
            ? 'success'
            : provider.testState === 'failed'
              ? 'danger'
              : provider.testState === 'stale'
                ? 'warning'
                : 'neutral';
        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-[13px] font-medium text-fg">{provider.name}</span>
              <Badge tone={testTone} dot>
                {t(`hub.ai.testState.${provider.testState}`)}
              </Badge>
            </div>
            <span className="truncate font-mono text-[11px] text-fg-muted">{provider.model}</span>
            {provider.lastTestAt ? (
              <span className="truncate text-[11px] text-fg-subtle">
                {provider.lastTestStatus === 'ok'
                  ? t('hub.ai.lastTestMeta', {
                      time: formatTimestamp(provider.lastTestAt, locale),
                      latencyMs: provider.lastTestLatencyMs ?? 0,
                    })
                  : t('hub.ai.lastTestFailedMeta', {
                      time: formatTimestamp(provider.lastTestAt, locale),
                      error: provider.lastTestError ?? provider.lastTestStatus ?? 'error',
                    })}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'endpoint',
      header: t('hub.ai.col.endpoint'),
      mono: true,
      hideOnMobile: true,
      cell: (provider) => <span className="truncate">{provider.baseUrl}</span>,
    },
    {
      key: 'language',
      header: t('hub.ai.col.language'),
      hideOnMobile: true,
      cell: (provider) => (
        <span className="truncate text-xs text-fg-muted">
          {languageLabel(provider.responseLanguage, t)}
        </span>
      ),
    },
    {
      key: 'timeout',
      header: t('hub.ai.col.timeout'),
      mono: true,
      hideOnMobile: true,
      cell: (provider) => <span className="truncate text-xs">{provider.timeoutMs / 1000}s</span>,
    },
    {
      key: 'usage',
      header: t('hub.ai.col.usage'),
      mono: true,
      cell: (provider) => {
        const view = providerStatsView(provider.stats, locale);
        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-[13px] font-medium text-fg tabular-nums">
              {t('hub.ai.usage.analyses', { count: view.analysisCount })}
            </span>
            <span className="truncate text-[11px] text-fg-muted tabular-nums">
              <span title={view.totalTokensExact} aria-label={view.totalTokensExact}>
                {t('hub.ai.usage.tokens', { count: view.totalTokens })}
              </span>
              {view.successPercent
                ? ` · ${t('hub.ai.usage.rate', { rate: view.successPercent })}`
                : ''}
            </span>
          </div>
        );
      },
    },
    {
      key: 'priority',
      header: t('hub.ai.col.priority'),
      mono: true,
      cell: (provider) => provider.priority,
    },
    {
      key: 'status',
      header: t('hub.ai.col.status'),
      cell: (provider) => (
        <Switch
          checked={provider.enabled}
          disabled={busyId === provider.id}
          onCheckedChange={(checked) => {
            void toggleProvider(provider, checked);
          }}
          aria-label={`${provider.name} ${t('hub.ai.field.enabled')}`}
        />
      ),
    },
    {
      key: 'actions',
      header: t('hub.ai.col.actions'),
      isAction: true,
      cell: (provider) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="outline"
            loading={testingId === provider.id}
            onClick={() => {
              void testProvider(provider);
            }}
          >
            {testingId === provider.id ? t('hub.ai.testing') : t('hub.ai.test')}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.edit')}
            onClick={() => {
              setEditing(provider);
              setDrawerOpen(true);
            }}
          >
            <Pencil className="size-3.5 text-accent" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            onClick={() => setDeleting(provider)}
          >
            <Trash2 className="size-3.5 text-danger" />
          </Button>
        </div>
      ),
    },
  ];

  const isFailureTab = activeTab === 'failures';
  const isNodesTab = activeTab === 'nodes';

  return (
    <div
      className={
        isFailureTab
          ? 'flex max-h-(--mg-main-max-h) flex-col gap-3 overflow-hidden'
          : 'flex flex-col gap-4'
      }
    >
      <div className="shrink-0">
        <PageHeader
          title={t('hub.ai.title')}
          meta={
            <Badge tone="neutral" mono>
              {t('hub.ai.providerCount', { count: providers.length })}
            </Badge>
          }
          actions={
            <>
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<FlaskConical className="size-3.5" />}
                loading={testingAll}
                disabled={providers.every((p) => !p.enabled)}
                onClick={() => {
                  void testAll();
                }}
              >
                {testingAll ? t('hub.ai.testingAll') : t('hub.ai.testAll')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<RefreshCw className="size-3.5" />}
                loading={loading}
                onClick={loadProviders}
              >
                {t('common.action.refresh')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                leadingIcon={<Plus className="size-3.5" />}
                onClick={() => {
                  setEditing(null);
                  setDrawerOpen(true);
                }}
              >
                {t('hub.ai.add')}
              </Button>
            </>
          }
          sticky={!isFailureTab}
        />
      </div>

      {error ? (
        <p role="alert" className="shrink-0 text-xs text-danger">
          {error}
        </p>
      ) : null}

      {isNodesTab ? (
        <>
          {readiness && readiness.affectedRuleCount > 0 && !readiness.canEnableMaster ? (
            <AiAffectedRulesBanner
              readiness={readiness}
              providers={providers}
              testingAll={testingAll}
              onTestAll={() => {
                void testAll();
              }}
            />
          ) : null}

          <AiMasterSwitchCard
            masterEnabled={masterEnabled}
            canEnableMaster={canEnableMaster}
            switching={switching}
            onToggle={(checked) => {
              void toggleMaster(checked);
            }}
          />

          <section className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-surface p-3.5">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted sm:row-span-2">
              <Settings2 className="size-4" aria-hidden="true" />
            </span>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h2 className="text-sm font-semibold text-fg">{t('hub.ai.policy.title')}</h2>
              <Badge tone={policyCustomizedCount > 0 ? 'accent' : 'neutral'}>
                {policyCustomizedCount > 0
                  ? t('hub.ai.policy.customized', { count: policyCustomizedCount })
                  : t('hub.ai.policy.allDefault')}
              </Badge>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0 whitespace-nowrap sm:row-span-2 sm:self-center"
              disabled={!policy || !policyDefaults}
              onClick={() => setPolicyOpen(true)}
            >
              {t('hub.ai.policy.open')}
            </Button>
            <p className="col-span-full text-xs text-fg-muted sm:col-span-1 sm:col-start-2">
              {t('hub.ai.policy.description')}
            </p>
          </section>
        </>
      ) : null}

      <Tabs
        fill={isFailureTab}
        value={activeTab}
        onValueChange={setActiveTab}
        items={[
          {
            value: 'nodes',
            label: t('hub.ai.tabs.nodes'),
            badge: providers.length,
            content: (
              <div className="flex flex-col gap-4">
                {loading ? (
                  <Skeleton className="mg-fade h-40 w-full" />
                ) : (
                  <ResponsiveTable
                    columns={columns}
                    rows={providers}
                    getRowKey={(provider) => provider.id}
                    caption={t('hub.ai.title')}
                    emptyTitle={t('hub.ai.emptyTitle')}
                    emptyDescription={t('hub.ai.emptyDesc')}
                    emptyAction={
                      <Button
                        variant="primary"
                        leadingIcon={<Plus className="size-3.5" />}
                        onClick={() => {
                          setEditing(null);
                          setDrawerOpen(true);
                        }}
                      >
                        {t('hub.ai.add')}
                      </Button>
                    }
                    mobileStatusKey="status"
                  />
                )}

                {!loading && providers.length > 0 ? (
                  <p className="text-xs text-fg-muted">{t('hub.ai.usage.hint')}</p>
                ) : null}

                {diagnostic ? (
                  <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-fg">
                          {t('hub.ai.testDiagnosticTitle')}
                        </h2>
                        <p className="mt-0.5 text-xs text-fg-muted">
                          {t('hub.ai.testDiagnosticHint')}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="accent" mono>
                          {diagnostic.provider.name}
                        </Badge>
                        <Badge tone={diagnostic.result.ok ? 'success' : 'danger'} dot>
                          {diagnostic.result.ok
                            ? t('hub.ai.testOk', { latencyMs: diagnostic.result.latencyMs })
                            : t('hub.ai.testFailed', {
                                message: diagnostic.result.error ?? diagnostic.result.status,
                              })}
                        </Badge>
                      </div>
                    </div>
                    <CodeBlock
                      label={t('hub.ai.schemaTitle')}
                      code={EXPECTED_JSON}
                      language="json"
                    />
                  </section>
                ) : null}
              </div>
            ),
          },
          {
            value: 'fast-path',
            label: t('hub.ai.tabs.fastPath'),
            content: <SystemOnePanel />,
          },
          {
            value: 'failures',
            label: t('hub.ai.tabs.failures'),
            content: <AiFailureHistoryPanel />,
          },
        ]}
      />

      <DrawerPresence>
        {drawerOpen ? (
          <AiProviderDrawer
            key={editing?.id ?? 'new'}
            open={drawerOpen}
            provider={editing}
            onOpenChange={setDrawerOpen}
            onSaved={(saved) => {
              setProviders((prev) => {
                const index = prev.findIndex((row) => row.id === saved.id);
                if (index === -1) return [...prev, saved];
                return prev.map((row) => (row.id === saved.id ? saved : row));
              });
              void refreshReadiness();
              setDrawerOpen(false);
            }}
          />
        ) : null}
      </DrawerPresence>

      {policy && policyDefaults ? (
        <AiPolicyDrawer
          open={policyOpen}
          policy={policy}
          defaults={policyDefaults}
          onOpenChange={setPolicyOpen}
          onSaved={(saved) => {
            setPolicy(saved);
            setPolicyOpen(false);
          }}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t('common.action.delete')}
        description={t('hub.ai.deleteConfirm', { name: deleting?.name ?? '' })}
        variant="danger"
        loading={deleteBusy}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function AiAffectedRulesBanner({
  readiness,
  providers,
  testingAll,
  onTestAll,
}: {
  readiness: AiReadinessState;
  providers: AiProviderAdmin[];
  testingAll: boolean;
  onTestAll: () => void;
}) {
  const { t } = useI18n();
  return (
    <section
      role="status"
      className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning-soft/45 p-3.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-fg">
          {t('hub.ai.affectedRulesTitle', { count: readiness.affectedRuleCount })}
        </span>
        <Button
          size="sm"
          variant="outline"
          loading={testingAll}
          disabled={providers.every((p) => !p.enabled)}
          onClick={onTestAll}
        >
          {t('hub.ai.testAll')}
        </Button>
      </div>
      <p className="text-[11px] text-fg-muted">{t('hub.ai.affectedRulesDesc')}</p>
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        {readiness.affectedRules.map((rule) => (
          <Badge key={rule.id} tone="warning">
            {rule.name}
          </Badge>
        ))}
      </div>
    </section>
  );
}

function AiMasterSwitchCard({
  masterEnabled,
  canEnableMaster,
  switching,
  onToggle,
}: {
  masterEnabled: boolean;
  canEnableMaster: boolean;
  switching: boolean;
  onToggle: (checked: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <section className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-surface p-3.5">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted sm:row-span-2">
        <Bot className="size-4" aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-sm font-semibold text-fg">{t('hub.ai.masterTitle')}</h2>
        <Badge tone={masterEnabled ? 'success' : 'neutral'} dot>
          {masterEnabled ? t('hub.overview.aiSwitchOn') : t('hub.overview.aiSwitchOff')}
        </Badge>
      </div>
      <div className="shrink-0 sm:row-span-2 sm:self-center">
        <Switch
          checked={masterEnabled}
          disabled={switching || (!masterEnabled && !canEnableMaster)}
          onCheckedChange={onToggle}
          aria-label={t('hub.overview.aiMasterSwitch')}
        />
      </div>
      <p className="col-span-full text-xs text-fg-muted sm:col-span-1 sm:col-start-2">
        {!masterEnabled && !canEnableMaster
          ? t('hub.ai.masterBlockedHint')
          : t('hub.ai.masterHint')}
      </p>
    </section>
  );
}
