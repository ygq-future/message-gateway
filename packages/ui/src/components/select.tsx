import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { Combobox as BaseCombobox } from '@base-ui/react/combobox';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import {
  clearFilteredSelection,
  filterSelectOptions,
  invertFilteredSelection,
  resolveSelectInputState,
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
  /** Optional helper line rendered under the trigger as a single truncated line. */
  description?: string;
  /** Optional content rendered at the bottom of the popup panel (e.g. AI readiness notice). */
  footer?: ReactNode;
  /** Popup width follows the trigger by default; content mode sizes to the panel content up to viewport limits. */
  popupWidth?: 'trigger' | 'content';
  /** Inline renders a compact ghost trigger; field renders the standard bordered field trigger. */
  triggerVariant?: 'field' | 'inline';
  triggerTone?: 'default' | 'warning';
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
  bulkActions?: boolean;
  value?: T[];
  defaultValue?: T[];
  onValueChange?: (value: T[]) => void;
}

export type SelectProps<T extends string = string> = SingleSelectProps<T> | MultiSelectProps<T>;

const TOOLTIP_POPUP_CLASS =
  'max-w-[min(20rem,var(--available-width))] origin-(--transform-origin) rounded-md border border-border bg-elevated px-2.5 py-1.5 text-xs font-medium text-fg shadow-md duration-150 ease-out data-ending-style:animate-out data-ending-style:fade-out-0 data-starting-style:animate-in data-starting-style:fade-in-0';

