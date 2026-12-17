import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Input, Popover, useI18n } from '@mg/ui';
import { Check, ChevronDown, Search, X } from 'lucide-react';

import {
  type SearchableMultiSelectOption,
  filterMultiSelectOptions,
  moveMultiSelectIndex,
  toggleMultiSelectValue,
} from './selection';

export interface SearchableMultiSelectProps {
  options: ReadonlyArray<SearchableMultiSelectOption>;
  selected: ReadonlyArray<string>;
  onChange: (next: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  clearLabel?: string;
  selectAllLabel?: string;
  'aria-label'?: string;
  disabled?: boolean;
  className?: string;
}

export function SearchableMultiSelect({
  options,
  selected,
  onChange,
  placeholder,
  searchPlaceholder,
  emptyText,
  clearLabel,
  selectAllLabel,
  'aria-label': ariaLabel,
  disabled = false,
  className,
}: SearchableMultiSelectProps) {
  const { t } = useI18n();
  const controlId = useId();
  const listId = `${controlId}-list`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedOptions = useMemo(() => {
    const byValue = new Map(options.map((option) => [option.value, option]));
    return selected.map((value) => byValue.get(value) ?? { value, label: value });
  }, [options, selected]);
  const filtered = useMemo(() => filterMultiSelectOptions(options, query), [options, query]);

  const resolvedPlaceholder = placeholder ?? t('common.form.selectPlaceholder');
  const resolvedSearch = searchPlaceholder ?? resolvedPlaceholder;
  const resolvedEmpty = emptyText ?? t('common.form.noOptions');
  const resolvedClear = clearLabel ?? t('hub.routing.sourceSelect.clear');
  const resolvedSelectAll = selectAllLabel ?? t('hub.routing.sourceSelect.selectAll');

  const summary =
    selectedOptions.length === 0
      ? null
      : selectedOptions.length <= 2
        ? selectedOptions.map((option) => option.label).join(', ')
        : t('hub.routing.sourceSelect.summary', {
            first: selectedOptions[0]?.label ?? '',
            count: selectedOptions.length,
          });
  const fullSummary = selectedOptions
    .map((option) =>
      option.description ? `${option.label} (${option.description})` : option.label,
    )
    .join('、');

  const resetPopupState = () => {
    setQuery('');
    setActiveIndex(0);
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) resetPopupState();
  };

  const activeOption = filtered[activeIndex];

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault();
      const next = moveMultiSelectIndex(activeIndex, filtered.length, event.key);
      setActiveIndex(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!activeOption) return;
      onChange(toggleMultiSelectValue(selected, activeOption.value));
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      handleOpenChange(false);
    }
  };

  const selectAllFiltered = () => {
    if (filtered.length === 0) return;
    onChange(Array.from(new Set([...selected, ...filtered.map((option) => option.value)])));
  };
  const allFilteredSelected =
    filtered.length > 0 && filtered.every((option) => selectedSet.has(option.value));

  return (
    <div className={['flex min-w-0 items-center gap-1.5', className].filter(Boolean).join(' ')}>
      <div className="min-w-0 flex-1">
        <Popover
          open={open}
          onOpenChange={handleOpenChange}
          align="start"
          className="p-2"
          trigger={
            <button
              type="button"
              id={controlId}
              disabled={disabled}
              aria-label={ariaLabel}
              aria-haspopup="listbox"
              aria-expanded={open}
              aria-controls={listId}
              title={fullSummary || undefined}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && !open) {
                  event.preventDefault();
                  setOpen(true);
                }
              }}
              className="mg-field inline-flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md border bg-surface px-2.5 py-1 text-left text-[13px] text-fg transition-colors disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60"
            >
              <span className={`min-w-0 flex-1 truncate ${summary ? 'text-fg' : 'text-fg-subtle'}`}>
                {summary ?? resolvedPlaceholder}
              </span>
              {selected.length > 0 ? (
                <span className="shrink-0 rounded bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-fg-muted">
                  {t('hub.routing.sourceSelect.selectedCount', { count: selected.length })}
                </span>
              ) : null}
              <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
            </button>
          }
        >
          <div className="flex w-80 max-w-[min(20rem,calc(100vw-2rem))] flex-col gap-2">
            <Input
              type="search"
              autoFocus
              role="combobox"
              aria-label={ariaLabel ?? resolvedSearch}
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeOption ? `${listId}-${activeIndex}` : undefined}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder={resolvedSearch}
              leadingIcon={<Search className="size-3.5" aria-hidden="true" />}
            />
            <div className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
              <span>{t('hub.routing.sourceSelect.selectedCount', { count: selected.length })}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={filtered.length === 0 || allFilteredSelected}
                  onClick={selectAllFiltered}
                  className="rounded px-1.5 py-0.5 text-accent hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {resolvedSelectAll}
                </button>
                <button
                  type="button"
                  disabled={selected.length === 0}
                  onClick={() => onChange([])}
                  className="rounded px-1.5 py-0.5 text-accent hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {resolvedClear}
                </button>
              </div>
            </div>
            <div
              id={listId}
              role="listbox"
              aria-multiselectable="true"
              aria-label={ariaLabel ?? resolvedSearch}
              className="flex max-h-64 flex-col gap-0.5 overflow-y-auto"
            >
              {filtered.length === 0 ? (
                <p className="px-2 py-3 text-xs text-fg-muted">{resolvedEmpty}</p>
              ) : (
                filtered.map((option, index) => {
                  const isSelected = selectedSet.has(option.value);
                  const isActive = index === activeIndex;
                  return (
                    <button
                      key={option.value}
                      id={`${listId}-${index}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      tabIndex={-1}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => onChange(toggleMultiSelectValue(selected, option.value))}
                      className={`flex min-h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left outline-none ${
                        isActive ? 'bg-subtle' : 'hover:bg-subtle'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border ${
                          isSelected
                            ? 'border-fg bg-fg text-surface'
                            : 'border-border-strong bg-surface'
                        }`}
                      >
                        {isSelected ? <Check className="size-3 stroke-[2.5]" /> : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-fg">
                          {option.label}
                        </span>
                        {option.description ? (
                          <span className="block truncate text-[11px] text-fg-muted">
                            {option.description}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </Popover>
      </div>
      {selected.length > 0 && !disabled ? (
        <button
          type="button"
          aria-label={resolvedClear}
          title={resolvedClear}
          onClick={() => onChange([])}
          className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-subtle hover:text-fg"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
