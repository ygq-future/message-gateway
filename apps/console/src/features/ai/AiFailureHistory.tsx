import type {
  AiFailureListItem,
  AiFailureKind,
  AiFailureQuery,
  AiFailureSettingsResponse,
  AiFailureStatus,
} from '@mg/shared/contracts';
import { api } from '../../api';
import { DEFAULT_PAGE_SIZE } from '@mg/shared/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, ConfirmDialog, Input, Select, useI18n, useToast } from '@mg/ui';
import { RefreshCw, Trash2 } from 'lucide-react';
import {
  AiFailureHistoryList,
  type AiFailureDetailView,
  type AiFailureHistoryViewProps,
} from './ai-failure-history-list';

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

const STATUS_VALUES: ReadonlyArray<AiFailureStatus | 'all'> = [
  'all',
  'timeout',
  'http_error',
  'request_error',
  'parse_error',
  'corrupted_placeholder',
];

const KIND_VALUES: ReadonlyArray<AiFailureKind | 'all'> = ['all', 'analysis', 'probe'];

type PendingDelete =
  { kind: 'one'; item: AiFailureListItem } | { kind: 'disable' } | { kind: 'clear' };

/**
 * Container for the retained failed-AI-exchange history: filters, detail inspection, deletion and
 * retention. Prompts and raw provider bodies only enter the browser through the detail endpoint.
 */
