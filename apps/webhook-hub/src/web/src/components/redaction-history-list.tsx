import { DEFAULT_PAGE_SIZE } from '../../../defaults';
import { Badge, Button, Checkbox, Skeleton, useI18n } from '@mg/ui';
import { Eye, EyeOff, Link2, Trash2 } from 'lucide-react';
import {
  formatTimestamp,
  type AiPipelineStatus,
  type AuditStatus,
  type RedactionMappingComparison,
  type RedactionMappingItem,
  type RedactionRestorationStatus,
} from '../api';

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

const STATUS_TONES: Record<RedactionRestorationStatus, 'neutral' | 'success' | 'danger'> = {
  not_applied: 'neutral',
  restored: 'success',
  corrupted: 'danger',
};

export interface RedactionHistoryReveal {
  id: string;
  value: string;
}

export interface RedactionHistoryCompare {
  mappingId: string;
  loading: boolean;
  error?: string;
  auditId: string | null;
  auditStatus: AuditStatus | null;
  aiStatus: AiPipelineStatus | null;
  comparison?: RedactionMappingComparison;
}

export interface RedactionHistoryViewProps {
  items: ReadonlyArray<RedactionMappingItem>;
  total: number;
  offset: number;
  loading: boolean;
  error: string | null;
  selected: ReadonlySet<string>;
  reveal: RedactionHistoryReveal | null;
  revealingId: string | null;
  compare: RedactionHistoryCompare | null;
  clearing: boolean;
  onToggleRow: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onPageChange: (offset: number) => void;
  onReveal: (item: RedactionMappingItem) => void;
  onHide: () => void;
  onCompareAudit: (item: RedactionMappingItem) => void;
  onDeleteOne: (item: RedactionMappingItem) => void;
  onDeleteSelected: () => void;
  onDeleteFiltered: () => void;
}

/** One placeholder-safe field of the comparison, labelled with where the text came from. */
function ComparisonLine({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[11px] text-fg-muted">{label}</dt>
      <dd className="font-mono text-[11px] break-all text-fg">{value ?? '—'}</dd>
    </div>
  );
}

