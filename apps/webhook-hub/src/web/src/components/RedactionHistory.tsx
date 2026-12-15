import { DEFAULT_PAGE_SIZE } from '../../../defaults';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, ConfirmDialog, Input, Select, useI18n, useToast } from '@mg/ui';
import { RefreshCw, Trash2 } from 'lucide-react';
import {
  hubApi,
  type RedactionMappingItem,
  type RedactionMappingQuery,
  type RedactionMappingSettingsResponse,
  type RedactionRestorationStatus,
} from '../api';
import {
  RedactionHistoryList,
  type RedactionHistoryCompare,
  type RedactionHistoryReveal,
  type RedactionHistoryViewProps,
} from './redaction-history-list';

type PendingDelete =
  | { kind: 'one'; item: RedactionMappingItem }
  | { kind: 'selected' }
  | { kind: 'filtered' }
  | { kind: 'disable' }
  | { kind: 'clear' };

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

const STATUS_VALUES: ReadonlyArray<RedactionRestorationStatus | 'all'> = [
  'all',
  'not_applied',
  'restored',
  'corrupted',
];

/**
 * Container for encrypted redaction history: filters, single/batch/filtered deletion, retention and
 * explicit reveal. Plaintext only ever enters the browser through the reveal endpoint.
 */
export function RedactionHistoryPanel() {
  const { t } = useI18n();
  const toast = useToast();

  const [items, setItems] = useState<RedactionMappingItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [status, setStatus] = useState<RedactionRestorationStatus | 'all'>('all');
  const [sourceKey, setSourceKey] = useState('');
  const [appliedSourceKey, setAppliedSourceKey] = useState('');
  const [placeholderType, setPlaceholderType] = useState('');
  const [period, setPeriod] = useState({ hours: '0', from: 0 });
  const [ruleKey, setRuleKey] = useState('');
  const [appliedRuleKey, setAppliedRuleKey] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<RedactionMappingSettingsResponse | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [reveal, setReveal] = useState<RedactionHistoryReveal | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [compare, setCompare] = useState<RedactionHistoryCompare | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const filter = useMemo<Omit<RedactionMappingQuery, 'limit' | 'offset'>>(
    () => ({
      ...(appliedQuery ? { query: appliedQuery } : {}),
      ...(period.from ? { from: period.from } : {}),
      ...(appliedSourceKey ? { sourceKey: appliedSourceKey } : {}),
      ...(placeholderType
        ? { placeholderType: placeholderType as RedactionMappingQuery['placeholderType'] }
        : {}),
      ...(appliedRuleKey ? { ruleKey: appliedRuleKey } : {}),
      ...(status === 'all' ? {} : { restorationStatus: status }),
    }),
    [appliedQuery, appliedSourceKey, placeholderType, appliedRuleKey, status, period.from],
  );

  useEffect(() => {
    let active = true;
    hubApi
      .getRedactionMappingSettings()
      .then((response) => {
        if (active) setSettings(response);
      })
      .catch((err: unknown) => {
        if (active)
          toast.notify({
            tone: 'error',
            title: t('hub.redaction.history.loadFailed', { message: String(err) }),
          });
      });
    return () => {
      active = false;
    };
  }, [t, toast]);

  // Free-text filters trail the input so typing never fires one request per keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedQuery(query.trim());
      setAppliedSourceKey(sourceKey.trim());
      setAppliedRuleKey(ruleKey.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, sourceKey, ruleKey]);

  const requestKey = `${JSON.stringify(filter)}\u0000${offset}\u0000${reloadToken}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let active = true;
    hubApi
      .listRedactionMappings({ ...filter, limit: PAGE_SIZE, offset })
      .then((response) => {
        if (!active) return;
        setItems(response.items);
        setSelected(new Set());
        setReveal(null);
        setCompare(null);
        setTotal(response.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.redaction.history.loadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      })
      .finally(() => {
        if (active) setLoadedKey(requestKey);
      });
    return () => {
      active = false;
    };
  }, [requestKey, filter, offset, t]);

  const handleReveal = useCallback(
    async (item: RedactionMappingItem) => {
      setRevealingId(item.id);
      try {
        const response = await hubApi.revealRedactionMapping(item.id);
        setReveal({ id: item.id, value: response.value });
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.history.revealFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      } finally {
        setRevealingId(null);
      }
    },
    [t, toast],
  );

  const handleCompareAudit = useCallback(
    async (item: RedactionMappingItem) => {
      setCompare({
        mappingId: item.id,
        loading: true,
        auditId: item.auditId,
        auditStatus: null,
        aiStatus: null,
      });
      try {
        const response = await hubApi.getRedactionMappingAudit(item.id);
        setCompare({
          mappingId: item.id,
          loading: false,
          auditId: response.auditId,
          auditStatus: response.auditStatus,
          aiStatus: response.aiStatus,
          comparison: response.comparison,
        });
      } catch (err) {
        setCompare({
          mappingId: item.id,
          loading: false,
          auditId: item.auditId,
          auditStatus: null,
          aiStatus: null,
          error: t('hub.redaction.history.auditFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    },
    [t],
  );

  const handleRetentionChange = useCallback(
    async (days: number) => {
      setSettingsBusy(true);
      try {
        const response = await hubApi.updateRedactionMappingSettings(days);
        setSettings(response);
        toast.notify({ tone: 'success', title: t('hub.redaction.history.retentionSaved') });
        setReloadToken((value) => value + 1);
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.redaction.history.retentionFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      } finally {
        setSettingsBusy(false);
      }
    },
    [t, toast],
  );

  const runDelete = useCallback(async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'disable') {
        await handleRetentionChange(0);
        setOffset(0);
        return;
      }
      const response =
        pendingDelete.kind === 'one'
          ? await hubApi.deleteRedactionMapping(pendingDelete.item.id)
          : pendingDelete.kind === 'selected'
            ? await hubApi.deleteRedactionMappings({ ids: [...selected] })
            : pendingDelete.kind === 'filtered'
              ? await hubApi.deleteRedactionMappings({ filter })
              : await hubApi.clearRedactionMappings();
      setReveal(null);
      setCompare(null);
      setSelected(new Set());
      setOffset(0);
      toast.notify({
        tone: 'success',
        title: t('hub.redaction.history.deletedToast', { count: response.deleted }),
      });
      setReloadToken((value) => value + 1);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.redaction.history.loadFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  }, [pendingDelete, selected, filter, t, toast, handleRetentionChange]);

  const deleteDescription = (() => {
    if (!pendingDelete) return '';
    if (pendingDelete.kind === 'one') return t('hub.redaction.history.deleteOneConfirm');
    if (pendingDelete.kind === 'selected') {
      return t('hub.redaction.history.deleteSelectedConfirm', { count: selected.size });
    }
    if (pendingDelete.kind === 'filtered') {
      return t('hub.redaction.history.deleteFilteredConfirm', { count: total });
    }
    return t(
      pendingDelete.kind === 'disable'
        ? 'hub.redaction.history.disableConfirm'
        : 'hub.redaction.history.clearConfirm',
    );
  })();

  const viewProps: RedactionHistoryViewProps = {
    items,
    total,
    offset,
    loading,
    error,
    selected,
    reveal,
    revealingId,
    compare,
    clearing:
      deleting ||
      loading ||
      Boolean(error) ||
      query.trim() !== appliedQuery ||
      sourceKey.trim() !== appliedSourceKey ||
      ruleKey.trim() !== appliedRuleKey,
    onToggleRow: (id, checked) =>
      setSelected((prev) => {
        const next = new Set(prev);
        if (checked) next.add(id);
        else next.delete(id);
        return next;
      }),
    onToggleAll: (checked) =>
      setSelected(checked ? new Set(items.map((item) => item.id)) : new Set()),
    onPageChange: (next) => {
      setOffset(next);
      setReveal(null);
      setSelected(new Set());
    },
    onReveal: (item) => {
      void handleReveal(item);
    },
    onHide: () => {
      setReveal(null);
    },
    onCompareAudit: (item) => {
      void handleCompareAudit(item);
    },
    onDeleteOne: (item) => setPendingDelete({ kind: 'one', item }),
    onDeleteSelected: () => setPendingDelete({ kind: 'selected' }),
    onDeleteFiltered: () => setPendingDelete({ kind: 'filtered' }),
  };

  const retentionOptions = (settings?.options ?? []).map((days) => ({
    value: String(days),
    label:
      days === 0
        ? t('hub.redaction.history.retentionOff')
        : t('hub.redaction.history.retentionDays', { days }),
  }));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold text-fg">{t('hub.redaction.history.title')}</h2>
          <p className="text-xs text-fg-muted">{t('hub.redaction.history.desc')}</p>
        </div>
        <Badge tone="neutral" mono>
          {t('hub.redaction.history.count', { count: total })}
        </Badge>
      </div>

      <section className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex min-w-0 flex-col gap-1" htmlFor="redaction-history-search">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.search')}
          </span>
          <Input
            id="redaction-history-search"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOffset(0);
              setReveal(null);
            }}
            placeholder={t('hub.redaction.history.searchPlaceholder')}
            className="h-8 text-xs"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1" htmlFor="redaction-history-source">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.filter.source')}
          </span>
          <Input
            id="redaction-history-source"
            value={sourceKey}
            onChange={(event) => {
              setSourceKey(event.target.value);
              setOffset(0);
            }}
            placeholder={t('hub.redaction.history.filter.sourcePlaceholder')}
            className="h-8 font-mono text-xs"
          />
        </label>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.filter.type')}
          </span>
          <Select
            value={placeholderType || 'all'}
            options={[
              { value: 'all', label: t('hub.redaction.history.filter.allTypes') },
              ...PLACEHOLDER_TYPE_OPTIONS.map((type) => ({
                value: type,
                label: t(`hub.redaction.placeholder.${type}`),
              })),
            ]}
            onValueChange={(value) => {
              setPlaceholderType(value === 'all' ? '' : value);
              setOffset(0);
            }}
            aria-label={t('hub.redaction.history.filter.type')}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.filter.status')}
          </span>
          <Select
            value={status}
            options={STATUS_VALUES.map((value) => ({
              value,
              label:
                value === 'all'
                  ? t('hub.redaction.history.status.all')
                  : t(`hub.redaction.history.status.${value}`),
            }))}
            onValueChange={(value) => {
              setStatus(value);
              setOffset(0);
            }}
            aria-label={t('hub.redaction.history.filter.status')}
          />
        </div>
        <label
          className="flex min-w-0 flex-col gap-1 sm:col-span-2"
          htmlFor="redaction-history-rule"
        >
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.filter.rule')}
          </span>
          <Input
            id="redaction-history-rule"
            value={ruleKey}
            onChange={(event) => {
              setRuleKey(event.target.value);
              setOffset(0);
            }}
            placeholder={t('hub.redaction.history.filter.rulePlaceholder')}
            className="h-8 font-mono text-xs"
          />
        </label>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.period')}
          </span>
          <Select
            aria-label={t('hub.redaction.history.period')}
            value={period.hours}
            options={['0', '1', '24', '168'].map((hours) => ({
              value: hours,
              label:
                hours === '0'
                  ? t('hub.redaction.history.anyTime')
                  : t('hub.redaction.history.hours', { hours }),
            }))}
            onValueChange={(hours) => {
              setPeriod({ hours, from: hours === '0' ? 0 : Date.now() - Number(hours) * 3600000 });
              setOffset(0);
            }}
          />
        </div>
      </section>

      <section className="flex flex-wrap items-end justify-between gap-2 rounded-lg border border-border bg-surface p-3">
        <div className="flex min-w-0 flex-col gap-1 sm:w-52">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.redaction.history.retention')}
          </span>
          <Select
            value={String(settings?.retentionDays ?? '')}
            options={retentionOptions}
            disabled={!settings || settingsBusy}
            onValueChange={(value) => {
              if (value === '0') setPendingDelete({ kind: 'disable' });
              else void handleRetentionChange(Number(value));
            }}
            aria-label={t('hub.redaction.history.retention')}
          />
          <span className="text-[11px] text-fg-muted">
            {t('hub.redaction.history.retentionHint')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<RefreshCw className="size-3.5" />}
            loading={loading}
            onClick={() => setReloadToken((value) => value + 1)}
          >
            {t('common.action.refresh')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={total === 0 || deleting}
            onClick={() => setPendingDelete({ kind: 'clear' })}
          >
            {t('hub.redaction.history.clear')}
          </Button>
        </div>
      </section>

      <RedactionHistoryList {...viewProps} />

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title={
          pendingDelete?.kind === 'clear'
            ? t('hub.redaction.history.clearTitle')
            : pendingDelete?.kind === 'one'
              ? t('hub.redaction.history.deleteOne')
              : t('common.action.delete')
        }
        description={deleteDescription}
        variant="danger"
        loading={deleting}
        onConfirm={runDelete}
      />
    </div>
  );
}

const PLACEHOLDER_TYPE_OPTIONS = [
  'OTP',
  'SECRET',
  'ID_CARD',
  'BANK_CARD',
  'PHONE',
  'EMAIL',
  'NAME',
  'ADDRESS',
  'ACCOUNT',
  'DATE',
  'IP',
  'URL',
  'CUSTOM',
] as const;
