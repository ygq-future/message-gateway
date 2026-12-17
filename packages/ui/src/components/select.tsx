import { useState, useMemo, type KeyboardEvent } from 'react';
import { Combobox as BaseCombobox } from '@base-ui/react/combobox';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import {
  clearFilteredSelection,
  filterSelectOptions,
  invertFilteredSelection,
  selectAllFiltered,
  type SelectOption,
} from './select-model';

export type { SelectOption } from './select-model';

interface SelectCommonProps<T extends string> {
  options: ReadonlyArray<SelectOption<T>>;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  emptyAction?: { label: string; onClick: () => void };
  loading?: boolean;
  loadError?: string;
  onRetry?: () => void;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  name?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
  /** Turns the trigger into a real editable input that filters label, description and keywords. */
  searchable?: boolean;
}

interface SingleSelectProps<T extends string = string> extends SelectCommonProps<T> {
  multiple?: false;
  value?: T | null;
  defaultValue?: T | null;
  onValueChange?: (value: T) => void;
}

interface MultiSelectProps<T extends string = string> extends SelectCommonProps<T> {
  multiple: true;
  value?: T[];
  defaultValue?: T[];
  onValueChange?: (value: T[]) => void;
}

export type SelectProps<T extends string = string> = SingleSelectProps<T> | MultiSelectProps<T>;

export function Select<T extends string = string>(props: SelectProps<T>) {
  const {
    options,
    placeholder,
    emptyText,
    emptyAction,
    loading = false,
    loadError,
    onRetry,
    disabled = false,
    invalid = false,
    id,
    name,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    className,
    searchable = false,
  } = props;
  const { t } = useI18n();
  const isMultiple = props.multiple === true;
  const controlledSingle = isMultiple ? undefined : props.value;
  const stale = controlledSingle != null && !options.some((o) => o.value === controlledSingle);

  if (loading || loadError || options.length === 0) {
    const message = loading
      ? t('common.status.loading')
      : loadError ||
        (stale ? t('common.form.unavailable') : (emptyText ?? t('common.form.noOptions')));
    const action = loading
      ? undefined
      : loadError
        ? onRetry && { label: t('common.action.retry'), onClick: onRetry }
        : emptyAction;
    return (
      <div className="flex flex-wrap items-center gap-2" aria-busy={loading}>
        <button
          type="button"
          disabled
          id={id}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          className={cn(
            'mg-field flex min-h-8 flex-1 items-center rounded-md border bg-subtle px-2.5 py-1 text-left text-[13px] text-fg-muted',
            className,
          )}
        >
          <span role="status">{message}</span>
        </button>
        {action && (
          <button
            type="button"
            disabled={disabled}
            className="cursor-pointer text-xs text-accent hover:underline disabled:opacity-50"
            onClick={action.onClick}
          >
            {action.label}
          </button>
        )}
      </div>
    );
  }

  if (!isMultiple && !searchable) {
    const items = options.map((opt) => ({ value: opt.value, label: opt.label }));
    const singleValueChange = props.onValueChange;
    return (
      <BaseSelect.Root<T>
        value={controlledSingle}
        defaultValue={props.defaultValue}
        items={items}
        disabled={disabled}
        name={name}
        onValueChange={(nextValue) => {
          if (nextValue !== null && singleValueChange) {
            singleValueChange(nextValue);
          }
        }}
      >
        <BaseSelect.Trigger
          id={id}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || stale || undefined}
          data-invalid={invalid || stale || undefined}
          className={cn(
            'mg-field inline-flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-md border bg-surface px-2.5 text-left text-[13px] text-fg transition-colors disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60',
            className,
          )}
        >
          {stale && controlledSingle !== undefined ? (
            <span className="truncate">{t('common.form.unavailable')}</span>
          ) : (
            <BaseSelect.Value
              className="truncate data-placeholder:text-fg-subtle"
              placeholder={placeholder ?? t('common.form.selectPlaceholder')}
            />
          )}
          <BaseSelect.Icon className="shrink-0 text-fg-muted">
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </BaseSelect.Icon>
        </BaseSelect.Trigger>
        <BaseSelect.Portal>
          <BaseSelect.Positioner sideOffset={6} alignItemWithTrigger={false} className="z-50">
            <BaseSelect.Popup className="max-h-[min(18rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) overflow-y-auto rounded-md border border-border bg-elevated p-1 text-fg shadow-md outline-none data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-starting-style:animate-in data-starting-style:fade-in-0 data-starting-style:zoom-in-95">
              <BaseSelect.List className="flex flex-col gap-0.5">
                {options.map((opt) => (
                  <BaseSelect.Item
                    key={opt.value}
                    value={opt.value}
                    disabled={opt.disabled}
                    className="flex min-h-8 shrink-0 cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-[13px] text-fg outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-45 data-highlighted:bg-subtle"
                  >
                    <div className="min-w-0 flex-1">
                      <BaseSelect.ItemText className="block truncate font-medium">
                        {opt.label}
                      </BaseSelect.ItemText>
                      {opt.description ? (
                        <span className="block text-xs wrap-anywhere whitespace-normal text-fg-muted">
                          {opt.description}
                        </span>
                      ) : null}
                    </div>
                    <BaseSelect.ItemIndicator className="shrink-0 text-accent">
                      <Check className="size-3.5" aria-hidden="true" />
                    </BaseSelect.ItemIndicator>
                  </BaseSelect.Item>
                ))}
              </BaseSelect.List>
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </BaseSelect.Portal>
      </BaseSelect.Root>
    );
  }

  return <ComboSelect {...props} />;
}

