import type { ComponentType, ReactElement, SVGProps } from 'react';
export type ActionMenuIcon = ComponentType<SVGProps<SVGSVGElement>>;

export const ACTION_MENU_TIERS = ['base', 'sm', 'md', 'lg'] as const;
export type ActionMenuTier = (typeof ACTION_MENU_TIERS)[number];
export type ActionInlineTier = Exclude<ActionMenuTier, 'base'>;

const ACTION_TIER_RANK: Record<ActionMenuTier, number> = {
  base: 0,
  sm: 1,
  md: 2,
  lg: 3,
};

export interface ActionMenuItem {
  id: string;
  label: string;
  icon?: ActionMenuIcon;
  onSelect: () => void;
  disabled?: boolean;
  destructive?: boolean;
  inlineFrom?: ActionInlineTier;
}

export type InlineActionMenuItem = ActionMenuItem & { inlineFrom: ActionInlineTier };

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

/** Every action that becomes a compact inline button at or above its container tier. */
export function inlineActionItems(items: ReadonlyArray<ActionMenuEntry>): InlineActionMenuItem[] {
  return items.filter(
    (entry): entry is InlineActionMenuItem => !isSeparator(entry) && entry.inlineFrom !== undefined,
  );
}

/** Actions promoted inline for a specific container tier. */
export function inlineActionsForTier(
  items: ReadonlyArray<ActionMenuEntry>,
  tier: ActionMenuTier,
): InlineActionMenuItem[] {
  const rank = ACTION_TIER_RANK[tier];
  return inlineActionItems(items).filter((entry) => rank >= ACTION_TIER_RANK[entry.inlineFrom]);
}

/** Menu entries remaining at a container tier, trimming separators orphaned by promoted actions. */
export function overflowMenuItems(
  items: ReadonlyArray<ActionMenuEntry>,
  tier: ActionMenuTier,
): ActionMenuEntry[] {
  const rank = ACTION_TIER_RANK[tier];
  const result: ActionMenuEntry[] = [];
  let pendingSeparator: ActionMenuSeparator | null = null;
  for (const entry of items) {
    if (isSeparator(entry)) {
      if (result.length > 0) pendingSeparator ??= entry;
      continue;
    }
    if (entry.inlineFrom && rank >= ACTION_TIER_RANK[entry.inlineFrom]) continue;
    if (pendingSeparator) {
      result.push(pendingSeparator);
      pendingSeparator = null;
    }
    result.push(entry);
  }
  return result;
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
