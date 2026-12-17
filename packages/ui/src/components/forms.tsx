import {
  forwardRef,
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Radio as BaseRadio } from '@base-ui/react/radio';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { Check, ChevronDown, Eye, EyeOff, Loader2, Minus } from 'lucide-react';
import { cn } from '../cn';
import { useI18n } from '../i18n';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'icon';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'border-transparent bg-primary text-primary-fg hover:bg-primary-hover active:opacity-95 disabled:opacity-50',
  secondary:
    'border-border bg-subtle text-fg hover:border-border-strong hover:bg-elevated active:opacity-95 disabled:opacity-50',
  outline:
    'border-border bg-surface text-fg hover:border-border-strong hover:bg-subtle active:opacity-95 disabled:opacity-50',
  ghost:
    'border-transparent bg-transparent text-fg-muted hover:bg-subtle hover:text-fg disabled:opacity-50',
  danger:
    'border-transparent bg-danger text-accent-fg hover:opacity-90 active:opacity-85 disabled:opacity-50',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'min-h-7 px-2.5 text-xs',
  md: 'min-h-8 px-3 text-[13px]',
  icon: 'min-h-8 min-w-8 p-0',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    type = 'button',
    loading = false,
    disabled = false,
    leadingIcon,
    trailingIcon,
    className,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border font-medium whitespace-nowrap transition-colors select-none disabled:cursor-not-allowed',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className="mg-motion-spin size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        leadingIcon
      )}
      {children}
      {!loading ? trailingIcon : null}
    </button>
  );
});

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  type?: 'text' | 'email' | 'url' | 'search' | 'tel' | 'password' | 'numeric';
  signed?: boolean;
  mono?: boolean;
  invalid?: boolean;
  leadingIcon?: ReactNode;
  trailing?: ReactNode;
}

function numericText(value: string, decimal: boolean, signed: boolean) {
  const sign = signed && value.startsWith('-') ? '-' : '';
  const dot = decimal ? value.indexOf('.') : -1;
  if (dot < 0) return sign + value.replace(/\D/g, '');
  return `${sign}${value.slice(0, dot).replace(/\D/g, '')}.${value.slice(dot + 1).replace(/\D/g, '')}`;
}

function numericChange(
  onChange: InputProps['onChange'],
  decimal: boolean,
  signed: boolean,
  value: InputProps['value'],
): InputProps['onChange'] {
  return (event) => {
    const input = event.currentTarget;
    const original = input.value;
    const next = numericText(original, decimal, signed);
    if (original !== next) {
      const caret = input.selectionStart;
      input.value = next;
      if (caret !== null) {
        const offset = numericText(original.slice(0, caret), decimal, signed).length;
        input.setSelectionRange(offset, offset);
      }
      if (value !== undefined && next === String(value)) return;
    }
    onChange?.(event);
  };
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    type = 'text',
    signed = false,
    mono = false,
    invalid = false,
    leadingIcon,
    trailing,
    inputMode,
    className,
    ...rest
  },
  ref,
) {
  const htmlType = type === 'numeric' ? 'text' : type;
  const resolvedInputMode = type === 'numeric' ? (inputMode ?? 'numeric') : inputMode;
  const numeric = resolvedInputMode === 'numeric' || resolvedInputMode === 'decimal';

  return (
    <div
      data-invalid={invalid || undefined}
      className={cn(
        'mg-field flex min-h-8 w-full items-center gap-2 rounded-md border bg-surface px-2.5 text-[13px] text-fg transition-colors',
        rest.disabled && 'cursor-not-allowed bg-subtle opacity-60',
        className,
      )}
    >
      {leadingIcon ? (
        <span className="shrink-0 text-fg-muted" aria-hidden="true">
          {leadingIcon}
        </span>
      ) : null}
      <input
        ref={ref}
        type={htmlType}
        inputMode={resolvedInputMode}
        aria-invalid={invalid || undefined}
        className={cn(
          'w-full min-w-0 bg-transparent py-1.5 text-inherit outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed',
          mono && 'font-mono tabular-nums',
        )}
        {...rest}
        onChange={
          numeric
            ? numericChange(rest.onChange, resolvedInputMode === 'decimal', signed, rest.value)
            : rest.onChange
        }
      />
      {trailing ? <span className="shrink-0">{trailing}</span> : null}
    </div>
  );
});

export interface SecretInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  invalid?: boolean;
  preserveExisting?: boolean;
  mono?: boolean;
}

