import { useEffect, useState } from 'react';
import {
  DrawerPresence,
  AutoHeight,
  Badge,
  Button,
  ConfirmDialog,
  DiffHighlight,
  PageHeader,
  Skeleton,
  Switch,
  Tabs,
  Textarea,
  useI18n,
  useToast,
} from '@mg/ui';
import { Plus, RefreshCw } from 'lucide-react';
import { ListPresence, ListItem } from '@mg/ui';
import {
  hubApi,
  type RedactionCategory,
  type RedactionRule,
  type RedactionTestResult,
} from '../api';
import { placeholderSegments } from '../presentation';
import { RedactionRuleDrawer } from '../components/RedactionRuleDrawer';
import { GuardCard } from '../components/GuardCard';
import { RedactionHistoryPanel } from '../components/RedactionHistory';

const CATEGORIES: ReadonlyArray<RedactionCategory> = ['gitleaks', 'cn_privacy', 'custom'];

export function RedactionPage() {
  const { t } = useI18n();
  const toast = useToast();
  const [rules, setRules] = useState<RedactionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<RedactionRule | null>(null);
  const [deleting, setDeleting] = useState<RedactionRule | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [sample, setSample] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<RedactionTestResult | null>(null);
  const [testedSample, setTestedSample] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<string>('gitleaks');

  useEffect(() => {
    let active = true;
    hubApi
      .listRedactionRules()
      .then((response) => {
        if (active) setRules(response.rules);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.redaction.loadFailed', {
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

  useEffect(() => {
    if (sample.trim().length === 0) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setTesting(true);
      setTestError(null);
      hubApi
        .testRedaction(sample)
        .then((result) => {
          if (active) {
            setTestResult(result);
            setTestedSample(sample);
          }
        })
        .catch((err: unknown) => {
          if (active) {
            setTestError(
              t('hub.redaction.tester.error', {
                message: err instanceof Error ? err.message : String(err),
              }),
            );
          }
        })
        .finally(() => {
          if (active) setTesting(false);
        });
    }, 350);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [sample, t]);

  const toggleRule = async (rule: RedactionRule, enabled: boolean) => {
    setBusyId(rule.id);
    try {
      const response = await hubApi.updateRedactionRule(rule.id, { enabled });
      setRules((prev) => prev.map((row) => (row.id === rule.id ? response.rule : row)));
      toast.notify({ tone: 'success', title: t('hub.redaction.toggleToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const deleteRule = async (rule: RedactionRule) => {
    setBusyId(rule.id);
    try {
      await hubApi.deleteRedactionRule(rule.id);
      setRules((prev) => prev.filter((row) => row.id !== rule.id));
      toast.notify({ tone: 'success', title: t('hub.redaction.deletedToast') });
    } catch (err) {
      toast.notify({ tone: 'error', title: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const groupTitle: Record<RedactionCategory, string> = {
    gitleaks: t('hub.redaction.group.gitleaks'),
    cn_privacy: t('hub.redaction.group.cnPrivacy'),
    custom: t('hub.redaction.group.custom'),
  };
  const groupDescription: Record<RedactionCategory, string> = {
    gitleaks: t('hub.redaction.group.gitleaksDesc'),
    cn_privacy: t('hub.redaction.group.cnPrivacyDesc'),
    custom: t('hub.redaction.group.customDesc'),
  };

  const renderGroup = (category: RedactionCategory) => {
    const groupRules = rules.filter((rule) => rule.category === category);
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-fg-muted">{groupDescription[category]}</p>
          {category === 'custom' ? (
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<Plus className="size-3.5" />}
              onClick={() => {
                setEditing(null);
                setDrawerOpen(true);
              }}
            >
              {t('hub.redaction.addCustom')}
            </Button>
          ) : null}
        </div>
        <AutoHeight>
          {groupRules.length === 0 ? (
            <p className="mg-fade rounded-lg border border-border/80 bg-surface px-3 py-4 text-center text-xs text-fg-muted">
              {category === 'custom' ? t('hub.redaction.emptyCustom') : t('common.table.empty')}
            </p>
          ) : (
            <ul className="mg-enter flex max-h-96 flex-col divide-y divide-border/70 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface">
              <ListPresence>
                {groupRules.map((rule) => (
                  <ListItem
                    key={rule.id}
                    className="flex items-start justify-between gap-3 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-medium text-fg">{rule.name}</span>
                        <Badge tone="neutral" mono>
                          {t(`hub.redaction.placeholder.${rule.placeholderType}`)}
                        </Badge>
                        <Badge tone={rule.builtIn ? 'info' : 'accent'}>
                          {rule.builtIn ? t('hub.redaction.builtIn') : t('hub.redaction.custom')}
                        </Badge>
                        {rule.validator !== 'none' ? (
                          <Badge tone="neutral">
                            {t(`hub.redaction.validator.${rule.validator}`)}
                          </Badge>
                        ) : null}
                      </div>
                      <code className="truncate font-mono text-[11px] text-fg-muted">
                        {rule.pattern}
                      </code>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Switch
                        checked={rule.enabled}
                        disabled={busyId === rule.id}
                        onCheckedChange={(checked) => {
                          void toggleRule(rule, checked);
                        }}
                        aria-label={`${rule.name} ${t('hub.redaction.field.enabled')}`}
                      />
                      {!rule.builtIn ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditing(rule);
                              setDrawerOpen(true);
                            }}
                          >
                            {t('common.action.edit')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyId === rule.id}
                            onClick={() => setDeleting(rule)}
                          >
                            {t('common.action.delete')}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </ListItem>
                ))}
              </ListPresence>
            </ul>
          )}
        </AutoHeight>
      </div>
    );
  };

  const isHistoryTab = activeTab === 'history';

  return (
    <div
      className={
        isHistoryTab
          ? 'flex max-h-[calc(100dvh-5.5rem)] flex-col gap-3 overflow-hidden md:max-h-[calc(100dvh-5.75rem)]'
          : 'flex flex-col gap-4'
      }
    >
      <div className="shrink-0">
        <PageHeader
          title={t('hub.redaction.title')}
          meta={
            <Badge tone="neutral" mono>
              {t('hub.redaction.ruleCount', { count: rules.length })}
            </Badge>
          }
          actions={
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<RefreshCw className="size-3.5" />}
              loading={loading}
              onClick={() => {
                setLoading(true);
                setError(null);
                void hubApi
                  .listRedactionRules()
                  .then((response) => setRules(response.rules))
                  .catch((err: unknown) =>
                    setError(
                      t('hub.redaction.loadFailed', {
                        message: err instanceof Error ? err.message : String(err),
                      }),
                    ),
                  )
                  .finally(() => setLoading(false));
              }}
            >
              {t('common.action.refresh')}
            </Button>
          }
          sticky={!isHistoryTab}
        />
      </div>

      {error ? (
        <p role="alert" className="shrink-0 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <Tabs
        fill={isHistoryTab}
        value={activeTab}
        onValueChange={(value) => setActiveTab(value)}
        items={[
          ...CATEGORIES.map((category) => ({
            value: category,
            label: groupTitle[category],
            badge: rules.filter((rule) => rule.category === category).length,
            content: loading ? (
              <div className="mg-fade flex flex-col gap-2">
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-40 w-full" />
              </div>
            ) : (
              renderGroup(category)
            ),
          })),
          {
            value: 'history',
            label: t('hub.redaction.tabs.history'),
            content: <RedactionHistoryPanel />,
          },
        ]}
      />

      {activeTab === 'history' ? null : (
        <>
          <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg">{t('hub.redaction.tester.title')}</h2>
                <p className="mt-0.5 text-xs text-fg-muted">{t('hub.redaction.tester.hint')}</p>
              </div>
              {testResult && testedSample === sample ? (
                <Badge tone={testResult.matchCount > 0 ? 'warning' : 'neutral'} mono>
                  {t('hub.redaction.tester.matches', { count: testResult.matchCount })}
                </Badge>
              ) : null}
            </div>
            <label htmlFor="redaction-sample" className="text-xs font-medium text-fg">
              {t('hub.redaction.tester.sample')}
            </label>
            <Textarea
              id="redaction-sample"
              value={sample}
              onChange={(event) => setSample(event.target.value)}
              rows={4}
              placeholder={t('hub.redaction.tester.samplePlaceholder')}
              className="min-h-24 font-mono text-xs"
            />
            {testing ? (
              <p className="text-xs text-fg-muted">{t('hub.redaction.tester.running')}</p>
            ) : null}
            {testError ? (
              <p role="alert" className="text-xs text-danger">
                {testError}
              </p>
            ) : null}
            {testResult && testedSample === sample && testResult.matchCount > 0 ? (
              <div className="mg-enter flex flex-col gap-2">
                <span className="text-xs font-medium text-fg">
                  {t('hub.redaction.tester.highlight')}
                </span>
                <DiffHighlight segments={placeholderSegments(testResult.text)} />
                <AutoHeight>
                  <ul className="flex flex-col divide-y divide-border/70 overflow-hidden rounded-lg border border-border">
                    <ListPresence>
                      {testResult.spans.map((span, index) => (
                        <ListItem
                          key={`${span.ruleKey}-${index}`}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                        >
                          <span className="truncate font-mono text-fg-muted">{span.ruleKey}</span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Badge tone="neutral" mono>
                              {t(`hub.redaction.placeholder.${span.type}`)}
                            </Badge>
                            <code className="text-fg">{span.placeholder}</code>
                          </div>
                        </ListItem>
                      ))}
                    </ListPresence>
                  </ul>
                </AutoHeight>
              </div>
            ) : null}
            {testResult && testedSample === sample && testResult.matchCount === 0 ? (
              <p className="text-xs text-fg-muted">{t('hub.redaction.tester.empty')}</p>
            ) : null}
          </section>

          <GuardCard />
        </>
      )}

      <DrawerPresence>
        {drawerOpen ? (
          <RedactionRuleDrawer
            key={editing?.id ?? 'new'}
            open={drawerOpen}
            rule={editing}
            onOpenChange={setDrawerOpen}
            onSaved={(saved) => {
              setRules((prev) => {
                const index = prev.findIndex((row) => row.id === saved.id);
                if (index === -1) return [...prev, saved];
                return prev.map((row) => (row.id === saved.id ? saved : row));
              });
              setDrawerOpen(false);
            }}
          />
        ) : null}
      </DrawerPresence>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t('common.action.delete')}
        description={t('hub.redaction.deleteConfirm', { name: deleting?.name ?? '' })}
        variant="danger"
        loading={deleteBusy}
        onConfirm={async () => {
          if (!deleting) return;
          setDeleteBusy(true);
          await deleteRule(deleting);
          setDeleteBusy(false);
          setDeleting(null);
        }}
      />
    </div>
  );
}
