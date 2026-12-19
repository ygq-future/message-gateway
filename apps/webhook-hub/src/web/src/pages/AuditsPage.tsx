import { AUDIT_STATUSES, DEFAULT_PAGE_SIZE } from '../../../defaults';
import { useEffect, useState } from 'react';
import {
  DrawerPresence,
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
import { Eye, RefreshCw } from 'lucide-react';
import { Pager } from '../components/Pager';
import { normalizeListOffset } from '../pagination';
import {
  formatTimestamp,
  hubApi,
  type AiPipelineStatus,
  type AuditListItem,
  type AuditStatus,
  type MessageOutcome,
} from '../api';
import { AuditDetailDrawer } from '../components/AuditDetailDrawer';
import { LogsPage } from '../mail/LogsPage';
import { DeliveriesPage } from '../chat/DeliveriesPage';
import {
  auditMessageDisplay,
  auditOutcome,
  auditSourceDetail,
  auditStatusBadge,
} from '../presentation';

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

export function AuditMessageCell({ item }: { item: AuditListItem }) {
  const { t } = useI18n();
  const display = auditMessageDisplay(item);
  const subject = display.subject
    ? display.subjectIsReference
      ? t('hub.audits.dedup.referenceSubjectValue', { subject: display.subject })
      : display.subject
    : t('hub.audits.noSubject');
  const sender = display.sender
    ? display.senderIsReference
      ? t('hub.audits.dedup.referenceSenderValue', { sender: display.sender })
      : display.sender
    : t('hub.audits.unknownSender');
  const recipient =
    display.recipient || (item.status === 'deduplicated' ? '' : t('hub.audits.unknownRecipient'));
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-xs font-medium text-fg" title={subject}>
        {subject}
      </span>
      <span className="truncate text-[11px] text-fg-muted" title={sender}>
        {sender}
      </span>
      {item.sourceType === 'email' && recipient ? (
        <span className="truncate text-[11px] text-fg-muted" title={recipient}>
          {t('hub.audits.recipientLabel')}: {recipient}
        </span>
      ) : null}
      {display.referenceMissing ? (
        <span className="truncate text-[11px] text-fg-muted">
          {t('hub.audits.dedup.referenceUnavailable')}
        </span>
      ) : null}
    </div>
  );
}

export function AuditsPage(props: AuditsPageProps) {
  const { t } = useI18n();
  return (
    <div className="flex max-h-[calc(100dvh-5.5rem)] flex-col overflow-hidden md:max-h-[calc(100dvh-5.75rem)]">
      <Tabs
        fill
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
    </div>
  );
}

function MessageHistory({ onImportAudit }: AuditsPageProps) {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<AuditListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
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
        ...(statusFilter ? { status: statusFilter as AuditStatus } : {}),
        ...(outcomeFilter ? { outcome: outcomeFilter as MessageOutcome } : {}),
        ...(aiFilter ? { aiStatus: aiFilter as AiPipelineStatus } : {}),
        limit: PAGE_SIZE,
        offset,
      })
      .then((response) => {
        if (!active) return;
        setItems(response.items);
        setTotal(response.total);
        setOffset(normalizeListOffset(offset, response.total, PAGE_SIZE));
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
  }, [sourceFilter, statusFilter, outcomeFilter, aiFilter, offset, reloadToken, t]);

  const columns: TableColumn<AuditListItem>[] = [
    {
      key: 'receivedAt',
      header: t('hub.audits.col.receivedAt'),
      mono: true,
      headerClassName: 'w-[8.25rem]',
      cellClassName: 'w-[8.25rem] whitespace-nowrap',
      cell: (item) => <span className="text-xs">{formatTimestamp(item.receivedAt, locale)}</span>,
    },
    {
      key: 'source',
      header: t('hub.audits.col.source'),
      headerClassName: 'w-[8rem]',
      cellClassName: 'w-[8rem]',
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
      cellClassName: 'min-w-0',
      cell: (item) => <AuditMessageCell item={item} />,
    },
    {
      key: 'status',
      header: t('hub.audits.col.status'),
      mobileBadge: true,
      headerClassName: 'w-[7.25rem]',
      cellClassName: 'w-[7.25rem] whitespace-nowrap',
      cell: (item) => {
        const summary = item.deliveryOutcome;
        const view = auditStatusBadge(item.status, auditOutcome(item), t);
        const targetSummary = view.outcome && summary && summary.totalTargets > 1 ? summary : null;
        return (
          <Badge
            tone={view.tone}
            dot
            title={
              targetSummary
                ? t('hub.audits.outcome.summaryTargets', {
                    delivered: targetSummary.deliveredCount,
                    total: targetSummary.totalTargets,
                  })
                : undefined
            }
          >
            <span>{view.label}</span>
            {targetSummary ? (
              <span className="font-mono tabular-nums opacity-85">
                {targetSummary.deliveredCount}/{targetSummary.totalTargets}
              </span>
            ) : null}
          </Badge>
        );
      },
    },
    {
      key: 'aiStatus',
      header: t('hub.audits.col.aiStatus'),
      headerClassName: 'w-[4.75rem]',
      cellClassName: 'w-[4.75rem] whitespace-nowrap',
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
      headerClassName: 'w-[4.5rem]',
      cellClassName: 'w-[4.5rem] whitespace-nowrap',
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
      headerClassName: 'w-[6.25rem]',
      cellClassName: 'w-[6.25rem] whitespace-nowrap',
      cell: (item) => (
        <Button
          size="sm"
          variant="ghost"
          className="px-2"
          leadingIcon={<Eye className="size-3.5" />}
          onClick={() => setSelectedId(item.id)}
        >
          {t('hub.audits.viewDetail')}
        </Button>
      ),
    },
  ];

  return (
    <div className="flex min-h-0 flex-initial flex-col overflow-hidden">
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
        <div className="flex min-w-0 flex-col gap-1 sm:w-48">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.audits.filters.status')}
          </span>
          <Select
            value={statusFilter || 'all'}
            options={[
              { value: 'all', label: t('hub.audits.filters.all') },
              ...AUDIT_STATUSES.map((status) => ({
                value: status,
                label: t(`hub.audits.status.${status}`),
              })),
            ]}
            onValueChange={(value) => {
              setStatusFilter(value === 'all' ? '' : value);
              setOffset(0);
            }}
            aria-label={t('hub.audits.filters.status')}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1 sm:w-44">
          <span className="text-[11px] font-medium text-fg-muted">
            {t('hub.audits.filters.outcome')}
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
            aria-label={t('hub.audits.filters.outcome')}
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
            setStatusFilter('');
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
        key={`${sourceFilter}|${statusFilter}|${outcomeFilter}|${aiFilter}|${offset}`}
        fill
        tableClassName="md:table-fixed"
        columns={columns}
        rows={items}
        getRowKey={(item) => item.id}
        caption={t('hub.audits.title')}
        loading={loading}
        emptyTitle={t('hub.audits.emptyTitle')}
        emptyDescription={t('hub.audits.emptyDesc')}
        onRowClick={(item) => setSelectedId(item.id)}
      />

      <Pager
        total={total}
        offset={offset}
        pageSize={PAGE_SIZE}
        loading={loading}
        onOffsetChange={setOffset}
      />

      <DrawerPresence>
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
      </DrawerPresence>
    </div>
  );
}
