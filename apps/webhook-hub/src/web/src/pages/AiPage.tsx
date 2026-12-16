import { useEffect, useState } from 'react';
import {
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
import { Bot, Pencil, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { hubApi, type AiPolicy, type AiProviderAdmin, type AiProviderTestResult } from '../api';
import { providerStatsView } from '../presentation';
import { AiProviderDrawer } from '../components/AiProviderDrawer';
import { AiPolicyDrawer } from '../components/AiPolicyDrawer';
import { AiFailureHistoryPanel } from '../components/AiFailureHistory';
import { customizedPolicySections } from '../ai-policy-model';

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
function languageLabel(responseLanguage: string, t: ReturnType<typeof useI18n>['t']): string {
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

export function AiPage() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<string>('nodes');
  const [providers, setProviders] = useState<AiProviderAdmin[]>([]);
  const [masterEnabled, setMasterEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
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

  const toggleMaster = async (enabled: boolean) => {
    setSwitching(true);
    try {
      const response = await hubApi.updateAiSettings(enabled);
      setMasterEnabled(response.enabled);
      toast.notify({ tone: 'success', title: t('hub.ai.masterUpdated') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setSwitching(false);
    }
  };

  const toggleProvider = async (provider: AiProviderAdmin, enabled: boolean) => {
    setBusyId(provider.id);
    try {
      const response = await hubApi.updateAiProvider(provider.id, { enabled });
      setProviders((prev) => prev.map((row) => (row.id === provider.id ? response.provider : row)));
      toast.notify({ tone: 'success', title: t('hub.ai.savedToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const testProvider = async (provider: AiProviderAdmin) => {
    setTestingId(provider.id);
    try {
      const result = await hubApi.testAiProvider(provider.id);
      setDiagnostic({ provider, result });
      toast.notify({
        tone: result.ok ? 'success' : 'error',
        title: result.ok
          ? t('hub.ai.testOk', { latencyMs: result.latencyMs })
          : t('hub.ai.testFailed', { message: result.error ?? result.status }),
      });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await hubApi.deleteAiProvider(deleting.id);
      setProviders((prev) => prev.filter((row) => row.id !== deleting.id));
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
      cell: (provider) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-[13px] font-medium text-fg">{provider.name}</span>
          <span className="truncate font-mono text-[11px] text-fg-muted">{provider.model}</span>
        </div>
      ),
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
              {t('hub.ai.usage.tokens', { count: view.totalTokens })}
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
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('common.action.delete')}
            onClick={() => setDeleting(provider)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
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
        sticky
      />

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted">
            <Bot className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">{t('hub.ai.masterTitle')}</h2>
              <Badge tone={masterEnabled ? 'success' : 'neutral'} dot>
                {masterEnabled ? t('hub.overview.aiSwitchOn') : t('hub.overview.aiSwitchOff')}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-fg-muted">{t('hub.ai.masterHint')}</p>
          </div>
        </div>
        <Switch
          checked={masterEnabled}
          disabled={switching}
          onCheckedChange={(checked) => {
            void toggleMaster(checked);
          }}
          aria-label={t('hub.overview.aiMasterSwitch')}
        />
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted">
            <Settings2 className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">{t('hub.ai.policy.title')}</h2>
              <Badge tone={policyCustomizedCount > 0 ? 'accent' : 'neutral'}>
                {policyCustomizedCount > 0
                  ? t('hub.ai.policy.customized', { count: policyCustomizedCount })
                  : t('hub.ai.policy.allDefault')}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-fg-muted">{t('hub.ai.policy.description')}</p>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!policy || !policyDefaults}
          onClick={() => setPolicyOpen(true)}
        >
          {t('hub.ai.policy.open')}
        </Button>
      </section>

      <Tabs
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
                  <Skeleton className="h-40 w-full" />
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
            value: 'failures',
            label: t('hub.ai.tabs.failures'),
            content: <AiFailureHistoryPanel />,
          },
        ]}
      />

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
            setDrawerOpen(false);
          }}
        />
      ) : null}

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