export function AiFailureHistoryPanel() {
  const { t } = useI18n();
  const toast = useToast();

  const [items, setItems] = useState<AiFailureListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [status, setStatus] = useState<AiFailureStatus | 'all'>('all');
  const [kind, setKind] = useState<AiFailureKind | 'all'>('all');
  const [period, setPeriod] = useState({ hours: '0', from: 0 });
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<AiFailureSettingsResponse | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const settingsInFlightRef = useRef(false);
  const [detail, setDetail] = useState<AiFailureDetailView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const filter = useMemo<Omit<AiFailureQuery, 'limit' | 'offset'>>(
    () => ({
      ...(appliedQuery ? { query: appliedQuery } : {}),
      ...(period.from ? { from: period.from } : {}),
      ...(status === 'all' ? {} : { status }),
      ...(kind === 'all' ? {} : { kind }),
    }),
    [appliedQuery, period.from, status, kind],
  );

  useEffect(() => {
    let active = true;
    api.ai
      .getFailureSettings()
      .then((response) => {
        if (active) setSettings(response);
      })
      .catch((err: unknown) => {
        if (active)
          toast.notify({
            tone: 'error',
            title: t('hub.ai.failures.loadFailed', { message: String(err) }),
          });
      });
    return () => {
      active = false;
    };
  }, [t, toast]);

  // Free-text search trails the input so typing never fires one request per keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const requestKey = `${JSON.stringify(filter)}\u0000${offset}\u0000${reloadToken}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let active = true;
    api.ai
      .listFailures({ ...filter, limit: PAGE_SIZE, offset })
      .then((response) => {
        if (!active) return;
        setItems(response.items);
        setTotal(response.total);
        setDetail(null);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.ai.failures.loadFailed', {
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

  const openDetail = useCallback(
    async (item: AiFailureListItem) => {
      setDetail({ id: item.id, loading: true });
      try {
        const response = await api.ai.getFailure(item.id);
        setDetail({ id: item.id, loading: false, failure: response.failure });
      } catch (err) {
        setDetail({
          id: item.id,
          loading: false,
          error: t('hub.ai.failures.detailFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    },
    [t],
  );

  const handleRetentionChange = useCallback(
    async (days: number) => {
      if (settingsInFlightRef.current) return;
      if (settings && days === settings.retentionDays) return;
      settingsInFlightRef.current = true;
      setSettingsBusy(true);
      try {
        const response = await api.ai.updateFailureSettings(days);
        setSettings(response);
        toast.notify({ tone: 'success', title: t('hub.ai.failures.retentionSaved') });
        setReloadToken((value) => value + 1);
      } catch (err) {
        toast.notify({
          tone: 'error',
          title: t('hub.ai.failures.retentionFailed', {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
      } finally {
        settingsInFlightRef.current = false;
        setSettingsBusy(false);
      }
    },
    [settings, t, toast],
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
          ? await api.ai.deleteFailure(pendingDelete.item.id)
          : await api.ai.clearFailures();
      setDetail(null);
      setOffset(0);
      toast.notify({
        tone: 'success',
        title: t('hub.ai.failures.deletedToast', { count: response.deleted }),
      });
      setReloadToken((value) => value + 1);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.ai.failures.loadFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  }, [pendingDelete, t, toast, handleRetentionChange]);

  const deleteDescription = (() => {
    if (!pendingDelete) return '';
    if (pendingDelete.kind === 'one') return t('hub.ai.failures.deleteOneConfirm');
    return t(
      pendingDelete.kind === 'disable'
        ? 'hub.ai.failures.disableConfirm'
        : 'hub.ai.failures.clearConfirm',
    );
  })();

  const retentionOptions = (settings?.options ?? []).map((days) => ({
    value: String(days),
    label:
      days === 0 ? t('hub.ai.failures.retentionOff') : t('hub.ai.failures.retentionDays', { days }),
  }));

  const viewProps: AiFailureHistoryViewProps = {
    items,
    total,
    offset,
    loading,
    error,
    detail,
    deleting,
    onInspectDetail: (item) => {
      void openDetail(item);
    },
    onCloseDetail: () => setDetail(null),
    onDeleteOne: (item) => setPendingDelete({ kind: 'one', item }),
    onPageChange: (next) => {
      setOffset(next);
      setDetail(null);
    },
  };

  return (
    <div className="flex min-h-0 flex-initial flex-col gap-2.5 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-sm font-semibold text-fg">{t('hub.ai.failures.title')}</h2>
          <Badge tone="neutral" mono>
            {t('hub.ai.failures.count', { count: total })}
          </Badge>
          <span
            className="hidden truncate text-[11px] text-fg-muted xl:inline"
            title={t('hub.ai.failures.privacyNote')}
          >
            {t('hub.ai.failures.privacyNote')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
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
            {t('hub.ai.failures.clear')}
          </Button>
        </div>
      </div>

      <section className="flex shrink-0 flex-wrap items-end gap-2 rounded-lg border border-border bg-surface p-2.5">
        <label className="flex min-w-44 flex-1 flex-col gap-1" htmlFor="ai-failure-search">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.ai.failures.search')}
          </span>
          <Input
            id="ai-failure-search"
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOffset(0);
            }}
            placeholder={t('hub.ai.failures.searchPlaceholder')}
            className="h-8 text-xs"
          />
        </label>
        <div className="flex min-w-28 flex-1 flex-col gap-1 sm:w-32 sm:flex-none">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.ai.failures.filter.status')}
          </span>
          <Select
            value={status}
            options={STATUS_VALUES.map((value) => ({
              value,
              label:
                value === 'all'
                  ? t('hub.ai.failures.filter.allStatuses')
                  : t(`hub.audits.aiStatus.${value}`),
            }))}
            onValueChange={(value) => {
              setStatus(value);
              setOffset(0);
            }}
            aria-label={t('hub.ai.failures.filter.status')}
          />
        </div>
        <div className="flex min-w-24 flex-1 flex-col gap-1 sm:w-28 sm:flex-none">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.ai.failures.filter.kind')}
          </span>
          <Select
            value={kind}
            options={KIND_VALUES.map((value) => ({
              value,
              label:
                value === 'all'
                  ? t('hub.ai.failures.filter.allKinds')
                  : t(`hub.ai.failures.kind.${value}`),
            }))}
            onValueChange={(value) => {
              setKind(value);
              setOffset(0);
            }}
            aria-label={t('hub.ai.failures.filter.kind')}
          />
        </div>
        <div className="flex min-w-24 flex-1 flex-col gap-1 sm:w-28 sm:flex-none">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.ai.failures.period')}
          </span>
          <Select
            aria-label={t('hub.ai.failures.period')}
            value={period.hours}
            options={['0', '1', '24', '168'].map((hours) => ({
              value: hours,
              label:
                hours === '0'
                  ? t('hub.ai.failures.anyTime')
                  : t('hub.ai.failures.hours', { hours }),
            }))}
            onValueChange={(hours) => {
              setPeriod({ hours, from: hours === '0' ? 0 : Date.now() - Number(hours) * 3600000 });
              setOffset(0);
            }}
          />
        </div>
        <div
          className="flex w-28 min-w-0 flex-col gap-1"
          title={t('hub.ai.failures.retentionHint')}
        >
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.ai.failures.retention')}
          </span>
          <Select
            value={String(settings?.retentionDays ?? '')}
            options={retentionOptions}
            disabled={!settings || settingsBusy}
            onValueChange={(value) => {
              if (value === '0') setPendingDelete({ kind: 'disable' });
              else void handleRetentionChange(Number(value));
            }}
            aria-label={t('hub.ai.failures.retention')}
          />
        </div>
      </section>

      <AiFailureHistoryList {...viewProps} />

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        title={
          pendingDelete?.kind === 'clear'
            ? t('hub.ai.failures.clearTitle')
            : pendingDelete?.kind === 'one'
              ? t('hub.ai.failures.deleteOne')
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
