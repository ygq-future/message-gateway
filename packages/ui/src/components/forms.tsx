import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Radio as BaseRadio } from '@base-ui/react/radio';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { Check, Eye, EyeOff, Loader2, Minus } from 'lucide-react';
import { cn } from '../cn';
import { useI18n } from '../i18n';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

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
    'border-transparent bg-primary text-primary-fg hover:bg-primary-hover active:scale-[0.97] active:opacity-95 data-[loading=true]:opacity-85 disabled:not-data-[loading=true]:opacity-50 disabled:not-data-[loading=true]:active:scale-100',
  secondary:
    'border-border bg-subtle text-fg hover:border-border-strong hover:bg-elevated active:scale-[0.97] active:opacity-95 data-[loading=true]:opacity-85 disabled:not-data-[loading=true]:opacity-50 disabled:not-data-[loading=true]:active:scale-100',
  outline:
    'border-border bg-surface text-fg hover:border-border-strong hover:bg-subtle active:scale-[0.97] active:opacity-95 data-[loading=true]:opacity-85 disabled:not-data-[loading=true]:opacity-50 disabled:not-data-[loading=true]:active:scale-100',
  ghost:
    'border-transparent bg-transparent text-fg-muted hover:bg-subtle hover:text-fg data-[loading=true]:opacity-85 disabled:not-data-[loading=true]:opacity-50',
  danger:
    'border-transparent bg-danger text-accent-fg hover:opacity-90 active:scale-[0.97] active:opacity-85 data-[loading=true]:opacity-85 disabled:not-data-[loading=true]:opacity-50 disabled:not-data-[loading=true]:active:scale-100',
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
      data-loading={loading ? 'true' : undefined}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border font-medium whitespace-nowrap transition-[color,background-color,border-color,opacity,box-shadow,scale] duration-100 ease-out select-none disabled:cursor-not-allowed',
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
  inputClassName?: string;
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
    inputClassName,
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
        'mg-field flex min-h-8 w-full items-center gap-2 rounded-md border bg-surface px-2.5 text-[13px] text-fg transition-[border-color,box-shadow,background-color,color] duration-150 ease-out',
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
          inputClassName,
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

/** Keeps password managers (Bitwarden, 1Password, LastPass, Proton Pass) off non-login config fields. */
export const PASSWORD_MANAGER_IGNORE = {
  autoComplete: 'off',
  'data-bwignore': 'true',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-protonpass-ignore': 'true',
  'data-form-type': 'other',
} as const;

export interface SecretInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  invalid?: boolean;
  preserveExisting?: boolean;
  mono?: boolean;
  /** Opt in to native `type="password"` ONLY for admin login, password change, and 2FA verification. */
  allowPasswordManager?: boolean;
}

export const SecretInput = forwardRef<HTMLInputElement, SecretInputProps>(function SecretInput(
  {
    invalid = false,
    preserveExisting = false,
    mono = true,
    allowPasswordManager = false,
    placeholder,
    className,
    ...rest
  },
  ref,
) {
  const [visible, setVisible] = useState(false);
  const { t } = useI18n();
  const effectivePlaceholder =
    placeholder ?? (preserveExisting ? t('common.form.leaveBlankToKeep') : undefined);
  const inputType = allowPasswordManager ? (visible ? 'text' : 'password') : 'text';
  const ignoreProps = allowPasswordManager ? undefined : PASSWORD_MANAGER_IGNORE;

  return (
    <Input
      ref={ref}
      type={inputType}
      mono={mono}
      invalid={invalid}
      placeholder={effectivePlaceholder}
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      className={className}
      inputClassName={!allowPasswordManager && !visible ? 'mg-secret-mask' : undefined}
      trailing={
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-pressed={visible}
          aria-label={visible ? t('common.action.hideSecret') : t('common.action.showSecret')}
          className="inline-flex size-7 items-center justify-center rounded text-fg-muted transition-[color,background-color,scale] duration-150 ease-out hover:bg-subtle hover:text-fg active:scale-95"
        >
          {visible ? (
            <EyeOff className="size-3.5" aria-hidden="true" />
          ) : (
            <Eye className="size-3.5" aria-hidden="true" />
          )}
        </button>
      }
      {...ignoreProps}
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
        'mg-field w-full min-w-0 resize-y rounded-md border bg-surface px-2.5 py-2 text-[13px] text-fg transition-[border-color,box-shadow,background-color,color] duration-150 ease-out placeholder:text-fg-subtle disabled:cursor-not-allowed disabled:bg-subtle disabled:opacity-60',
        mono && 'font-mono tabular-nums',
        className,
      )}
      {...rest}
    />
  );
});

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
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-switch-track p-0.5 transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 data-checked:bg-switch-checked',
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
        'inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm border border-border-strong bg-surface text-primary-fg transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary',
        !label && className,
      )}
    >
      <BaseCheckbox.Indicator className="mg-fade flex items-center justify-center">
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
        'inline-flex min-h-6 cursor-pointer items-center gap-2 select-none',
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      {box}
      <span className="min-w-0">
        <span className="block text-xs leading-snug text-fg">{label}</span>
        {description ? (
          <span className="block text-[11px] text-fg-muted">{description}</span>
        ) : null}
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

interface RadioIndicatorRect {
  left: number;
  top: number;
  width: number;
  height: number;
  animate: boolean;
}

