import type { BackupSectionGroup, BackupSectionId } from '@mg/shared/contracts';
import { Badge, Checkbox, cn, useI18n } from '@mg/ui';
import { useMemo, type ReactNode } from 'react';
import { groupItems } from './backup-envelope';

export interface BackupChecklistItem {
  id: BackupSectionId;
  group: BackupSectionGroup;
  count: number;
}

export interface BackupSectionChecklistProps<T extends BackupChecklistItem> {
  items: readonly T[];
  selected: ReadonlySet<BackupSectionId>;
  onToggle: (id: BackupSectionId, checked: boolean) => void;
  isDisabled?: (item: T) => boolean;
  renderBadges?: (item: T) => ReactNode;
  renderNote?: (item: T) => ReactNode;
  className?: string;
}

/** Shared grouped section checklist used by both backup export and import preview cards. */
export function BackupSectionChecklist<T extends BackupChecklistItem>({
  items,
  selected,
  onToggle,
  isDisabled,
  renderBadges,
  renderNote,
  className,
}: BackupSectionChecklistProps<T>) {
  const { t } = useI18n();
  const grouped = useMemo(() => groupItems(items), [items]);

  return (
    <div
      className={cn(
        'divide-y divide-border overflow-hidden rounded-md border border-border',
        className,
      )}
    >
      {grouped.map(({ group, items: groupList }) => (
        <div
          key={group}
          className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-start sm:gap-4"
        >
          <span className="w-24 shrink-0 pt-0.5 text-[11px] font-semibold tracking-wide text-fg-muted">
            {t(`hub.backup.group.${group}`)}
          </span>
          <div className="flex min-w-0 flex-1 flex-col divide-y divide-border/50">
            {groupList.map((item) => {
              const disabled = isDisabled?.(item) ?? false;
              const note = renderNote?.(item);
              return (
                <div key={item.id} className="flex flex-col gap-1 py-1 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <Checkbox
                      checked={!disabled && selected.has(item.id)}
                      disabled={disabled}
                      onCheckedChange={(checked) => onToggle(item.id, checked)}
                      label={t(`hub.backup.section.${item.id}`)}
                    />
                    <div className="flex shrink-0 items-center gap-1.5">
                      {renderBadges?.(item)}
                      <Badge tone="neutral" mono className="min-w-12 justify-center">
                        {t('hub.backup.itemCount', { count: item.count })}
                      </Badge>
                    </div>
                  </div>
                  {note}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
