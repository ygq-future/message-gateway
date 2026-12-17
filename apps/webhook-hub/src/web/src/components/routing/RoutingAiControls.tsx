import { useState } from 'react';
import { Badge, Button, Checkbox, RadioGroup, Select, useI18n } from '@mg/ui';
import { AI_CATEGORIES, knownAiCategory, type AiCategory } from '../../../../ai-policy';
import { FILTER_URGENCIES } from '../../../../defaults';
import type { AiUrgency } from '../../api';
import {
  CATEGORY_KEYS,
  URGENCY_KEYS,
  addCategoryValue,
  categoryLabel,
  legacyCategoryValues,
  removeCategoryValue,
  type RoutingDraft,
} from './model';

const ORDERED_URGENCIES: readonly AiUrgency[] = ['low', 'normal', 'high', 'critical'];

function urgenciesFromMin(minUrgency: AiUrgency): AiUrgency[] {
  const index = ORDERED_URGENCIES.indexOf(minUrgency);
  return ORDERED_URGENCIES.slice(Math.max(index, 0));
}

function detectMinUrgency(urgencies: readonly AiUrgency[]): AiUrgency | null {
  if (urgencies.length === 0) return null;
  for (const candidate of ORDERED_URGENCIES) {
    const expected = urgenciesFromMin(candidate);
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

/**
 * One AI condition area: a single summary line with one edit toggle. The three groups (category,
 * urgency, recommendation) only appear together after expanding, and stay read-only while AI is
 * not ready.
 */
export function RoutingAiControls({ draft, patch, locked }: RoutingAiControlsProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  const hasInclude = draft.aiCategories.length > 0;
  const hasExclude = draft.aiExcludedCategories.length > 0;
  const mixedCategories = hasInclude && hasExclude;
  const catMode: 'any' | 'include' | 'exclude' = hasInclude
    ? 'include'
    : hasExclude
      ? 'exclude'
      : 'any';

  const activeCategoryList =
    catMode === 'exclude' ? draft.aiExcludedCategories : draft.aiCategories;
  const legacyValues = legacyCategoryValues(activeCategoryList);
  const legacyExcludedValues = mixedCategories
    ? legacyCategoryValues(draft.aiExcludedCategories)
    : [];

  const minUrgency = detectMinUrgency(draft.aiUrgencies);
  const effectiveUrgencies =
    draft.aiUrgencies.length > 0
      ? draft.aiUrgencies
      : draft.mode === 'ai_filter'
        ? [...FILTER_URGENCIES]
        : [];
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
      ? t('hub.routing.catMode.any')
      : `${catMode === 'exclude' ? t('hub.routing.catMode.exclude') : t('hub.routing.catMode.include')}: ${activeCategoryList.map((c) => categoryLabel(c, t)).join(', ')}`;

  const urgencySummary =
    effectiveUrgencies.length === 0
      ? t('hub.routing.catMode.any')
      : minUrgency
        ? t('hub.routing.urgencyMinLabel', { level: t(URGENCY_KEYS[minUrgency]) })
        : effectiveUrgencies.map((u) => t(URGENCY_KEYS[u])).join(', ');

  const adviceSummary =
    draft.notify === 'yes'
      ? t('hub.routing.advice.notifyOnly')
      : draft.notify === 'no'
        ? t('hub.routing.advice.includeMuted')
        : t('hub.routing.advice.any');

  const summary = [
    `${t('hub.routing.conditions.aiCategories')}: ${categorySummary}`,
    `${t('hub.routing.conditions.aiUrgencies')}: ${urgencySummary}`,
    `${t('hub.routing.adviceLabel')}: ${adviceSummary}`,
  ].join(' · ');

  const expanded = open && !locked;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <span className="text-xs font-medium text-fg">{t('hub.routing.ai.conditions')}</span>
          <p className="mt-0.5 text-[11px] text-fg-muted">{summary}</p>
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
        <div className="flex flex-col gap-3 border-t border-border pt-2">
          {/* Categories */}
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-medium text-fg-muted">
              {t('hub.routing.conditions.aiCategories')}
            </span>
            {mixedCategories ? (
              <p className="text-[11px] text-warning">{t('hub.routing.catMixedHint')}</p>
            ) : (
              <RadioGroup
                value={catMode}
                options={[
                  { value: 'any', label: t('hub.routing.catMode.any') },
                  { value: 'include', label: t('hub.routing.catMode.include') },
                  { value: 'exclude', label: t('hub.routing.catMode.exclude') },
                ]}
                onValueChange={(nextMode) => {
                  if (nextMode === 'any') {
                    patch({ aiCategories: [], aiExcludedCategories: [] });
                  } else if (nextMode === 'include') {
                    patch({
                      aiCategories:
                        draft.aiCategories.length > 0
                          ? draft.aiCategories
                          : draft.aiExcludedCategories,
                      aiExcludedCategories: [],
                    });
                  } else {
                    patch({
                      aiExcludedCategories:
                        draft.aiExcludedCategories.length > 0
                          ? draft.aiExcludedCategories
                          : draft.aiCategories,
                      aiCategories: [],
                    });
                  }
                }}
                aria-label={t('hub.routing.conditions.aiCategories')}
              />
            )}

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
                value={minUrgency ?? 'all'}
                options={
                  [
                    { value: 'all', label: t('hub.routing.catMode.any') },
                    ...ORDERED_URGENCIES.map((level) => ({
                      value: level,
                      label: t('hub.routing.urgencyMinLabel', { level: t(URGENCY_KEYS[level]) }),
                    })),
                  ] as Array<{ value: 'all' | AiUrgency; label: string }>
                }
                onValueChange={(val) => {
                  patch({
                    aiUrgencies: val === 'all' ? [] : urgenciesFromMin(val),
                  });
                }}
                aria-label={t('hub.routing.conditions.aiUrgencies')}
              />
            ) : (
              <div className="flex flex-wrap gap-2">
                {ORDERED_URGENCIES.map((level) => (
                  <Checkbox
                    key={level}
                    checked={draft.aiUrgencies.includes(level)}
                    onCheckedChange={(checked) => {
                      const next = checked
                        ? Array.from(new Set([...draft.aiUrgencies, level]))
                        : draft.aiUrgencies.filter((u) => u !== level);
                      patch({ aiUrgencies: next });
                    }}
                    label={t(URGENCY_KEYS[level])}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Recommendation */}
          <div className="flex flex-col gap-2 border-t border-border/70 pt-2">
            <span className="text-[11px] font-medium text-fg-muted">
              {t('hub.routing.adviceLabel')}
            </span>
            <RadioGroup
              value={draft.notify}
              options={[
                { value: 'any', label: t('hub.routing.advice.any') },
                { value: 'yes', label: t('hub.routing.advice.notifyOnly') },
                { value: 'no', label: t('hub.routing.advice.includeMuted') },
              ]}
              onValueChange={(val) => patch({ notify: val })}
              aria-label={t('hub.routing.adviceLabel')}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
