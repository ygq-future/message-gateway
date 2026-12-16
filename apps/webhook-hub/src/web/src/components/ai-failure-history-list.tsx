import { DEFAULT_PAGE_SIZE } from '../../../defaults';
import { Badge, Button, CodeBlock, Skeleton, useI18n } from '@mg/ui';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import {
  formatTimestamp,
  type AiFailureDetail,
  type AiFailureItem,
  type AiFailureStatus,
} from '../api';

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

const STATUS_TONE: Record<AiFailureStatus, 'danger' | 'warning'> = {
  timeout: 'danger',
  http_error: 'danger',
  request_error: 'danger',
  parse_error: 'warning',
  corrupted_placeholder: 'warning',
};

export interface AiFailureDetailView {
  id: string;
  loading: boolean;
  failure?: AiFailureDetail;
  error?: string;
}

export interface AiFailureHistoryViewProps {
  items: ReadonlyArray<AiFailureItem>;
  total: number;
  offset: number;
  loading: boolean;
  error: string | null;
  /** Expanded detail for one row; the container owns the request. */
  detail: AiFailureDetailView | null;
  deleting: boolean;
  onToggleDetail: (item: AiFailureItem) => void;
  onDeleteOne: (item: AiFailureItem) => void;
  onPageChange: (offset: number) => void;
}

function FailureRow({ item, props }: { item: AiFailureItem; props: AiFailureHistoryViewProps }) {
  const { t, locale } = useI18n();
  const open = props.detail?.id === item.id;
  const detail = open ? props.detail : null;

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={STATUS_TONE[item.status]}>{t(`hub.audits.aiStatus.${item.status}`)}</Badge>
        <Badge tone="neutral" mono>
          {t(`hub.ai.failures.kind.${item.kind}`)}
        </Badge>
        <span className="truncate text-[13px] font-medium text-fg">{item.providerName}</span>
        <code className="truncate font-mono text-[11px] text-fg-muted">{item.model}</code>
        {item.httpStatus !== null ? (
          <Badge tone="neutral" mono>
            HTTP {item.httpStatus}
          </Badge>
        ) : null}
        <span className="ml-auto shrink-0 text-[11px] text-fg-muted tabular-nums">
          {item.latencyMs}ms
        </span>
      </div>

      <p className="font-mono text-[11px] break-words text-fg-muted">{item.error}</p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-fg-muted">
          {item.eventId ? (
            <span className="truncate">
              {t('hub.ai.failures.field.event')} <code className="font-mono">{item.eventId}</code>
            </span>
          ) : null}
          {item.sourceKey ? (
            <span className="truncate">
              {t('hub.ai.failures.field.source')}{' '}
              <code className="font-mono">{item.sourceKey}</code>
            </span>
          ) : null}
          <span title={t('hub.ai.failures.createdAt')}>
            {formatTimestamp(new Date(item.createdAt).toISOString(), locale)}
          </span>
          <span title={t('hub.ai.failures.expiresAt')}>
            {formatTimestamp(new Date(item.expiresAt).toISOString(), locale)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            loading={open && detail?.loading === true}
            leadingIcon={
              open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />
            }
            onClick={() => props.onToggleDetail(item)}
          >
            {open ? t('hub.ai.failures.hide') : t('hub.ai.failures.inspect')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={props.deleting}
            onClick={() => props.onDeleteOne(item)}
          >
            {t('common.action.delete')}
          </Button>
        </div>
      </div>

      {detail ? (
        <section className="flex flex-col gap-2 rounded-lg border border-border bg-subtle/40 p-2.5">
          {detail.loading ? (
            <Skeleton className="h-24 w-full" />
          ) : detail.error ? (
            <p role="alert" className="text-[11px] text-danger">
              {detail.error}
            </p>
          ) : detail.failure ? (
            <>
              <CodeBlock
                label={t('hub.ai.failures.systemPrompt')}
                code={detail.failure.systemPrompt}
              />
              <CodeBlock
                label={t('hub.ai.failures.userMessage')}
                code={detail.failure.userMessage}
              />
              <CodeBlock
                label={t('hub.ai.failures.rawResponse')}
                code={detail.failure.rawResponse ?? t('hub.ai.failures.noResponse')}
                language="json"
              />
            </>
          ) : null}
        </section>
      ) : null}
    </li>
  );
}

/** Presentational failure history: every action and fetch is delegated to the container. */
export function AiFailureHistoryList(props: AiFailureHistoryViewProps) {
  const { t } = useI18n();
  const { items, total, offset, loading, error } = props;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {loading && items.length === 0 ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <ul className="flex flex-col divide-y divide-border/70 overflow-hidden rounded-lg border border-border bg-surface">
          {items.length === 0 ? (
            <li className="flex flex-col gap-1 px-3 py-6 text-center text-xs text-fg-muted">
              <span className="font-medium text-fg">{t('hub.ai.failures.emptyTitle')}</span>
              <span>{t('hub.ai.failures.emptyDesc')}</span>
            </li>
          ) : (
            items.map((item) => <FailureRow key={item.id} item={item} props={props} />)
          )}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-fg-muted">
          {t('hub.audits.pageInfo', { page: Math.floor(offset / PAGE_SIZE) + 1, pages })}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={offset === 0 || loading}
            onClick={() => props.onPageChange(Math.max(0, offset - PAGE_SIZE))}
          >
            {t('hub.audits.prev')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={offset + PAGE_SIZE >= total || loading}
            onClick={() => props.onPageChange(offset + PAGE_SIZE)}
          >
            {t('hub.audits.next')}
          </Button>
        </div>
      </div>
    </div>
  );
}
