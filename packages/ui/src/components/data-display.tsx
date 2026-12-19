import { useState, type ReactNode } from 'react';
import { ScrollArea as BaseScrollArea } from '@base-ui/react/scroll-area';
import { Check, Copy, Inbox } from 'lucide-react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import { AutoHeight, ListItem, ListPresence } from './motion';
import { Button } from './forms';

export interface ScrollAreaProps {
  children: ReactNode;
  /** Accessible region label for keyboard-scrollable containers. */
  label?: string;
  /** Allow horizontal scrolling inside the viewport. Defaults to false. */
  horizontal?: boolean;
  className?: string;
  viewportClassName?: string;
  contentClassName?: string;
}

/**
 * Overlay-scrollbar container backed by Base UI ScrollArea.
 * Native scrollbars are hidden so they occupy zero layout width, preventing header-gutter gaps.
 */
export function ScrollArea({
  children,
  label,
  horizontal = false,
  className,
  viewportClassName,
  contentClassName,
}: ScrollAreaProps) {
  return (
    <BaseScrollArea.Root
      className={cn('relative flex min-h-0 flex-initial flex-col overflow-hidden', className)}
    >
      <BaseScrollArea.Viewport
        role={label ? 'region' : undefined}
        aria-label={label}
        tabIndex={label ? 0 : undefined}
        className={cn(
          'min-h-0 w-full flex-initial [scrollbar-width:none] overflow-y-auto [&::-webkit-scrollbar]:hidden',
          horizontal ? 'overflow-x-auto' : 'overflow-x-hidden',
          viewportClassName,
        )}
      >
        <BaseScrollArea.Content className={cn('min-w-full', contentClassName)}>
          {children}
        </BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        orientation="vertical"
        className="pointer-events-auto absolute top-1 right-0.5 bottom-1 z-20 flex w-1.5 justify-center rounded-full opacity-45 transition-opacity duration-150 data-[hovering]:opacity-100 data-[scrolling]:opacity-100"
      >
        <BaseScrollArea.Thumb className="w-full rounded-full bg-border-strong/80 hover:bg-border-strong" />
      </BaseScrollArea.Scrollbar>
      {horizontal ? (
        <BaseScrollArea.Scrollbar
          orientation="horizontal"
          className="pointer-events-auto absolute right-1 bottom-0.5 left-1 z-20 flex h-1.5 items-center rounded-full opacity-45 transition-opacity duration-150 data-[hovering]:opacity-100 data-[scrolling]:opacity-100"
        >
          <BaseScrollArea.Thumb className="h-full rounded-full bg-border-strong/80 hover:bg-border-strong" />
        </BaseScrollArea.Scrollbar>
      ) : null}
    </BaseScrollArea.Root>
  );
}

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  mono?: boolean;
  title?: string;
  children: ReactNode;
  className?: string;
}

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: 'border-border bg-subtle text-fg-muted',
  accent: 'border-accent/25 bg-accent-soft text-accent',
  success: 'border-success/25 bg-success-soft text-success',
  warning: 'border-warning/30 bg-warning-soft text-warning',
  danger: 'border-danger/30 bg-danger-soft text-danger',
  info: 'border-info/30 bg-info-soft text-info',
};

const BADGE_DOT_TONES: Record<BadgeTone, string> = {
  neutral: 'bg-fg-subtle',
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
};

export function Badge({
  tone = 'neutral',
  dot = false,
  mono = false,
  title,
  children,
  className,
}: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 text-[11px] leading-tight font-medium whitespace-nowrap',
        BADGE_TONES[tone],
        mono && 'font-mono tabular-nums',
        className,
      )}
    >
      {dot ? (
        <span className={cn('size-1.5 rounded-full', BADGE_DOT_TONES[tone])} aria-hidden="true" />
      ) : null}
      {children}
    </span>
  );
}

