import { useState } from 'react';
import { Button, cn, useI18n } from '@mg/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { parseJumpPage } from '../lib/pagination';

export interface PagerProps {
  total: number;
  offset: number;
  pageSize: number;
  loading?: boolean;
  onOffsetChange: (offset: number) => void;
  className?: string;
}

export function Pager({
  total,
  offset,
  pageSize,
  loading = false,
  onOffsetChange,
  className,
}: PagerProps) {
  const { t } = useI18n();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, Math.floor(offset / pageSize) + 1);
  const [jumpValue, setJumpValue] = useState('');

  const commitJump = () => {
    const target = parseJumpPage(jumpValue, pages);
    setJumpValue('');
    if (target === null || target === page) return;
    onOffsetChange((target - 1) * pageSize);
  };

  return (
    <div
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5',
        className,
      )}
    >
      <span className="text-xs text-fg-muted tabular-nums">
        {t('hub.audits.pageInfo', { page, pages })}
      </span>
      <div className="flex items-center gap-2">
        {pages > 1 ? (
          <form
            className="flex shrink-0 items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              commitJump();
            }}
          >
            <span className="shrink-0 text-xs whitespace-nowrap text-fg-muted">
              {t('hub.audits.jumpToPage')}
            </span>
            <input
              type="text"
              inputMode="numeric"
              value={jumpValue}
              placeholder={String(page)}
              disabled={loading}
              aria-label={t('hub.audits.jumpPageLabel')}
              className={cn(
                'mg-field h-7 w-11 shrink-0 rounded-md border bg-surface px-1.5 text-center font-mono text-xs text-fg tabular-nums transition-colors outline-none placeholder:text-fg-subtle',
                loading && 'cursor-not-allowed bg-subtle opacity-60',
              )}
              onChange={(event) => setJumpValue(event.target.value.replace(/[^\d]/g, ''))}
              onBlur={commitJump}
            />
          </form>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          leadingIcon={<ChevronLeft className="size-3.5" />}
          disabled={offset <= 0 || loading}
          onClick={() => onOffsetChange(Math.max(0, offset - pageSize))}
        >
          {t('hub.audits.prev')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          trailingIcon={<ChevronRight className="size-3.5" />}
          disabled={offset + pageSize >= total || loading}
          onClick={() => onOffsetChange(offset + pageSize)}
        >
          {t('hub.audits.next')}
        </Button>
      </div>
    </div>
  );
}
