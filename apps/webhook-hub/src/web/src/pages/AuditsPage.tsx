import { DEFAULT_PAGE_SIZE } from '../../../defaults';
import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Input,
  PageHeader,
  ResponsiveTable,
  Tabs,
  Select,
  useI18n,
  type TableColumn,
} from '@mg/ui';
import { ChevronLeft, ChevronRight, Eye, RefreshCw } from 'lucide-react';
import {
  formatTimestamp,
  hubApi,
  type AiPipelineStatus,
  type AuditListItem,
  type MessageOutcome,
} from '../api';
import { AuditDetailDrawer } from '../components/AuditDetailDrawer';
import { LogsPage } from '../mail/LogsPage';
import { DeliveriesPage } from '../chat/DeliveriesPage';
import { OUTCOME_TONE, auditOutcome, auditSenderLabel, auditSourceDetail } from '../presentation';

const OUTCOMES: ReadonlyArray<MessageOutcome> = [
  'collected_only',
  'ignored',
  'dispatched',
  'delivered',
  'partial_delivered',
  'retrying',
  'failed',
  'result_unavailable',
];
const AI_STATUSES: ReadonlyArray<AiPipelineStatus> = [
  'ok',
  'skipped',
  'no_provider',
  'timeout',
  'http_error',
  'request_error',
  'parse_error',
  'redaction_error',
  'provider_error',
  'corrupted_placeholder',
];
const PAGE_SIZE = DEFAULT_PAGE_SIZE;

const AI_STATUS_TONE: Record<AiPipelineStatus, 'success' | 'warning' | 'neutral' | 'danger'> = {
  ok: 'success',
  skipped: 'neutral',
  no_provider: 'warning',
  timeout: 'danger',
  http_error: 'danger',
  request_error: 'danger',
  parse_error: 'danger',
  redaction_error: 'danger',
  provider_error: 'danger',
  corrupted_placeholder: 'danger',
};

export interface AuditsPageProps {
  onImportAudit: (seed: { auditId: string; sourceKey: string }) => void;
}

export function AuditsPage(props: AuditsPageProps) {
  const { t } = useI18n();
  return (
    <Tabs
      items={[
        { value: 'messages', label: t('hub.nav.audits'), content: <MessageHistory {...props} /> },
        { value: 'mail', label: t('collector.logs.title'), content: <LogsPage embedded /> },
        {
          value: 'deliveries',
          label: t('gateway.deliveries.title'),
          content: <DeliveriesPage embedded />,
        },
      ]}
    />
  );
}

