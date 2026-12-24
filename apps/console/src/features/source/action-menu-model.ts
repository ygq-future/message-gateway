import type { ComponentType, ReactElement, SVGProps } from 'react';
export type ActionMenuIcon = ComponentType<SVGProps<SVGSVGElement>>;

export interface ActionMenuItem {
  id: string;
  label: string;
  title?: string;
  icon?: ActionMenuIcon;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
}

export interface ActionMenuSeparator {
  type: 'separator';
  id?: string;
}

export type ActionMenuEntry = ActionMenuItem | ActionMenuSeparator;

export interface ActionMenuProps {
  trigger: ReactElement;
  items: ReadonlyArray<ActionMenuEntry>;
  label: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
}

export function isSeparator(entry: ActionMenuEntry): entry is ActionMenuSeparator {
  return 'type' in entry && entry.type === 'separator';
}

/** Moves roving focus across enabled menu items, wrapping at both ends. */
export function nextEnabledMenuIndex(
  items: ReadonlyArray<ActionMenuEntry>,
  current: number,
  direction: 1 | -1,
): number {
  for (let step = 1; step <= items.length; step++) {
    const index = (current + step * direction + items.length) % items.length;
    const entry = items[index];
    if (entry && !isSeparator(entry) && !entry.disabled) return index;
  }
  return -1;
}

export function edgeEnabledMenuIndex(
  items: ReadonlyArray<ActionMenuEntry>,
  edge: 'first' | 'last',
): number {
  return edge === 'first' ? nextEnabledMenuIndex(items, -1, 1) : nextEnabledMenuIndex(items, 0, -1);
}