function MappingRow({
  item,
  props,
}: {
  item: RedactionMappingItem;
  props: RedactionHistoryViewProps;
}) {
  const { t, locale } = useI18n();
  const revealed = props.reveal?.id === item.id;
  const revealing = props.revealingId === item.id;
  const compare = props.compare?.mappingId === item.id ? props.compare : null;

  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Checkbox
          checked={props.selected.has(item.id)}
          onCheckedChange={(checked) => props.onToggleRow(item.id, checked)}
          aria-label={`${t('hub.redaction.history.select')} ${item.placeholder}`}
        />
        <Badge tone="neutral" mono>
          {t(`hub.redaction.placeholder.${item.placeholderType}`)}
        </Badge>
        <code className="truncate font-mono text-[11px] text-fg">{item.placeholder}</code>
        <Badge tone={STATUS_TONES[item.restorationStatus]}>
          {t(`hub.redaction.history.status.${item.restorationStatus}`)}
        </Badge>
        <span className="truncate font-mono text-[11px] text-fg-muted">{item.sourceKey}</span>
      </div>

      <p className="flex min-w-0 gap-1.5 font-mono text-[11px] break-words text-fg-muted">
        <span className="shrink-0 font-sans text-[11px]">{t('hub.redaction.history.context')}</span>
        <span className="min-w-0 break-words">{item.context}</span>
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-fg-muted">
          <span className="truncate">
            {t('hub.redaction.history.field.event')}{' '}
            <code className="font-mono">{item.eventId}</code>
          </span>
          {item.auditId ? (
            <span className="truncate">
              {t('hub.redaction.history.field.audit')}{' '}
              <code className="font-mono">{item.auditId}</code>
            </span>
          ) : (
            <span>{t('hub.redaction.history.noAudit')}</span>
          )}
          <span className="truncate">
            {t('hub.redaction.history.field.rule')}{' '}
            <code className="font-mono">
              {item.ruleKey || t('hub.redaction.history.ruleFallback')}
            </code>
          </span>
          <span title={t('hub.redaction.history.createdAt')}>
            {formatTimestamp(new Date(item.createdAt).toISOString(), locale)}
          </span>
          <span title={t('hub.redaction.history.expiresAt')}>
            {formatTimestamp(new Date(item.expiresAt).toISOString(), locale)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {item.auditId ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Link2 className="size-3.5" />}
              loading={compare?.loading === true}
              onClick={() => props.onCompareAudit(item)}
            >
              {t('hub.redaction.history.loadAudit')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            leadingIcon={revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            loading={revealing}
            onClick={() => (revealed ? props.onHide() : props.onReveal(item))}
          >
            {revealing
              ? t('hub.redaction.history.revealing')
              : revealed
                ? t('hub.redaction.history.hide')
                : t('hub.redaction.history.reveal')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={props.clearing}
            onClick={() => props.onDeleteOne(item)}
          >
            {t('common.action.delete')}
          </Button>
        </div>
      </div>

      {revealed ? (
        <section className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning-soft/40 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-medium text-fg">
              {t('hub.redaction.history.revealed')}
            </span>
            <span className="text-[11px] text-fg-muted">
              {t('hub.redaction.history.revealWarning')}
            </span>
          </div>
          <dl className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
            <ComparisonLine
              label={t('hub.redaction.history.placeholder')}
              value={item.placeholder}
            />
            <ComparisonLine
              label={t('hub.redaction.history.compare')}
              value={props.reveal?.value ?? null}
            />
          </dl>
        </section>
      ) : null}

      {compare ? (
        <section className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface p-2.5">
          <span className="text-[11px] font-medium text-fg">
            {t('hub.redaction.history.loadAudit')}
          </span>
          {compare.loading ? (
            <Skeleton className="h-10 w-full" />
          ) : compare.error ? (
            <p role="alert" className="text-[11px] text-danger">
              {compare.error}
            </p>
          ) : compare.comparison ? (
            <>
              <p className="text-[11px] text-fg-muted">
                {t('hub.redaction.history.auditPlaceholderOnly')}
              </p>
              <dl className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
                <ComparisonLine
                  label={t('hub.redaction.history.field.status')}
                  value={
                    compare.auditStatus
                      ? `${t(`hub.audits.status.${compare.auditStatus}`)} · ${
                          compare.aiStatus ? t(`hub.audits.aiStatus.${compare.aiStatus}`) : '—'
                        }`
                      : t('hub.redaction.history.auditMissing')
                  }
                />
                <ComparisonLine
                  label={t('hub.redaction.history.matchedBy')}
                  value={
                    compare.comparison.matchedBy
                      ? t(`hub.redaction.history.match.${compare.comparison.matchedBy}`)
                      : t('hub.redaction.history.auditMissing')
                  }
                />
                <ComparisonLine
                  label={t('hub.redaction.history.auditPlaceholder')}
                  value={compare.comparison.auditPlaceholder}
                />
                <ComparisonLine
                  label={t('hub.redaction.history.rawOutput')}
                  value={compare.comparison.rawOutput}
                />
                <ComparisonLine
                  label={t('hub.redaction.history.restoredOutput')}
                  value={
                    revealed && props.reveal && compare.comparison.rawOutput
                      ? compare.comparison.rawOutput
                          .split(item.placeholder)
                          .join(props.reveal.value)
                      : null
                  }
                />
                <ComparisonLine
                  label={t('hub.redaction.history.outboundStatus')}
                  value={compare.comparison.outboundStatus}
                />
              </dl>
            </>
          ) : (
            <p className="text-[11px] text-fg-muted">{t('hub.redaction.history.auditMissing')}</p>
          )}
        </section>
      ) : null}
    </li>
  );
}

/** Presentational history list: every action is delegated to the container. */
export function RedactionHistoryList(props: RedactionHistoryViewProps) {
  const { t } = useI18n();
  const { items, total, offset, loading, error } = props;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const allSelected = items.length > 0 && items.every((item) => props.selected.has(item.id));

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {items.some((item) => item.restorationStatus === 'corrupted') ? (
        <p
          role="status"
          className="rounded-lg border border-danger/30 bg-danger-soft/40 px-3 py-2 text-[11px] text-danger"
        >
          {t('hub.redaction.history.damagedNotice')}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Checkbox
          checked={allSelected}
          indeterminate={!allSelected && items.some((item) => props.selected.has(item.id))}
          onCheckedChange={(checked) => props.onToggleAll(checked)}
          label={t('hub.redaction.history.selectAll')}
        />
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={props.selected.size === 0 || props.clearing}
            onClick={props.onDeleteSelected}
          >
            {t('hub.redaction.history.deleteSelected', { count: props.selected.size })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Trash2 className="size-3.5" />}
            disabled={total === 0 || props.clearing}
            onClick={props.onDeleteFiltered}
          >
            {t('hub.redaction.history.deleteFiltered', { count: total })}
          </Button>
        </div>
      </div>

      {loading && items.length === 0 ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <ul className="flex flex-col divide-y divide-border/70 overflow-hidden rounded-lg border border-border bg-surface">
          {items.length === 0 ? (
            <li className="flex flex-col gap-1 px-3 py-6 text-center text-xs text-fg-muted">
              <span className="font-medium text-fg">
                {t('hub.redaction.history.emptyFiltered')}
              </span>
              <span>{t('hub.redaction.history.emptyDesc')}</span>
            </li>
          ) : (
            items.map((item) => <MappingRow key={item.id} item={item} props={props} />)
          )}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-fg-muted">
          {t('hub.audits.pageInfo', { page: Math.floor(offset / PAGE_SIZE) + 1, pages })}
        </span>
        <div className="flex items-center gap-2">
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