function MessageHistory({ onImportAudit }: AuditsPageProps) {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<AuditListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [aiFilter, setAiFilter] = useState('');
  const [offset, setOffset] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    hubApi
      .listAudits({
        ...(sourceFilter ? { sourceKey: sourceFilter } : {}),
        ...(outcomeFilter ? { outcome: outcomeFilter as MessageOutcome } : {}),
        ...(aiFilter ? { aiStatus: aiFilter as AiPipelineStatus } : {}),
        limit: PAGE_SIZE,
        offset,
      })
      .then((response) => {
        if (!active) return;
        setItems(response.items);
        setTotal(response.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(
            t('hub.audits.loadFailed', {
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
  }, [sourceFilter, outcomeFilter, aiFilter, offset, reloadToken, t]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.floor(offset / PAGE_SIZE) + 1;

  const columns: TableColumn<AuditListItem>[] = [
    {
      key: 'receivedAt',
      header: t('hub.audits.col.receivedAt'),
      mono: true,
      cell: (item) => <span className="text-xs">{formatTimestamp(item.receivedAt, locale)}</span>,
    },
    {
      key: 'source',
      header: t('hub.audits.col.source'),
      cell: (item) => {
        const detail = auditSourceDetail(item);
        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-mono text-xs text-fg">{item.sourceKey}</span>
            {detail ? (
              <span className="truncate text-[11px] text-fg-muted" title={detail}>
                {detail}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'message',
      header: t('hub.audits.col.message'),
      mobilePrimary: true,
      cell: (item) => {
        const subject = item.subject || t('hub.audits.noSubject');
        const sender = auditSenderLabel(item) || t('hub.audits.unknownSender');
        const restoration = item.restoration;
        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-xs font-medium text-fg" title={subject}>
              {subject}
            </span>
            <span className="truncate text-[11px] text-fg-muted" title={sender}>
              {sender}
            </span>
            {restoration && restoration.status !== 'none' ? (
              <span
                className={
                  restoration.status === 'complete'
                    ? 'truncate text-[10px] text-fg-muted'
                    : 'truncate text-[10px] text-warning'
                }
              >
                {t(`hub.audits.restoration.status.${restoration.status}`)}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t('hub.audits.col.status'),
      mobileBadge: true,
      cell: (item) => {
        const summary = item.deliveryOutcome;
        const outcome = auditOutcome(item);
        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <Badge tone={OUTCOME_TONE[outcome]} dot>
              {t(`hub.audits.outcome.${outcome}`)}
            </Badge>
            {summary && summary.totalTargets > 1 ? (
              <span className="text-[11px] text-fg-muted">
                {t('hub.audits.outcome.summaryTargets', {
                  delivered: summary.deliveredCount,
                  total: summary.totalTargets,
                })}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'aiStatus',
      header: t('hub.audits.col.aiStatus'),
      cell: (item) => (
        <Badge tone={AI_STATUS_TONE[item.aiStatus]}>
          {t(`hub.audits.aiStatus.${item.aiStatus}`)}
        </Badge>
      ),
    },
    {
      key: 'raw',
      header: t('hub.audits.col.raw'),
      hideOnMobile: true,
      cell: (item) =>
        item.hasRawPayload ? (
          <Badge tone="info">{t('hub.audits.rawRetained')}</Badge>
        ) : (
          <span className="text-xs text-fg-muted">—</span>
        ),
    },
    {
      key: 'actions',
      header: t('hub.audits.col.actions'),
      isAction: true,
      cell: (item) => (
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Eye className="size-3.5" />}
          onClick={() => setSelectedId(item.id)}
        >
          {t('hub.audits.viewDetail')}
        </Button>
      ),
    },
  ];

  return (
    <div className="flex h-[calc(100dvh-130px)] min-h-[22rem] flex-col overflow-hidden md:h-[calc(100dvh-134px)]">
      <div className="shrink-0">
        <PageHeader
          title={t('hub.audits.title')}
          meta={
            <Badge tone="neutral" mono>
              {t('hub.audits.total', { count: total })}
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
                setReloadToken((value) => value + 1);
              }}
            >
              {t('common.action.refresh')}
            </Button>
          }
        />
      </div>

      <section className="mb-3 grid shrink-0 grid-cols-2 gap-2 rounded-lg border border-border bg-surface p-3 sm:flex sm:flex-wrap sm:items-end">
        <div className="col-span-2 flex min-w-0 flex-col gap-1 sm:max-w-56 sm:flex-1">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.audits.filters.source')}
          </span>
          <Input
            value={sourceFilter}
            onChange={(event) => {
              setSourceFilter(event.target.value.trim());
              setOffset(0);
            }}
            placeholder={t('hub.audits.filters.source')}
            className="h-8 font-mono text-xs"
            aria-label={t('hub.audits.filters.source')}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:w-44">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.audits.filters.status')}
          </span>
          <Select
            value={outcomeFilter || 'all'}
            options={[
              { value: 'all', label: t('hub.audits.outcomeFilter.all') },
              ...OUTCOMES.map((outcome) => ({
                value: outcome,
                label: t(`hub.audits.outcome.${outcome}`),
              })),
            ]}
            onValueChange={(value) => {
              setOutcomeFilter(value === 'all' ? '' : value);
              setOffset(0);
            }}
            aria-label={t('hub.audits.filters.status')}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:w-48">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.audits.filters.aiStatus')}
          </span>
          <Select
            value={aiFilter || 'all'}
            options={[
              { value: 'all', label: t('hub.audits.filters.all') },
              ...AI_STATUSES.map((status) => ({
                value: status,
                label: t(`hub.audits.aiStatus.${status}`),
              })),
            ]}
            onValueChange={(value) => {
              setAiFilter(value === 'all' ? '' : value);
              setOffset(0);
            }}
            aria-label={t('hub.audits.filters.aiStatus')}
          />
        </div>
        <Button
          size="sm"
          variant="outline"
          className="col-span-2 sm:col-span-1"
          onClick={() => {
            setSourceFilter('');
            setOutcomeFilter('');
            setAiFilter('');
            setOffset(0);
          }}
        >
          {t('hub.audits.filters.reset')}
        </Button>
      </section>

      {error ? (
        <p role="alert" className="mb-2 shrink-0 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <ResponsiveTable
        key={`${sourceFilter}|${outcomeFilter}|${aiFilter}|${offset}`}
        fill
        columns={columns}
        rows={items}
        getRowKey={(item) => item.id}
        caption={t('hub.audits.title')}
        loading={loading}
        emptyTitle={t('hub.audits.emptyTitle')}
        emptyDescription={t('hub.audits.emptyDesc')}
        onRowClick={(item) => setSelectedId(item.id)}
      />

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
        <span className="text-xs text-fg-muted">{t('hub.audits.pageInfo', { page, pages })}</span>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<ChevronLeft className="size-3.5" />}
            disabled={offset === 0 || loading}
            onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
          >
            {t('hub.audits.prev')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            trailingIcon={<ChevronRight className="size-3.5" />}
            disabled={offset + PAGE_SIZE >= total || loading}
            onClick={() => setOffset((value) => value + PAGE_SIZE)}
          >
            {t('hub.audits.next')}
          </Button>
        </div>
      </div>

      {selectedId ? (
        <AuditDetailDrawer
          key={selectedId}
          open
          auditId={selectedId}
          onOpenChange={(open) => {
            if (!open) setSelectedId(null);
          }}
          onImport={(audit) => {
            setSelectedId(null);
            onImportAudit({ auditId: audit.id, sourceKey: audit.sourceKey });
          }}
        />
      ) : null}
    </div>
  );
}
