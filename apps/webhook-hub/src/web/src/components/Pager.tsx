import { Button, cn, useI18n } from '@mg/ui';
import { ChevronLeft, ChevronRight } from 'lucide-react';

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

  return (
    <div
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3',
        className,
      )}
    >
      <span className="text-xs text-fg-muted">{t('hub.audits.pageInfo', { page, pages })}</span>
      <div className="flex items-center gap-2">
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
