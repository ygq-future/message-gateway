import type { AiUrgency } from '@mg/shared/contracts';
import { useState } from 'react';
import { Badge, Button, Checkbox, RadioGroup, Select, useI18n } from '@mg/ui';
import { AI_CATEGORIES, knownAiCategory, type AiCategory } from '@mg/shared/contracts';
import {
  effectiveUrgencyLevels,
  urgencyLevelsFromMinimum,
  ORDERED_URGENCIES,
  categoryFilterState,
  resolveCategoryFilterMode,
  switchCategoryFilterMode,
  type CategoryFilterMode,
} from './ai-filters';
import {
  CATEGORY_KEYS,
  URGENCY_KEYS,
  addCategoryValue,
  categoryLabel,
  legacyCategoryValues,
  removeCategoryValue,
  type RoutingDraft,
} from './model';

function detectMinUrgency(urgencies: readonly AiUrgency[]): AiUrgency | null {
  if (urgencies.length === 0) return null;
  for (const candidate of ORDERED_URGENCIES) {
    const expected = ORDERED_URGENCIES.slice(ORDERED_URGENCIES.indexOf(candidate));
    if (
      expected.length === urgencies.length &&
      expected.every((level) => urgencies.includes(level))
    ) {
      return candidate;
    }
  }
  return null;
}

export interface RoutingAiControlsProps {
  draft: RoutingDraft;
  patch: (next: Partial<RoutingDraft>) => void;
  locked: boolean;
}

