import type { AiUrgency, RoutingContentPreset, RoutingMode } from '@mg/shared/contracts';
import { FILTER_URGENCIES } from '@mg/shared/contracts';
import type { RoutingDraft } from './model';

export const ORDERED_URGENCIES: readonly AiUrgency[] = ['low', 'normal', 'high', 'critical'];

// An omitted threshold in important-only mode uses the engine's default filter.
export function effectiveUrgencyLevels(
  draft: Pick<RoutingDraft, 'mode' | 'notify' | 'aiUrgencies'>,
): readonly AiUrgency[] {
  if (draft.aiUrgencies.length || draft.mode !== 'ai_filter' || draft.notify === 'no')
    return draft.aiUrgencies;
  return FILTER_URGENCIES;
}

export function urgencyLevelsFromMinimum(value: AiUrgency | 'all', mode: RoutingMode): AiUrgency[] {
  if (value === 'all') return mode === 'ai_filter' ? [...ORDERED_URGENCIES] : [];
  return ORDERED_URGENCIES.slice(ORDERED_URGENCIES.indexOf(value));
}

export type CategoryFilterMode = 'any' | 'include' | 'exclude';
type CategoryFilterState = CategoryFilterMode | 'mixed';

export function categoryFilterState(
  categories: readonly string[],
  excluded: readonly string[],
): CategoryFilterState {
  const hasInclude = categories.length > 0;
  const hasExclude = excluded.length > 0;
  if (hasInclude && hasExclude) return 'mixed';
  if (hasInclude) return 'include';
  if (hasExclude) return 'exclude';
  return 'any';
}

export function resolveCategoryFilterMode(
  state: CategoryFilterState,
  pending: CategoryFilterMode | null,
): CategoryFilterMode {
  if (state === 'include' || state === 'exclude') return state;
  if (state === 'mixed') return pending ?? 'include';
  return pending ?? 'any';
}

export function switchCategoryFilterMode(
  draft: Pick<RoutingDraft, 'aiCategories' | 'aiExcludedCategories'>,
  mode: CategoryFilterMode,
): Pick<RoutingDraft, 'aiCategories' | 'aiExcludedCategories'> {
  if (mode === 'any') return { aiCategories: [], aiExcludedCategories: [] };
  const merged = Array.from(new Set([...draft.aiCategories, ...draft.aiExcludedCategories]));
  return mode === 'include'
    ? { aiCategories: merged, aiExcludedCategories: [] }
    : { aiCategories: [], aiExcludedCategories: merged };
}

const SMART_FILTER_URGENCIES: readonly AiUrgency[] = ['high', 'critical'];

export function applyRoutingModeChange(
  draft: Pick<RoutingDraft, 'contentPreset' | 'aiUrgencies' | 'notify'>,
  mode: RoutingMode,
): Partial<RoutingDraft> {
  const nextPreset: RoutingContentPreset =
    mode === 'direct'
      ? draft.contentPreset === 'smart' || draft.contentPreset === 'summary_original'
        ? 'original'
        : draft.contentPreset
      : draft.contentPreset === 'original'
        ? 'smart'
        : draft.contentPreset;
  const nextUrgencies: AiUrgency[] =
    mode === 'ai_filter' && draft.aiUrgencies.length === 0
      ? [...SMART_FILTER_URGENCIES]
      : mode === 'direct'
        ? []
        : draft.aiUrgencies;
  return {
    mode,
    contentPreset: nextPreset,
    aiUrgencies: nextUrgencies,
    notify: mode === 'direct' ? 'any' : draft.notify,
    ...(mode === 'direct'
      ? { aiCategories: [], aiExcludedCategories: [], aiPolicy: 'skip_fast_path' }
      : {}),
  };
}

export function hasNotifyCondition(draft: Pick<RoutingDraft, 'notify'>): boolean {
  return draft.notify !== 'any';
}