export const SecretInput = forwardRef<HTMLInputElement, SecretInputProps>(function SecretInput(
  { invalid = false, preserveExisting = false, mono = true, placeholder, className, ...rest },
  ref,
) {
  const [visible, setVisible] = useState(false);
  const { t } = useI18n();
  const effectivePlaceholder =
    placeholder ?? (preserveExisting ? t('common.form.leaveBlankToKeep') : undefined);

  return (
    <Input
      ref={ref}
      type={visible ? 'text' : 'password'}
      mono={mono}
      invalid={invalid}
      placeholder={effectivePlaceholder}
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      className={className}
      trailing={
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-pressed={visible}
          aria-label={visible ? t('common.action.hideSecret') : t('common.action.showSecret')}
          className="inline-flex size-7 items-center justify-center rounded text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
        >
          {visible ? (
            <EyeOff className="size-3.5" aria-hidden="true" />
          ) : (
            <Eye className="size-3.5" aria-hidden="true" />
          )}
        </button>
      }
      {...rest}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { mono = false, invalid = false, rows = 4, className, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid || undefined}
      data-invalid={invalid || undefined}
      className={cn(
        'mg-field w-full min-w-0 resize-y rounded-md border bg-surface px-2.5 py-2 text-[13px] text-fg transition-colors placeholder:text-fg-subtle disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60',
        mono && 'font-mono tabular-nums',
        className,
      )}
      {...rest}
    />
  );
});

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  value?: T | null;
  defaultValue?: T | null;
  onValueChange?: (value: T) => void;
  options: ReadonlyArray<SelectOption<T>>;
  placeholder?: string;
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
}

