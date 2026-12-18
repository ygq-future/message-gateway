import type { ReactNode } from 'react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  /** Optional leading icon rendered in the option row. */
  icon?: ReactNode;
  /** Extra search terms matched together with the label and description. */
  keywords?: string[];
  disabled?: boolean;
}

function matchesSelectQuery(option: SelectOption<string>, normalizedQuery: string): boolean {
  const haystack = [option.label, option.description, ...(option.keywords ?? [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(normalizedQuery);
}

export function filterSelectOptions<T extends string>(
  options: ReadonlyArray<SelectOption<T>>,
  query: string,
): ReadonlyArray<SelectOption<T>> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return options;
  return options.filter((option) => matchesSelectQuery(option, normalized));
}

function enabledValues<T extends string>(options: ReadonlyArray<SelectOption<T>>): T[] {
  const values: T[] = [];
  for (const option of options) {
    if (!option.disabled) values.push(option.value);
  }
  return values;
}

/** Adds every enabled filtered option to the selection, preserving existing order and disabled state. */
export function selectAllFiltered<T extends string>(
  filtered: ReadonlyArray<SelectOption<T>>,
  selected: ReadonlyArray<T>,
): T[] {
  const next = [...selected];
  const seen = new Set<T>(selected);
  for (const value of enabledValues(filtered)) {
    if (!seen.has(value)) {
      seen.add(value);
      next.push(value);
    }
  }
  return next;
}

/** Toggles every enabled filtered option; disabled and non-filtered selections are untouched. */
export function invertFilteredSelection<T extends string>(
  filtered: ReadonlyArray<SelectOption<T>>,
  selected: ReadonlyArray<T>,
): T[] {
  const toggled = new Set<T>(enabledValues(filtered));
  const next = selected.filter((value) => !toggled.has(value));
  const selectedSet = new Set<T>(selected);
  for (const value of toggled) {
    if (!selectedSet.has(value)) next.push(value);
  }
  return next;
}

/** Removes enabled filtered options from the selection; disabled and non-filtered selections stay. */
export function clearFilteredSelection<T extends string>(
  filtered: ReadonlyArray<SelectOption<T>>,
  selected: ReadonlyArray<T>,
): T[] {
  const cleared = new Set<T>(enabledValues(filtered));
  return selected.filter((value) => !cleared.has(value));
}

export interface SelectInputState {
  /** DOM value of the trigger input. */
  value: string;
  /** Placeholder shown when the input value is empty. */
  placeholder: string;
  /** True when the selected label is shown muted in place of an empty query. */
  muted: boolean;
}

/** The selected label is a hint while searching, independent of the editable query. */
export function resolveSelectInputState({
  searchable,
  open,
  query,
  closedValue,
  placeholder,
  searchPlaceholder,
}: {
  searchable: boolean;
  open: boolean;
  query: string | null;
  closedValue: string;
  placeholder: string;
  searchPlaceholder: string;
}): SelectInputState {
  if (!searchable) {
    return { value: closedValue, placeholder, muted: false };
  }
  if (query !== null && query !== '') {
    return { value: query, placeholder: searchPlaceholder, muted: false };
  }
  if (open) {
    return {
      value: '',
      placeholder: closedValue || searchPlaceholder,
      muted: closedValue !== '',
    };
  }
  return { value: closedValue, placeholder, muted: false };
}