export function measureRadioIndicator(
  group: HTMLElement,
  active: HTMLElement,
  animate: boolean,
): RadioIndicatorRect {
  if (active.offsetParent === group) {
    return {
      left: active.offsetLeft,
      top: active.offsetTop,
      width: active.offsetWidth,
      height: active.offsetHeight,
      animate,
    };
  }
  const groupRect = group.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  return {
    left: activeRect.left - groupRect.left - group.clientLeft,
    top: activeRect.top - groupRect.top - group.clientTop,
    width: activeRect.width,
    height: activeRect.height,
    animate,
  };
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
  const [internalValue, setInternalValue] = useState<T | undefined>(defaultValue);
  const activeValue = value !== undefined ? value : internalValue;
  const groupRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const lastValueRef = useRef<T | undefined>(activeValue);
  const hasMeasuredRef = useRef(false);
  const [indicator, setIndicator] = useState<RadioIndicatorRect | null>(null);

  const syncIndicator = useCallback((targetValue: T | undefined, animate: boolean) => {
    const group = groupRef.current;
    if (!group) return;
    const active =
      (targetValue !== undefined ? itemRefs.current.get(targetValue) : undefined) ??
      group.querySelector<HTMLElement>('[data-checked]');
    if (!active) {
      hasMeasuredRef.current = false;
      setIndicator(null);
      return;
    }
    const next = measureRadioIndicator(group, active, animate && hasMeasuredRef.current);
    hasMeasuredRef.current = true;
    setIndicator((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
  }, []);

  useIsomorphicLayoutEffect(() => {
    const valueChanged = lastValueRef.current !== activeValue;
    lastValueRef.current = activeValue;
    syncIndicator(activeValue, valueChanged);
  }, [activeValue, options, syncIndicator]);

  useIsomorphicLayoutEffect(() => {
    const group = groupRef.current;
    if (!group || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      syncIndicator(lastValueRef.current, false);
    });
    observer.observe(group);
    return () => observer.disconnect();
  }, [syncIndicator]);

  return (
    <BaseRadioGroup<T>
      ref={groupRef}
      value={value}
      defaultValue={defaultValue}
      name={name}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onValueChange={(next) => {
        if (value === undefined) setInternalValue(next);
        onValueChange?.(next);
      }}
      className={cn(
        'relative isolate inline-flex w-fit max-w-full shrink-0 flex-wrap items-center gap-1 self-start rounded-md border border-border bg-canvas/60 p-0.5 transition-colors duration-150 ease-out',
        className,
      )}
    >
      {indicator ? (
        <span
          aria-hidden="true"
          data-radio-indicator=""
          className={cn(
            'pointer-events-none absolute top-0 left-0 rounded border border-border-strong bg-elevated shadow-xs',
            indicator.animate &&
              'motion-safe:transition-[transform,width,height] motion-safe:duration-190 motion-safe:ease-out',
          )}
          style={{
            width: `${indicator.width}px`,
            height: `${indicator.height}px`,
            transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
          }}
        />
      ) : null}
      {options.map((option) => (
        <BaseRadio.Root
          key={option.value}
          ref={(node) => {
            if (node) itemRefs.current.set(option.value, node);
            else itemRefs.current.delete(option.value);
          }}
          value={option.value}
          disabled={option.disabled}
          className={cn(
            'group relative z-10 inline-flex min-h-8 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded px-2.5 text-left text-[13px] font-medium text-fg-muted transition-colors duration-150 ease-out hover:text-fg focus-visible:ring-2 focus-visible:ring-border-strong focus-visible:ring-offset-1 focus-visible:ring-offset-surface data-checked:text-fg data-disabled:cursor-not-allowed data-disabled:opacity-45 data-unchecked:hover:bg-subtle/70',
            !indicator &&
              'data-checked:bg-elevated data-checked:shadow-xs data-checked:ring-1 data-checked:ring-border-strong data-checked:ring-inset',
            option.description && 'items-start py-1.5',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'relative inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-border-strong transition-colors duration-150 group-data-checked:border-fg',
              option.description && 'mt-0.5',
            )}
          >
            <BaseRadio.Indicator className="flex items-center justify-center">
              <span className="mg-fade size-1.5 rounded-full bg-fg" />
            </BaseRadio.Indicator>
          </span>
          <span className="relative min-w-0 flex-1">
            <span className="block wrap-break-word whitespace-normal">{option.label}</span>
            {option.description ? (
              <span className="mt-0.5 block text-[11px] leading-snug font-normal wrap-break-word whitespace-normal text-fg-muted">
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
  /** Render a semantic `role="group"` labeled by a `<span>` for composite controls (RadioGroup, checkboxes). */
  asGroup?: boolean;
  hint?: string;
  error?: string;
  required?: boolean;
  className?: string;
  children: ReactNode | ((props: FormFieldRenderProps) => ReactNode);
}

export function FormField({
  label,
  htmlFor,
  asGroup = false,
  hint,
  error,
  required = false,
  className,
  children,
}: FormFieldProps) {
  const autoId = useId();
  const id = htmlFor ?? autoId;
  const labelId = asGroup ? `${id}-label` : undefined;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const invalid = Boolean(error);

  const labelContent = (
    <>
      {label}
      {required ? (
        <span className="ml-0.5 text-danger" aria-hidden="true">
          *
        </span>
      ) : null}
    </>
  );

  return (
    <div
      className={cn('flex flex-col gap-1.5', className)}
      role={asGroup ? 'group' : undefined}
      aria-labelledby={labelId}
      aria-describedby={asGroup ? describedBy : undefined}
    >
      <div className="flex items-baseline justify-between gap-2">
        {asGroup ? (
          <span id={labelId} className="text-xs font-medium text-fg">
            {labelContent}
          </span>
        ) : (
          <label htmlFor={id} className="text-xs font-medium text-fg">
            {labelContent}
          </label>
        )}
      </div>
      {typeof children === 'function' ? children({ id, describedBy, invalid }) : children}
      {hint ? (
        <p id={hintId} className="mg-enter text-[11px] leading-snug text-fg-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="mg-enter text-xs text-danger">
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