function ComboSelect<T extends string>(props: SelectProps<T>) {
  const {
    options,
    placeholder,
    searchPlaceholder,
    emptyText,
    disabled = false,
    invalid = false,
    id,
    name,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    className,
    searchable = false,
  } = props;
  const { t } = useI18n();
  const isMultiple = props.multiple === true;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [uncontrolledSingle, setUncontrolledSingle] = useState<T | null>(() =>
    isMultiple ? null : (props.defaultValue ?? null),
  );
  const [uncontrolledMultiple, setUncontrolledMultiple] = useState<T[]>(() =>
    isMultiple ? (props.defaultValue ?? []) : [],
  );

  const selectedSingle = isMultiple
    ? null
    : props.value !== undefined
      ? props.value
      : uncontrolledSingle;
  const selectedValues = isMultiple ? (props.value ?? uncontrolledMultiple) : uncontrolledMultiple;
  const optionByValue = useMemo(
    () => new Map(options.map((option) => [option.value, option])),
    [options],
  );
  const selectedSingleOption =
    selectedSingle === null ? undefined : optionByValue.get(selectedSingle);
  const stale = !isMultiple && selectedSingle !== null && !selectedSingleOption;
  const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues]);
  const selectedOptions = useMemo(
    () => selectedValues.map((value) => optionByValue.get(value) ?? { value, label: value }),
    [selectedValues, optionByValue],
  );
  const activeQuery = searchable ? query : '';
  const filteredOptions = useMemo(
    () => filterSelectOptions(options, activeQuery),
    [options, activeQuery],
  );
  const optionValues = useMemo(() => options.map((option) => option.value), [options]);
  const filteredValues = useMemo(
    () =>
      filteredOptions === options ? optionValues : filteredOptions.map((option) => option.value),
    [filteredOptions, options, optionValues],
  );
  const resolvedPlaceholder = placeholder ?? t('common.form.selectPlaceholder');
  const resolvedSearch = searchPlaceholder ?? t('common.form.searchPlaceholder');
  const resolvedEmpty = emptyText ?? t('common.form.noOptions');
  const selectedLabels = selectedOptions.map((option) => option.label);
  const summary =
    selectedLabels.length === 0
      ? ''
      : selectedLabels.length <= 2
        ? selectedLabels.join(', ')
        : t('common.form.selectedCount', { count: selectedLabels.length });
  const fullSummary = selectedOptions
    .map((option) =>
      option.description ? `${option.label} (${option.description})` : option.label,
    )
    .join(', ');
  const closedInputValue = isMultiple
    ? summary
    : stale
      ? t('common.form.unavailable')
      : (selectedSingleOption?.label ?? '');
  const inputValue = searchable && open ? query : closedInputValue;
  const inputPlaceholder = searchable && open ? resolvedSearch : resolvedPlaceholder;
  const selectableFiltered = filteredOptions.filter((option) => !option.disabled);
  const allFilteredSelected =
    selectableFiltered.length > 0 &&
    selectableFiltered.every((option) => selectedSet.has(option.value));
  const anyFilteredSelected = selectableFiltered.some((option) => selectedSet.has(option.value));

  const closePopup = () => {
    setOpen(false);
    setQuery('');
  };
  const handleOpenChange = (next: boolean, details?: { reason?: string; cancel?: () => void }) => {
    if (next) {
      setOpen(true);
      return;
    }
    if (isMultiple && details?.reason === 'item-press') {
      details.cancel?.();
      return;
    }
    closePopup();
  };
  const handleInputValueChange = (next: string, details?: { reason?: string }) => {
    if (!searchable) return;
    if (details?.reason === 'input-change') {
      setQuery(next);
      setOpen(true);
    }
  };
  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        closePopup();
      }
      return;
    }
    if (event.key === 'ArrowDown' && !open) {
      event.preventDefault();
      setOpen(true);
    }
  };
  const commitMultiple = (next: T[]) => {
    if (!isMultiple) return;
    if (props.value === undefined) setUncontrolledMultiple(next);
    props.onValueChange?.(next);
  };
  const handleMultipleValueChange = (next: T[]) => {
    commitMultiple(next ?? []);
  };
  const handleSingleValueChange = (next: T | null) => {
    if (next === null || isMultiple) return;
    if (props.value === undefined) setUncontrolledSingle(next);
    props.onValueChange?.(next);
    closePopup();
  };

  const comboboxContent = (
    <>
      <div className={cn('relative min-w-0', className)}>
        <BaseCombobox.Input
          id={id}
          readOnly={!searchable}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || stale || undefined}
          data-invalid={invalid || stale || undefined}
          placeholder={inputPlaceholder}
          title={isMultiple && fullSummary ? fullSummary : undefined}
          onFocus={() => {
            if (searchable && !disabled) setOpen(true);
          }}
          onKeyDown={handleInputKeyDown}
          className={cn(
            'mg-field min-h-8 w-full rounded-md border bg-surface pr-8 pl-2.5 text-[13px] text-fg transition-colors placeholder:text-fg-subtle disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60',
            !searchable && 'cursor-pointer caret-transparent',
          )}
        />
        <ChevronDown
          className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-fg-muted"
          aria-hidden="true"
        />
      </div>
      <BaseCombobox.Portal>
        <BaseCombobox.Positioner sideOffset={6} align="start" className="z-50">
          <BaseCombobox.Popup className="flex max-h-[min(20rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) flex-col overflow-hidden rounded-md border border-border bg-elevated p-1 text-fg shadow-md outline-none data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-starting-style:animate-in data-starting-style:fade-in-0 data-starting-style:zoom-in-95">
            {isMultiple ? (
              <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border px-1.5 pt-0.5 pb-1.5 text-[11px] text-fg-muted">
                <span>{t('common.form.selectedCount', { count: selectedValues.length })}</span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"

                    disabled={selectableFiltered.length === 0 || allFilteredSelected}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      commitMultiple(selectAllFiltered(filteredOptions, selectedValues))
                    }
                    className="min-h-6 cursor-pointer rounded px-2 py-1 text-accent hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t('common.form.selectAll')}
                  </button>
                  <button
                    type="button"

                    disabled={selectableFiltered.length === 0}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      commitMultiple(invertFilteredSelection(filteredOptions, selectedValues))
                    }
                    className="min-h-6 cursor-pointer rounded px-2 py-1 text-accent hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t('common.form.invertSelection')}
                  </button>
                  <button
                    type="button"

                    disabled={!anyFilteredSelected}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      commitMultiple(clearFilteredSelection(filteredOptions, selectedValues))
                    }
                    className="min-h-6 cursor-pointer rounded px-2 py-1 text-accent hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t('common.form.clearSelection')}
                  </button>
                </div>
              </div>
            ) : null}
            {filteredOptions.length === 0 ? (
              <p role="status" className="px-2 py-3 text-xs text-fg-muted">
                {activeQuery.trim() ? t('common.form.noMatches') : resolvedEmpty}
              </p>
            ) : (
              <BaseCombobox.List className="flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain">
                {filteredOptions.map((opt) => (
                  <BaseCombobox.Item
                    key={opt.value}
                    value={opt.value}
                    disabled={opt.disabled}
                    className="flex min-h-8 shrink-0 cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-[13px] text-fg outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-45 data-highlighted:bg-subtle"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{opt.label}</span>
                      {opt.description ? (
                        <span className="block text-xs wrap-anywhere whitespace-normal text-fg-muted">
                          {opt.description}
                        </span>
                      ) : null}
                    </span>
                    <BaseCombobox.ItemIndicator className="shrink-0 text-accent">
                      <Check className="size-3.5" aria-hidden="true" />
                    </BaseCombobox.ItemIndicator>
                  </BaseCombobox.Item>
                ))}
              </BaseCombobox.List>
            )}
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </>
  );

  if (isMultiple) {
    return (
      <BaseCombobox.Root<T, true>
        multiple
        items={optionValues}
        filteredItems={filteredValues}
        value={selectedValues}
        onValueChange={handleMultipleValueChange}
        open={open}
        onOpenChange={handleOpenChange}
        inputValue={inputValue}
        onInputValueChange={handleInputValueChange}
        name={name}
        disabled={disabled}
        autoHighlight
      >
        {comboboxContent}
      </BaseCombobox.Root>
    );
  }

  return (
    <BaseCombobox.Root<T, false>
      items={optionValues}
      filteredItems={filteredValues}
      value={selectedSingle}
      onValueChange={handleSingleValueChange}
      open={open}
      onOpenChange={handleOpenChange}
      inputValue={inputValue}
      onInputValueChange={handleInputValueChange}
      name={name}
      disabled={disabled}
      autoHighlight
    >
      {comboboxContent}
    </BaseCombobox.Root>
  );
}
