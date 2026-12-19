import { cloneElement, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { Popover, cn } from '@mg/ui';

import {
  type ActionMenuEntry,
  type ActionMenuProps,
  isSeparator,
  edgeEnabledMenuIndex,
  nextEnabledMenuIndex,
} from './action-menu-model';

function ActionMenuContent({
  items,
  label,
  onClose,
}: {
  items: ReadonlyArray<ActionMenuEntry>;
  label: string;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(() => edgeEnabledMenuIndex(items, 'first'));

  const focusIndex = (index: number) => {
    if (index < 0) return;
    setActiveIndex(index);
    menuRef.current
      ?.querySelector<HTMLButtonElement>(`[data-action-menu-index="${index}"]`)
      ?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusIndex(nextEnabledMenuIndex(items, activeIndex, 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusIndex(nextEnabledMenuIndex(items, activeIndex, -1));
        break;
      case 'Home':
        event.preventDefault();
        focusIndex(edgeEnabledMenuIndex(items, 'first'));
        break;
      case 'End':
        event.preventDefault();
        focusIndex(edgeEnabledMenuIndex(items, 'last'));
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        onClose();
        break;
      default:
        break;
    }
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-0.5"
    >
      {items.map((entry, index) => {
        if (isSeparator(entry)) {
          return (
            <div
              key={entry.id ?? `separator-${index}`}
              role="separator"
              className="my-0.5 h-px bg-border"
            />
          );
        }
        const Icon = entry.icon;
        const isActive = index === activeIndex && !entry.disabled;
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            tabIndex={isActive ? 0 : -1}
            disabled={entry.disabled}
            data-action-menu-index={index}
            data-destructive={entry.destructive ? '' : undefined}
            onClick={() => {
              if (entry.disabled) return;
              onClose();
              entry.onSelect();
            }}
            onPointerEnter={() => {
              if (!entry.disabled) setActiveIndex(index);
            }}
            onFocus={() => {
              if (!entry.disabled) setActiveIndex(index);
            }}
            className={cn(
              'group flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium whitespace-nowrap transition-[color,background-color,scale] duration-150 ease-out outline-none select-none active:scale-[0.99] disabled:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent',
              entry.destructive
                ? 'text-danger hover:bg-danger-soft focus-visible:bg-danger-soft'
                : 'text-fg hover:bg-subtle focus-visible:bg-subtle',
              entry.disabled &&
                'cursor-not-allowed opacity-45 hover:bg-transparent focus-visible:bg-transparent focus-visible:outline-none',
            )}
          >
            {Icon ? (
              <Icon
                className={cn(
                  'size-3.5 shrink-0 transition-colors',
                  entry.destructive
                    ? 'text-danger'
                    : 'text-fg-muted group-hover:text-fg group-focus-visible:text-fg',
                  entry.disabled && 'opacity-70',
                )}
                aria-hidden="true"
              />
            ) : null}
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
          </button>
        );
      })}
    </div>
  );
}

type TriggerProps = {
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  'aria-haspopup'?: string;
};

export function ActionMenu({
  trigger,
  items,
  label,
  align = 'end',
  side = 'bottom',
  className,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  if (!items.some((entry) => !isSeparator(entry))) {
    return null;
  }
  const triggerElement = trigger as ReactElement<TriggerProps>;
  const enhancedTrigger = cloneElement(triggerElement, {
    'aria-haspopup': 'menu',
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      triggerElement.props.onKeyDown?.(event);
      if (!event.defaultPrevented && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        setOpen(true);
      }
    },
  });

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={enhancedTrigger}
      side={side}
      align={align}
      width="content"
      className={className}
    >
      <ActionMenuContent items={items} label={label} onClose={() => setOpen(false)} />
    </Popover>
  );
}