export interface StatCardProps {
  label: string;
  value: ReactNode;
  mono?: boolean;
  icon?: ReactNode;
  badge?: ReactNode;
  footer?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function StatCard({
  label,
  value,
  mono = false,
  icon,
  badge,
  footer,
  action,
  className,
}: StatCardProps) {
  return (
    <section
      className={cn(
        'flex flex-col justify-between gap-2.5 rounded-lg border border-border bg-surface p-3 sm:gap-3 sm:p-4',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-fg-muted">{label}</span>
        {icon ? (
          <span className="shrink-0 text-fg-subtle" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2">
        <div
          className={cn(
            'min-w-0 truncate text-xl font-semibold tracking-tight text-fg tabular-nums',
            mono && 'font-mono',
          )}
        >
          {value}
        </div>
        {badge ? <div className="shrink-0">{badge}</div> : null}
      </div>
      {footer || action ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2 text-xs text-fg-muted">
          <div className="min-w-0 truncate">{footer}</div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      ) : null}
    </section>
  );
}

export interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return <div aria-hidden="true" className={cn('mg-motion-pulse rounded bg-subtle', className)} />;
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-lg border border-border/80 bg-surface px-4 py-9 text-center',
        className,
      )}
    >
      <div className="inline-flex size-9 items-center justify-center rounded-md border border-border bg-subtle text-fg-muted">
        {icon ?? <Inbox className="size-4" aria-hidden="true" />}
      </div>
      <p className="text-sm font-medium text-fg">{title}</p>
      {description ? <p className="max-w-sm text-xs text-fg-muted">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export interface TableColumn<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  mono?: boolean;
  /** Primary title rendered at top of mobile card. */
  mobilePrimary?: boolean;
  /** Secondary badge rendered opposite the primary title on mobile card. */
  mobileBadge?: boolean;
  /** Omit from mobile card to preserve high-density readability. */
  hideOnMobile?: boolean;
  /** Action cell placed in footer of mobile card and right-aligned on desktop. */
  isAction?: boolean;
  headerClassName?: string;
  cellClassName?: string;
}

export interface ResponsiveTableProps<T> {
  columns: ReadonlyArray<TableColumn<T>>;
  rows: ReadonlyArray<T>;
  getRowKey: (row: T, index: number) => string;
  caption: string;
  loading?: boolean;
  skeletonRows?: number;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  onRowClick?: (row: T) => void;
  /** Column key rendered in the flush mobile footer beside the action cell. */
  mobileStatusKey?: string;
  renderMobileCard?: (row: T, index: number) => ReactNode;
  /**
   * Fill the parent's remaining height and scroll rows internally with a sticky desktop header.
   * The parent must be a flex column with a bounded height.
   */
  fill?: boolean;
  tableClassName?: string;
  className?: string;
}

export function ResponsiveTable<T>({
  columns,
  rows,
  getRowKey,
  caption,
  loading = false,
  skeletonRows = 4,
  emptyTitle,
  emptyDescription,
  emptyAction,
  onRowClick,
  mobileStatusKey,
  renderMobileCard,
  fill = false,
  tableClassName,
  className,
}: ResponsiveTableProps<T>) {
  const { t } = useI18n();

  const wrapBody = (body: ReactNode) =>
    fill ? (
      <div className={cn('flex min-h-0 w-full min-w-0 flex-initial flex-col', className)}>
        {body}
      </div>
    ) : (
      <div className={cn('w-full min-w-0', className)}>
        <AutoHeight>{body}</AutoHeight>
      </div>
    );

  if (loading) {
    return wrapBody(
      <div
        className={cn(
          'mg-fade flex flex-col gap-2 rounded-lg border border-border bg-surface p-3',
          fill && 'min-h-0 flex-initial overflow-y-auto',
        )}
      >
        {Array.from({ length: skeletonRows }, (_, idx) => (
          <Skeleton key={idx} className="h-9 w-full" />
        ))}
      </div>,
    );
  }

  if (rows.length === 0) {
    return wrapBody(
      <EmptyState
        title={emptyTitle ?? t('common.table.empty')}
        description={emptyDescription}
        action={emptyAction}
        className="mg-enter"
      />,
    );
  }

  const primaryCol = columns.find((col) => col.mobilePrimary) ?? columns[0];
  const badgeCol = columns.find((col) => col.mobileBadge);
  const actionCol = columns.find((col) => col.isAction);
  const statusCol = mobileStatusKey
    ? columns.find((col) => col.key === mobileStatusKey && col !== badgeCol)
    : undefined;
  const detailCols = columns.filter(
    (col) =>
      col !== primaryCol &&
      col !== badgeCol &&
      col !== actionCol &&
      col !== statusCol &&
      !col.hideOnMobile,
  );

  const isFixedTable = tableClassName?.includes('table-fixed') ?? false;

  const desktopTable = (
    <table className={cn('w-full border-collapse text-left text-[13px]', tableClassName)}>
      <caption className="sr-only">{caption}</caption>
      <thead
        className={cn(
          'border-b border-border text-[11px] font-medium tracking-wide text-fg-muted uppercase',
          fill ? 'sticky top-0 z-10 bg-subtle' : 'bg-subtle/70',
        )}
      >
        <tr>
          {columns.map((col) => (
            <th
              key={col.key}
              scope="col"
              className={cn(
                'px-3 py-2 font-medium whitespace-nowrap',
                (col.align === 'right' || col.isAction) && 'text-right',
                col.headerClassName,
              )}
            >
              {col.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-border/80">
        <ListPresence>
          {rows.map((row, idx) => (
            <ListItem
              as="tr"
              key={getRowKey(row, idx)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={cn('transition-colors hover:bg-subtle/50', onRowClick && 'cursor-pointer')}
            >
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={cn(
                    'px-3 py-2 align-middle text-fg',
                    isFixedTable && 'min-w-0 overflow-hidden',
                    (col.align === 'right' || col.isAction) && 'text-right',
                    col.mono && 'font-mono text-xs tabular-nums',
                    col.cellClassName,
                  )}
                >
                  {col.cell(row)}
                </td>
              ))}
            </ListItem>
          ))}
        </ListPresence>
      </tbody>
    </table>
  );

  return wrapBody(
    <div className={cn('mg-enter w-full min-w-0', fill && 'flex min-h-0 flex-initial flex-col')}>
      {/* Desktop & tablet dense table */}
      {fill ? (
        <ScrollArea
          label={caption}
          horizontal={!isFixedTable}
          className="hidden max-w-full rounded-lg border border-border bg-surface md:flex"
        >
          {desktopTable}
        </ScrollArea>
      ) : (
        <div
          role="region"
          aria-label={caption}
          tabIndex={0}
          className={cn(
            'hidden max-w-full rounded-lg border border-border bg-surface md:block',
            isFixedTable ? 'overflow-x-hidden' : 'overflow-x-auto',
          )}
        >
          {desktopTable}
        </div>
      )}

      {/* Mobile high-density card list (< 768px) */}
      <div
        className={cn(
          'flex flex-col gap-2 md:hidden',
          fill && 'min-h-0 flex-initial overflow-y-auto',
        )}
        role="list"
        aria-label={caption}
      >
        <ListPresence>
          {rows.map((row, idx) => {
            const key = getRowKey(row, idx);
            if (renderMobileCard) {
              return (
                <ListItem as="div" key={key} role="listitem" className="shrink-0">
                  {renderMobileCard(row, idx)}
                </ListItem>
              );
            }

            return (
              <ListItem
                as="article"
                key={key}
                role="listitem"
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cn(
                  'flex shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface',
                  onRowClick && 'cursor-pointer active:bg-subtle/60',
                )}
              >
                <div
                  className={cn('flex flex-col gap-2 p-2.5', (statusCol || actionCol) && 'pb-0')}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 text-sm font-medium text-fg">
                      {primaryCol ? primaryCol.cell(row) : null}
                    </div>
                    {badgeCol ? <div className="shrink-0">{badgeCol.cell(row)}</div> : null}
                  </div>

                  {detailCols.length > 0 ? (
                    <dl className="grid grid-cols-1 gap-0.5 border-t border-border/60 pt-1.5 text-xs">
                      {detailCols.map((col) => (
                        <div
                          key={col.key}
                          className="flex min-h-6 items-center justify-between gap-3"
                        >
                          <dt className="shrink-0 text-fg-muted">{col.header}</dt>
                          <dd
                            className={cn(
                              'min-w-0 truncate text-right text-fg',
                              col.mono && 'font-mono tabular-nums',
                            )}
                          >
                            {col.cell(row)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                </div>

                {statusCol || actionCol ? (
                  <div className="mt-2 flex min-h-8 items-center justify-between gap-2 border-t border-border/60 px-2.5 py-1.5">
                    {statusCol ? (
                      <div className="flex items-center gap-2 text-xs text-fg-muted">
                        <span>{statusCol.header}</span>
                        {statusCol.cell(row)}
                      </div>
                    ) : (
                      <span />
                    )}
                    {actionCol ? (
                      <div className="flex items-center justify-end gap-1 [&_button]:min-h-6 [&_button]:min-w-6">
                        {actionCol.cell(row)}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </ListItem>
            );
          })}
        </ListPresence>
      </div>
    </div>,
  );
}

export interface CodeBlockProps {
  code: string;
  label?: string;
  language?: string;
  copyable?: boolean;
  className?: string;
  /** Optional highlighted rendering of `code`; copying still uses the raw `code` string. */
  children?: ReactNode;
}

export function CodeBlock({
  code,
  label,
  language,
  copyable = true,
  className,
  children,
}: CodeBlockProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(code);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className={cn('overflow-hidden rounded-lg border border-border bg-subtle/60', className)}>
      {label || language || copyable ? (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-surface/80 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            {label ? <span className="truncate text-xs font-medium text-fg">{label}</span> : null}
            {language ? (
              <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[10px] text-fg-muted uppercase">
                {language}
              </span>
            ) : null}
          </div>
          {copyable ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void handleCopy();
              }}
              aria-label={copied ? t('common.action.copied') : t('common.action.copy')}
              leadingIcon={
                copied ? (
                  <Check className="size-3.5 text-success" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )
              }
            >
              <span>{copied ? t('common.action.copied') : t('common.action.copy')}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
      <pre className="max-w-full min-w-0 p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap text-fg tabular-nums">
        <code>{children ?? code}</code>
      </pre>
    </div>
  );
}

export type DiffSegmentKind = 'plain' | 'redacted' | 'restored' | 'added' | 'removed';

export interface DiffSegment {
  text: string;
  kind: DiffSegmentKind;
  tag?: string;
}

export interface DiffHighlightProps {
  segments: ReadonlyArray<DiffSegment>;
  className?: string;
}

const DIFF_SEGMENT_STYLES: Record<DiffSegmentKind, string> = {
  plain: 'text-fg',
  redacted:
    'rounded border border-warning/35 bg-warning-soft px-1 py-0.5 text-warning font-semibold',
  restored:
    'rounded border border-success/35 bg-success-soft px-1 py-0.5 text-success font-semibold',
  added: 'rounded bg-success-soft px-0.5 text-success',
  removed: 'rounded bg-danger-soft px-0.5 text-danger line-through',
};

export function DiffHighlight({ segments, className }: DiffHighlightProps) {
  return (
    <div
      className={cn(
        'max-w-full min-w-0 rounded-lg border border-border bg-surface p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap tabular-nums',
        className,
      )}
    >
      {segments.map((seg, idx) => (
        <span key={idx} className={DIFF_SEGMENT_STYLES[seg.kind]}>
          {seg.text}
          {seg.tag ? (
            <span className="ml-1 rounded bg-surface/80 px-1 text-[10px] font-medium text-fg-muted">
              {seg.tag}
            </span>
          ) : null}
        </span>
      ))}
    </div>
  );
}
