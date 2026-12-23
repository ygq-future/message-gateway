import type { AiFailureDetail, AiFailureListItem, AiFailureStatus } from '@mg/shared/contracts';
import { formatTimestamp } from '../../api';
import { DEFAULT_PAGE_SIZE } from '@mg/shared/contracts';
import {
  Badge,
  Button,
  CodeBlock,
  Drawer,
  DrawerPresence,
  ListItem,
  ListPresence,
  ScrollArea,
  Skeleton,
  useI18n,
} from '@mg/ui';
import { Eye, Trash2 } from 'lucide-react';
import { Pager } from '../../shared/Pager';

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
  items: ReadonlyArray<AiFailureListItem>;
  total: number;
  offset: number;
  loading: boolean;
  error: string | null;
  /** Active detail drawer state; the container owns the request. */
  detail: AiFailureDetailView | null;
  deleting: boolean;
  onInspectDetail: (item: AiFailureListItem) => void;
  onCloseDetail: () => void;
  onDeleteOne: (item: AiFailureListItem) => void;
  onPageChange: (offset: number) => void;
}

function FailureMetaLine({ item }: { item: AiFailureListItem }) {
  const { t, locale } = useI18n();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-fg-muted">
      {item.eventId ? (
        <span className="truncate">
          {t('hub.ai.failures.field.event')} <code className="font-mono">{item.eventId}</code>
        </span>
      ) : null}
      {item.sourceKey ? (
        <span className="truncate">
          {t('hub.ai.failures.field.source')} <code className="font-mono">{item.sourceKey}</code>
        </span>
      ) : null}
      <span title={t('hub.ai.failures.createdAt')}>
        {formatTimestamp(new Date(item.createdAt).toISOString(), locale)}
      </span>
      <span title={t('hub.ai.failures.expiresAt')}>
        {formatTimestamp(new Date(item.expiresAt).toISOString(), locale)}
      </span>
    </div>
  );
}

/** Detail body rendered inside the drawer; exported separately for isolated UI tests. */
export function AiFailureDetailContent({
  item,
  detail,
}: {
  item: AiFailureListItem;
  detail: AiFailureDetailView;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge tone={STATUS_TONE[item.status]}>{t(`hub.audits.aiStatus.${item.status}`)}</Badge>
        <Badge tone="neutral" mono>
          {t(`hub.ai.failures.kind.${item.kind}`)}
        </Badge>
        <code className="max-w-full truncate font-mono text-[11px] text-fg-muted">
          {item.model}
        </code>
        {item.httpStatus !== null ? (
          <Badge tone="neutral" mono>
            HTTP {item.httpStatus}
          </Badge>
        ) : null}
        <span className="ml-auto shrink-0 text-[11px] text-fg-muted tabular-nums">
          {item.latencyMs}ms
        </span>
      </div>
      <p className="rounded border border-danger/30 bg-danger-soft px-2.5 py-2 font-mono text-[11px] wrap-break-word text-danger">
        {item.error}
      </p>
      <FailureMetaLine item={item} />
      {detail.loading ? (
        <Skeleton className="h-32 w-full" />
      ) : detail.error ? (
        <p role="alert" className="text-xs text-danger">
          {detail.error}
        </p>
      ) : detail.failure ? (
        <div className="flex min-w-0 flex-col gap-3">
          <CodeBlock label={t('hub.ai.failures.systemPrompt')} code={detail.failure.systemPrompt} />
          <CodeBlock label={t('hub.ai.failures.userMessage')} code={detail.failure.userMessage} />
          <CodeBlock
            label={t('hub.ai.failures.rawResponse')}
            code={detail.failure.rawResponse ?? t('hub.ai.failures.noResponse')}
            language="json"
          />
        </div>
      ) : null}
    </div>
  );
}

function FailureRow({
  item,
  props,
}: {
  item: AiFailureListItem;
  props: AiFailureHistoryViewProps;
}) {
  const { t } = useI18n();
  const isLoading = props.detail?.id === item.id && props.detail.loading;

  return (
    <ListItem className="flex shrink-0 flex-col gap-2 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge tone={STATUS_TONE[item.status]}>{t(`hub.audits.aiStatus.${item.status}`)}</Badge>
        <Badge tone="neutral" mono>
          {t(`hub.ai.failures.kind.${item.kind}`)}
        </Badge>
        <span className="max-w-full truncate text-[13px] font-medium text-fg">
          {item.providerName}
        </span>
        <code className="max-w-full truncate font-mono text-[11px] text-fg-muted">
          {item.model}
        </code>
        {item.httpStatus !== null ? (
          <Badge tone="neutral" mono>
            HTTP {item.httpStatus}
          </Badge>
        ) : null}
        <span className="ml-auto shrink-0 text-[11px] text-fg-muted tabular-nums">
          {item.latencyMs}ms
        </span>
      </div>

      <p className="font-mono text-[11px] wrap-break-word text-fg-muted">{item.error}</p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <FailureMetaLine item={item} />
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            loading={isLoading}
            leadingIcon={<Eye className="size-3.5" aria-hidden="true" />}
            onClick={() => props.onInspectDetail(item)}
          >
            {t('hub.ai.failures.inspect')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Trash2 className="size-3.5 text-danger" />}
            disabled={props.deleting}
            onClick={() => props.onDeleteOne(item)}
          >
            {t('common.action.delete')}
          </Button>
        </div>
      </div>
    </ListItem>
  );
}

/** Presentational failure history: every action and fetch is delegated to the container. */
export function AiFailureHistoryList(props: AiFailureHistoryViewProps) {
  const { t } = useI18n();
  const { items, total, offset, loading, error, detail } = props;
  const activeItem = detail ? items.find((item) => item.id === detail.id) : undefined;
  return (
    <div className="flex min-h-0 flex-initial flex-col gap-2.5 overflow-hidden">
      {error ? (
        <p role="alert" className="shrink-0 text-xs text-danger">
          {error}
        </p>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="mg-fade min-h-0 flex-initial overflow-y-auto">
          <Skeleton className="h-40 w-full" />
        </div>
      ) : (
        <ScrollArea className="mg-enter rounded-lg border border-border bg-surface">
          <ul className="flex flex-col divide-y divide-border/70">
            <ListPresence>
              {items.length === 0 ? (
                <ListItem
                  key="empty"
                  className="flex flex-col gap-1 px-3 py-6 text-center text-xs text-fg-muted"
                >
                  <span className="font-medium text-fg">{t('hub.ai.failures.emptyTitle')}</span>
                  <span>{t('hub.ai.failures.emptyDesc')}</span>
                </ListItem>
              ) : (
                items.map((item) => <FailureRow key={item.id} item={item} props={props} />)
              )}
            </ListPresence>
          </ul>
        </ScrollArea>
      )}

      <Pager
        total={total}
        offset={offset}
        pageSize={PAGE_SIZE}
        loading={loading}
        onOffsetChange={props.onPageChange}
      />

      <DrawerPresence>
        {detail && activeItem ? (
          <Drawer
            key={detail.id}
            open
            onOpenChange={(open) => {
              if (!open) props.onCloseDetail();
            }}
            title={activeItem.providerName}
            footer={
              <Button
                variant="outline"
                leadingIcon={<Trash2 className="size-3.5 text-danger" aria-hidden="true" />}
                disabled={props.deleting}
                onClick={() => props.onDeleteOne(activeItem)}
              >
                {t('common.action.delete')}
              </Button>
            }
          >
            <AiFailureDetailContent item={activeItem} detail={detail} />
          </Drawer>
        ) : null}
      </DrawerPresence>
    </div>
  );
}