function OverflowTooltip({
  content,
  children,
  measureRef,
  disabled = false,
  hoverOnly = false,
}: {
  content: ReactNode;
  children: ReactElement;
  measureRef: RefObject<HTMLElement | null>;
  disabled?: boolean;
  hoverOnly?: boolean;
}) {
  const [overflow, setOverflow] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const check = useCallback(() => {
    const element = measureRef.current;
    if (!element) {
      setOverflow(false);
      return;
    }
    setOverflow(
      element.scrollWidth > element.clientWidth + 1 ||
        element.scrollHeight > element.clientHeight + 1,
    );
  }, [measureRef]);

  useEffect(() => {
    check();
    const element = measureRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [check, content, measureRef]);

  const isDisabled = disabled || !overflow;

  return (
    <BaseTooltip.Root
      disabled={isDisabled}
      open={isDisabled ? false : tooltipOpen}
      onOpenChange={(next, details) => {
        if (next && hoverOnly && details?.reason === 'trigger-focus') return;
        setTooltipOpen(next);
      }}
    >
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side="top" sideOffset={6} className="z-50">
          <BaseTooltip.Popup role="tooltip" className={TOOLTIP_POPUP_CLASS}>
            <span className="block max-h-52 overflow-y-auto wrap-anywhere whitespace-pre-wrap">
              {content}
            </span>
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

function OverflowText({ text, className, id }: { text: string; className?: string; id?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <OverflowTooltip content={text} measureRef={ref} disabled={!text}>
      <span ref={ref} id={id} className={cn('block min-w-0 truncate', className)}>
        {text}
      </span>
    </OverflowTooltip>
  );
}

export function Select<T extends string = string>(props: SelectProps<T>) {
  const {
    options,
    emptyText,
    emptyAction,
    loading = false,
    loadError,
    onRetry,
    disabled = false,
    id,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    className,
  } = props;
  const { t } = useI18n();
  if (loading || loadError || options.length === 0) {
    const stale = !props.multiple && props.value != null;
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
            'mg-field flex min-h-8 flex-1 items-center gap-1.5 rounded-md border bg-subtle px-2.5 py-1 text-left text-[13px] text-fg-muted',
            className,
          )}
        >
          {loading ? (
            <Loader2 className="mg-motion-spin size-3.5 shrink-0" aria-hidden="true" />
          ) : null}
          <span key={message} role="status" className="mg-fade">
            {message}
          </span>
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

  return <ComboSelect {...props} />;
}

function ComboSelect<T extends string>(props: SelectProps<T>) {
  const {
    options,
    placeholder,
    searchPlaceholder,
    emptyText,
    description,
    footer,
    popupWidth = 'trigger',
    triggerVariant = 'field',
    triggerTone = 'default',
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
  const inline = triggerVariant === 'inline';
  const descriptionId = useId();
  const tooltipMeasureRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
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
  const activeQuery = searchable ? (query ?? '') : '';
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
  // Open/focus shows the selected label as a muted placeholder until typing starts; blur/Escape
  // or clearing the query restores it without selecting any input text.
  const inputState = resolveSelectInputState({
    searchable,
    open,
    query,
    closedValue: closedInputValue,
    placeholder: resolvedPlaceholder,
    searchPlaceholder: resolvedSearch,
  });
  const triggerTooltipText = isMultiple ? fullSummary : closedInputValue;
  const describedBy = description
    ? [ariaDescribedBy, descriptionId].filter(Boolean).join(' ')
    : ariaDescribedBy;
  const selectableFiltered = filteredOptions.filter((option) => !option.disabled);
  const allFilteredSelected =
    selectableFiltered.length > 0 &&
    selectableFiltered.every((option) => selectedSet.has(option.value));
  const anyFilteredSelected = selectableFiltered.some((option) => selectedSet.has(option.value));

  const closePopup = () => {
    setOpen(false);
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
  const handleOpenChangeComplete = (nextOpen: boolean) => {
    if (!nextOpen) setQuery(null);
  };
  const handleInputValueChange = (next: string, details?: { reason?: string }) => {
    if (!searchable || details?.reason !== 'input-change') return;
    setQuery(next || null);
    setOpen(true);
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
      return;
    }
    if (!searchable && !open && (event.key === 'Enter' || event.key === ' ')) {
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

  const trigger = (
    <div
      ref={triggerRef}
      data-invalid={invalid || stale || undefined}
      data-popup-open={open || undefined}
      data-disabled={disabled || undefined}
      className={cn(
        'mg-field mg-select-trigger group relative flex min-w-0 items-center rounded-md border transition-[border-color,box-shadow,background-color,color] duration-150 ease-out',
        inline
          ? 'mg-select-inline min-h-7 max-w-full overflow-hidden pl-1.5 text-xs'
          : 'min-h-8 w-full pl-2.5 text-[13px]',
        triggerTone === 'warning' ? 'text-warning' : 'text-fg',
        disabled
          ? cn('cursor-not-allowed opacity-60', !inline && 'bg-subtle')
          : inline
            ? 'bg-transparent'
            : 'bg-surface',
      )}
    >
      <BaseCombobox.Input
        id={id}
        readOnly={!searchable}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || stale || undefined}
        data-invalid={invalid || stale || undefined}
        placeholder={inputState.placeholder}
        onFocus={() => {
          if (searchable && !disabled) setOpen(true);
        }}
        onKeyDown={handleInputKeyDown}
        className={cn(
          'max-w-full min-w-0 bg-transparent text-inherit outline-none disabled:cursor-not-allowed',
          inputState.muted ? 'placeholder:text-fg-muted' : 'placeholder:text-fg-subtle',
          inline ? 'field-sizing-content w-auto py-1 pr-5' : 'w-full py-1.5 pr-6',
          !searchable && 'cursor-pointer caret-transparent select-none',
        )}
      />
      <span
        ref={tooltipMeasureRef}
        aria-hidden="true"
        className={cn(
          'pointer-events-none invisible absolute inset-y-0 block overflow-hidden whitespace-nowrap',
          inline ? 'right-5 left-1.5' : 'right-6 left-2.5',
        )}
      >
        {triggerTooltipText}
      </span>
      <ChevronDown
        className={cn(
          'pointer-events-none absolute top-1/2 size-3.5 -translate-y-1/2 text-fg-muted transition-transform duration-150 ease-out group-data-[popup-open]:rotate-180',
          inline ? 'right-1.5' : 'right-2.5',
        )}
        aria-hidden="true"
      />
    </div>
  );

  const triggerWithTooltip = (
    <OverflowTooltip
      content={triggerTooltipText}
      measureRef={tooltipMeasureRef}
      disabled={!triggerTooltipText || open}
      hoverOnly
    >
      {trigger}
    </OverflowTooltip>
  );

  const comboboxContent = (
    <>
      {description ? (
        <div className={cn('flex min-w-0 flex-col gap-1', className)}>
          {triggerWithTooltip}
          <OverflowText
            id={descriptionId}
            text={description}
            className="text-[11px] leading-snug text-fg-muted"
          />
        </div>
      ) : (
        <div className={cn('min-w-0', inline ? 'inline-flex max-w-full' : 'relative', className)}>
          {triggerWithTooltip}
        </div>
      )}
      <BaseCombobox.Portal>
        <BaseCombobox.Backdrop
          className="fixed inset-0 z-50"
          onClick={(event) => event.stopPropagation()}
        />
        <BaseCombobox.Positioner anchor={triggerRef} sideOffset={6} align="start" className="z-50">
          <BaseCombobox.Popup
            className={cn(
              'flex max-h-[min(20rem,var(--available-height))] origin-(--transform-origin) flex-col overflow-hidden rounded-md border border-border-strong/70 bg-elevated text-fg shadow-lg transition-[opacity,scale] duration-200 ease-out outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 motion-reduce:transition-none',
              popupWidth === 'content'
                ? 'w-max max-w-[min(22rem,var(--available-width))]'
                : 'w-(--anchor-width) max-w-(--available-width)',
            )}
          >
            {props.multiple && props.bulkActions !== false ? (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border px-2.5 py-1.5 text-[11px] text-fg-muted">
                <span>{t('common.form.selectedCount', { count: selectedValues.length })}</span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={selectableFiltered.length === 0 || allFilteredSelected}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      commitMultiple(selectAllFiltered(filteredOptions, selectedValues))
                    }
                    className="min-h-6 cursor-pointer rounded px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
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
                    className="min-h-6 cursor-pointer rounded px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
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
                    className="min-h-6 cursor-pointer rounded px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t('common.form.clearSelection')}
                  </button>
                </div>
              </div>
            ) : null}
            {filteredOptions.length === 0 ? (
              <p role="status" className="mg-fade px-2 py-2.5 text-xs text-fg-muted">
                {activeQuery.trim() ? t('common.form.noMatches') : resolvedEmpty}
              </p>
            ) : (
              <BaseCombobox.List className="flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1">
                {filteredOptions.map((opt) => {
                  const hasDescription = Boolean(opt.description);
                  return (
                    <BaseCombobox.Item
                      key={opt.value}
                      value={opt.value}
                      disabled={opt.disabled}
                      className={cn(
                        'flex min-h-7 w-full shrink-0 cursor-pointer gap-2 rounded px-2 text-left text-[13px] text-fg transition-colors outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-45 data-highlighted:bg-subtle data-selected:text-accent',
                        hasDescription ? 'items-start py-1.5' : 'items-center py-1',
                      )}
                    >
                      {opt.icon ? (
                        <span
                          className={cn(
                            'flex size-3.5 shrink-0 items-center justify-center',
                            hasDescription && 'mt-0.5',
                          )}
                          aria-hidden="true"
                        >
                          {opt.icon}
                        </span>
                      ) : null}
                      <span className="flex min-w-0 flex-1 flex-col text-left">
                        <OverflowText
                          text={opt.label}
                          className={cn('font-medium', hasDescription && 'leading-snug')}
                        />
                        {opt.description ? (
                          <OverflowText
                            text={opt.description}
                            className="text-[11px] leading-snug text-fg-muted"
                          />
                        ) : null}
                      </span>
                      <span
                        className={cn(
                          'flex size-3.5 shrink-0 items-center justify-center text-accent',
                          hasDescription && 'mt-0.5',
                        )}
                        aria-hidden="true"
                      >
                        <BaseCombobox.ItemIndicator>
                          <Check className="mg-fade size-3.5" aria-hidden="true" />
                        </BaseCombobox.ItemIndicator>
                      </span>
                    </BaseCombobox.Item>
                  );
                })}
              </BaseCombobox.List>
            )}
            {footer ? (
              <div className="w-0 min-w-full shrink-0 border-t border-border px-2.5 py-2 text-xs whitespace-normal text-fg-muted">
                {footer}
              </div>
            ) : null}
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
        filter={null}
        value={selectedValues}
        onValueChange={handleMultipleValueChange}
        open={open}
        onOpenChange={handleOpenChange}
        onOpenChangeComplete={handleOpenChangeComplete}
        inputValue={inputState.value}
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
      filter={null}
      value={selectedSingle}
      onValueChange={handleSingleValueChange}
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={handleOpenChangeComplete}
      inputValue={inputState.value}
      onInputValueChange={handleInputValueChange}
      name={name}
      disabled={disabled}
      autoHighlight
    >
      {comboboxContent}
    </BaseCombobox.Root>
  );
}