export function Select<T extends string = string>({
  value,
  defaultValue,
  onValueChange,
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
}: SelectProps<T>) {
  const { t } = useI18n();
  const selected = value === undefined ? defaultValue : value;
  const stale = Boolean(selected) && !options.some((option) => option.value === selected);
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
            className="text-xs text-accent hover:underline disabled:opacity-50"
            onClick={action.onClick}
          >
            {action.label}
          </button>
        )}
      </div>
    );
  }
  const items = options.map((opt) => ({ value: opt.value, label: opt.label }));

  return (
    <BaseSelect.Root<T>
      value={value}
      defaultValue={defaultValue}
      items={items}
      disabled={disabled}
      name={name}
      onValueChange={(nextValue) => {
        if (nextValue !== null && onValueChange) {
          onValueChange(nextValue);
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
        {stale && value !== undefined ? (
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
          <BaseSelect.Popup className="max-h-72 min-w-(--anchor-width) overflow-y-auto rounded-md border border-border bg-elevated p-1 text-fg shadow-md outline-none data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-starting-style:animate-in data-starting-style:fade-in-0 data-starting-style:zoom-in-95">
            <BaseSelect.List className="flex flex-col gap-0.5">
              {options.map((opt) => (
                <BaseSelect.Item
                  key={opt.value}
                  value={opt.value}
                  disabled={opt.disabled}
                  className="flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-[13px] text-fg outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-45 data-highlighted:bg-subtle"
                >
                  <div className="min-w-0 flex-1">
                    <BaseSelect.ItemText className="block truncate font-medium">
                      {opt.label}
                    </BaseSelect.ItemText>
                    {opt.description ? (
                      <span className="block truncate text-xs text-fg-muted">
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

export interface SwitchProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
  id?: string;
  name?: string;
  'aria-label'?: string;
  className?: string;
}

export function Switch({
  checked,
  defaultChecked,
  onCheckedChange,
  disabled = false,
  label,
  description,
  id,
  name,
  'aria-label': ariaLabel,
  className,
}: SwitchProps) {
  const autoId = useId();
  const controlId = id ?? autoId;

  const switchEl = (
    <BaseSwitch.Root
      id={controlId}
      name={name}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      aria-label={!label ? ariaLabel : undefined}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-switch-track p-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-checked:bg-switch-checked',
        !label && className,
      )}
    >
      <BaseSwitch.Thumb className="block size-4 rounded-full bg-switch-thumb shadow-xs ring-1 ring-switch-thumb-ring transition-transform duration-150 ease-out data-checked:translate-x-4" />
    </BaseSwitch.Root>
  );

  if (!label) return switchEl;

  return (
    <label
      htmlFor={controlId}
      className={cn(
        'inline-flex min-h-8 cursor-pointer items-center gap-2.5 select-none',
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      {switchEl}
      <span className="min-w-0">
        <span className="block text-sm font-medium text-fg md:text-[13px]">{label}</span>
        {description ? <span className="block text-xs text-fg-muted">{description}</span> : null}
      </span>
    </label>
  );
}

export interface CheckboxProps {
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
  id?: string;
  name?: string;
  'aria-label'?: string;
  className?: string;
}

export function Checkbox({
  checked,
  defaultChecked,
  indeterminate = false,
  onCheckedChange,
  disabled = false,
  label,
  description,
  id,
  name,
  'aria-label': ariaLabel,
  className,
}: CheckboxProps) {
  const autoId = useId();
  const controlId = id ?? autoId;

  const box = (
    <BaseCheckbox.Root
      id={controlId}
      name={name}
      checked={checked}
      defaultChecked={defaultChecked}
      indeterminate={indeterminate}
      disabled={disabled}
      aria-label={!label ? ariaLabel : undefined}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cn(
        'inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-border-strong bg-surface text-primary-fg transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary',
        !label && className,
      )}
    >
      <BaseCheckbox.Indicator className="flex items-center justify-center">
        {indeterminate ? (
          <Minus className="size-3 stroke-[2.5]" aria-hidden="true" />
        ) : (
          <Check className="size-3 stroke-[2.5]" aria-hidden="true" />
        )}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );

  if (!label) return box;

  return (
    <label
      htmlFor={controlId}
      className={cn(
        'inline-flex min-h-8 cursor-pointer items-center gap-2 select-none',
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      {box}
      <span className="min-w-0">
        <span className="block text-sm font-medium text-fg md:text-[13px]">{label}</span>
        {description ? <span className="block text-xs text-fg-muted">{description}</span> : null}
      </span>
    </label>
  );
}

export interface RadioOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface RadioGroupProps<T extends string = string> {
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  options: ReadonlyArray<RadioOption<T>>;
  name?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  className?: string;
}

export function RadioGroup<T extends string = string>({
  value,
  defaultValue,
  onValueChange,
  options,
  name,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  className,
}: RadioGroupProps<T>) {
  return (
    <BaseRadioGroup<T>
      value={value}
      defaultValue={defaultValue}
      name={name}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onValueChange={(next) => {
        onValueChange?.(next);
      }}
      className={cn(
        'inline-flex w-fit max-w-full shrink-0 flex-wrap items-center gap-1 self-start rounded-md border border-border bg-canvas/60 p-0.5',
        className,
      )}
    >
      {options.map((option) => (
        <BaseRadio.Root
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded px-2.5 text-[13px] font-medium text-fg-muted transition-colors hover:bg-subtle hover:text-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent has-[:focus-visible]:ring-offset-1 has-[:focus-visible]:ring-offset-surface data-checked:bg-surface data-checked:text-fg data-checked:shadow-2xs data-disabled:cursor-not-allowed data-disabled:opacity-45"
        >
          <span
            aria-hidden="true"
            className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-border-strong"
          >
            <BaseRadio.Indicator className="flex items-center justify-center">
              <span className="size-1.5 rounded-full bg-accent" />
            </BaseRadio.Indicator>
          </span>
          <span className="min-w-0">
            <span className="block truncate">{option.label}</span>
            {option.description ? (
              <span className="block truncate text-[11px] font-normal text-fg-muted">
                {option.description}
              </span>
            ) : null}
          </span>
        </BaseRadio.Root>
      ))}
    </BaseRadioGroup>
  );
}

export interface FormFieldRenderProps {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
}

export interface FormFieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
  children: ReactNode | ((props: FormFieldRenderProps) => ReactNode);
}

export function FormField({
  label,
  htmlFor,
  hint,
  error,
  required = false,
  className,
  children,
}: FormFieldProps) {
  const autoId = useId();
  const id = htmlFor ?? autoId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const invalid = Boolean(error);

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-fg">
          {label}
          {required ? (
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      </div>
      {typeof children === 'function' ? children({ id, describedBy, invalid }) : children}
      {hint ? (
        <p id={hintId} className="text-[11px] leading-snug text-fg-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface StickyFormActionsProps {
  children: ReactNode;
  className?: string;
}

export function StickyFormActions({ children, className }: StickyFormActionsProps) {
  return (
    <div
      className={cn(
        'mg-sticky-actions sticky bottom-0 z-20 -mx-4 mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface/95 px-4 pt-3 backdrop-blur-xs md:static md:mx-0 md:border-t md:bg-transparent md:px-0 md:pb-0 md:backdrop-blur-none [&>button]:min-w-0 [&>button]:flex-1 sm:[&>button]:flex-none',
        className,
      )}
    >
      {children}
    </div>
  );
}