export function RoutingAiControls({ draft, patch, locked }: RoutingAiControlsProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const filterState = categoryFilterState(draft.aiCategories, draft.aiExcludedCategories);
  const mixedCategories = filterState === 'mixed';
  // Choosing include/exclude before picking any category must stay selected, so the radio group
  // cannot derive its mode from non-empty lists alone.
  const [emptyCategoryMode, setEmptyCategoryMode] = useState<CategoryFilterMode | null>(null);
  const catMode = resolveCategoryFilterMode(filterState, emptyCategoryMode);

  const activeCategoryList =
    catMode === 'exclude' ? draft.aiExcludedCategories : draft.aiCategories;
  const legacyValues = legacyCategoryValues(activeCategoryList);
  const legacyExcludedValues = mixedCategories
    ? legacyCategoryValues(draft.aiExcludedCategories)
    : [];
  const excludedCategorySummary =
    mixedCategories && draft.aiExcludedCategories.length > 0
      ? draft.aiExcludedCategories.map((entry) => categoryLabel(entry, t)).join(', ')
      : null;

  const changeCategoryMode = (nextMode: CategoryFilterMode) => {
    setEmptyCategoryMode(nextMode === 'any' ? null : nextMode);
    patch(switchCategoryFilterMode(draft, nextMode));
  };

  const effectiveUrgencies = effectiveUrgencyLevels(draft);
  const minUrgency = detectMinUrgency(effectiveUrgencies);
  const [urgencyEditorMode, setUrgencyEditorMode] = useState<'min' | 'custom'>(() =>
    draft.aiUrgencies.length > 0 && minUrgency === null ? 'custom' : 'min',
  );

  const toggleCategory = (category: AiCategory, checked: boolean) => {
    const field = catMode === 'exclude' ? 'aiExcludedCategories' : 'aiCategories';
    const current = draft[field];
    const next = checked
      ? addCategoryValue(current, category)
      : removeCategoryValue(current, category);
    patch({ [field]: next });
  };

  const categorySummary = mixedCategories
    ? `${draft.aiCategories.map((c) => categoryLabel(c, t)).join(', ')} / -${draft.aiExcludedCategories.map((c) => categoryLabel(c, t)).join(', ')}`
    : activeCategoryList.length === 0
      ? catMode === 'any'
        ? t('hub.routing.catMode.any')
        : t(catMode === 'exclude' ? 'hub.routing.catMode.exclude' : 'hub.routing.catMode.include')
      : `${catMode === 'exclude' ? t('hub.routing.catMode.exclude') : t('hub.routing.catMode.include')}: ${activeCategoryList.map((c) => categoryLabel(c, t)).join(', ')}`;

  const urgencySummary =
    effectiveUrgencies.length === 0 || minUrgency === 'low'
      ? t('hub.routing.urgencyMode.any')
      : minUrgency
        ? t('hub.routing.urgencyMinLabel', { level: t(URGENCY_KEYS[minUrgency]) })
        : effectiveUrgencies.map((u) => t(URGENCY_KEYS[u])).join(', ');

  const summary = [
    `${t('hub.routing.conditions.aiCategories')}: ${categorySummary}`,
    `${t('hub.routing.conditions.aiUrgencies')}: ${urgencySummary}`,
  ].join(' · ');

  const expanded = open && !locked;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-canvas/50 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-xs leading-snug font-medium text-fg">
            {t('hub.routing.ai.conditions')}
          </p>
          <p className="text-[11px] leading-snug text-fg-muted">{summary}</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={locked}
          aria-expanded={expanded}
          onClick={() => setOpen((prev) => !prev)}
        >
          {expanded ? t('hub.routing.doneEdit') : t('hub.routing.editEntry')}
        </Button>
      </div>

      {expanded ? (
        <div className="mg-enter flex flex-col gap-3 border-t border-border pt-2">
          {/* Categories */}
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-medium text-fg-muted">
              {t('hub.routing.conditions.aiCategories')}
            </span>
            <RadioGroup<CategoryFilterMode>
              value={mixedCategories ? undefined : catMode}
              options={[
                { value: 'any', label: t('hub.routing.catMode.any') },
                { value: 'include', label: t('hub.routing.catMode.include') },
                { value: 'exclude', label: t('hub.routing.catMode.exclude') },
              ]}
              onValueChange={changeCategoryMode}
              aria-label={t('hub.routing.conditions.aiCategories')}
            />
            {mixedCategories ? (
              <div className="flex flex-col gap-1">
                <p className="text-[11px] text-warning">{t('hub.routing.catMixedHint')}</p>
                {excludedCategorySummary ? (
                  <p className="text-[11px] text-fg-muted">
                    {t('hub.routing.conditions.exclude')}: {excludedCategorySummary}
                  </p>
                ) : null}
              </div>
            ) : null}

            {catMode !== 'any' || mixedCategories ? (
              <div className="flex flex-wrap gap-2">
                {AI_CATEGORIES.map((category) => {
                  const checked = activeCategoryList.some(
                    (entry) => knownAiCategory(entry) === category,
                  );
                  return (
                    <Checkbox
                      key={category}
                      checked={checked}
                      onCheckedChange={(next) => toggleCategory(category, next)}
                      label={t(CATEGORY_KEYS[category])}
                    />
                  );
                })}
              </div>
            ) : null}

            {legacyValues.length > 0 || legacyExcludedValues.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {legacyValues.map((legacy) => (
                  <Badge key={legacy} tone="neutral" mono>
                    {legacy}
                  </Badge>
                ))}
                {legacyExcludedValues.map((legacy) => (
                  <Badge key={`ex-${legacy}`} tone="warning" mono>
                    -{legacy}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          {/* Urgency */}
          <div className="flex flex-col gap-2 border-t border-border/70 pt-2">
            <span className="text-[11px] font-medium text-fg-muted">
              {t('hub.routing.conditions.aiUrgencies')}
            </span>
            <RadioGroup
              value={urgencyEditorMode}
              options={[
                { value: 'min', label: t('hub.routing.urgencyMode.min') },
                { value: 'custom', label: t('hub.routing.urgencyMode.custom') },
              ]}
              onValueChange={(val) => setUrgencyEditorMode(val)}
              aria-label={t('hub.routing.urgencyMode.min')}
            />
            {urgencyEditorMode === 'min' ? (
              <Select
                value={minUrgency === 'low' ? 'all' : (minUrgency ?? 'all')}
                options={
                  [
                    { value: 'all', label: t('hub.routing.urgencyMode.any') },
                    ...ORDERED_URGENCIES.slice(1).map((level) => ({
                      value: level,
                      label: t('hub.routing.urgencyMinLabel', { level: t(URGENCY_KEYS[level]) }),
                    })),
                  ] as Array<{ value: 'all' | AiUrgency; label: string }>
                }
                onValueChange={(val) => {
                  patch({
                    aiUrgencies: urgencyLevelsFromMinimum(val, draft.mode),
                  });
                }}
                aria-label={t('hub.routing.conditions.aiUrgencies')}
              />
            ) : (
              <div className="flex flex-wrap gap-2">
                {ORDERED_URGENCIES.map((level) => (
                  <Checkbox
                    key={level}
                    checked={effectiveUrgencies.includes(level)}
                    onCheckedChange={(checked) => {
                      const next = checked
                        ? [...effectiveUrgencies, level]
                        : effectiveUrgencies.filter((u) => u !== level);
                      patch({
                        aiUrgencies: next.length
                          ? next
                          : urgencyLevelsFromMinimum('all', draft.mode),
                      });
                    }}
                    label={t(URGENCY_KEYS[level])}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
