import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Toast as BaseToast } from '@base-ui/react/toast';
import { AlertCircle, Check, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { AnimatePresence, LazyMotion, MotionConfig, domMax, m } from 'motion/react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import { Button, StickyFormActions } from './forms';

export interface UiMotionProviderProps {
  children: ReactNode;
}

export function UiMotionProvider({ children }: UiMotionProviderProps) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domMax} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastInput {
  title: string;
  description?: string;
  tone?: ToastTone;
  timeout?: number;
}

const TOAST_STYLES: Record<ToastTone, { border: string; icon: typeof Info; color: string }> = {
  info: { border: 'border-border', icon: Info, color: 'text-info' },
  success: { border: 'border-success/35', icon: CheckCircle2, color: 'text-success' },
  warning: { border: 'border-warning/35', icon: TriangleAlert, color: 'text-warning' },
  error: { border: 'border-danger/35', icon: AlertCircle, color: 'text-danger' },
};

function ToastViewportList() {
  const { toasts } = BaseToast.useToastManager();
  const { t } = useI18n();

  return (
    <BaseToast.Portal>
      <BaseToast.Viewport className="fixed right-3 bottom-3 z-50 flex w-[min(360px,calc(100vw-1.5rem))] flex-col gap-2 outline-none sm:right-4 sm:bottom-4">
        {toasts.map((toast) => {
          const tone: ToastTone =
            toast.type === 'success' ||
            toast.type === 'warning' ||
            toast.type === 'error' ||
            toast.type === 'info'
              ? toast.type
              : 'info';
          const style = TOAST_STYLES[tone];
          const Icon = style.icon;

          const hasDescription = Boolean(toast.description);

          return (
            <BaseToast.Root
              key={toast.id}
              toast={toast}
              className={cn(
                'flex gap-2.5 rounded-lg border bg-elevated px-3 py-2 text-fg shadow-lg transition-all duration-150 data-ending-style:translate-y-2 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0',
                hasDescription ? 'items-start py-2.5' : 'items-center',
                style.border,
              )}
            >
              <Icon
                className={cn('size-4 shrink-0', hasDescription && 'mt-0.5', style.color)}
                aria-hidden="true"
              />
              <BaseToast.Content className="min-w-0 flex-1">
                {toast.title ? (
                  <BaseToast.Title className="text-[13px] leading-snug font-medium text-fg">
                    {toast.title}
                  </BaseToast.Title>
                ) : null}
                {toast.description ? (
                  <BaseToast.Description className="mt-0.5 text-xs text-fg-muted">
                    {toast.description}
                  </BaseToast.Description>
                ) : null}
              </BaseToast.Content>
              <BaseToast.Close
                aria-label={t('common.action.close')}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
              >
                <X className="size-3.5" aria-hidden="true" />
              </BaseToast.Close>
            </BaseToast.Root>
          );
        })}
      </BaseToast.Viewport>
    </BaseToast.Portal>
  );
}

export interface ToastProviderProps {
  children: ReactNode;
  timeout?: number;
  limit?: number;
}

export function ToastProvider({ children, timeout = 4500, limit = 4 }: ToastProviderProps) {
  return (
    <BaseToast.Provider timeout={timeout} limit={limit}>
      {children}
      <ToastViewportList />
    </BaseToast.Provider>
  );
}

export function useToast() {
  const { add, close } = BaseToast.useToastManager();

  return useMemo(
    () => ({
      notify(input: ToastInput) {
        const tone = input.tone ?? 'info';
        return add({
          title: input.title,
          description: input.description,
          type: tone,
          timeout: input.timeout,
          priority: tone === 'error' ? 'high' : 'low',
        });
      },
      dismiss(id: string) {
        close(id);
      },
    }),
    [add, close],
  );
}

export interface TabItem {
  value: string;
  label: string;
  badge?: string | number;
  disabled?: boolean;
  content: ReactNode;
}

export interface TabsProps {
  items: ReadonlyArray<TabItem>;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Fill the parent flex column's remaining height so active tab panels can scroll internally. */
  fill?: boolean;
  className?: string;
}

export function Tabs({
  items,
  value,
  defaultValue,
  onValueChange,
  fill = false,
  className,
}: TabsProps) {
  const fallback = defaultValue ?? items[0]?.value ?? '';
  const indicatorId = useId();
  const activeValue = value ?? fallback;

  return (
    <BaseTabs.Root
      value={value}
      defaultValue={value === undefined ? fallback : undefined}
      onValueChange={(next) => {
        if (typeof next === 'string') {
          onValueChange?.(next);
        }
      }}
      className={cn('flex flex-col gap-3', fill && 'min-h-0 flex-1', className)}
    >
      <BaseTabs.List className="relative flex max-w-full shrink-0 items-center gap-1 overflow-x-auto border-b border-border pb-px">
        {items.map((item) => {
          const isControlledActive = value !== undefined && activeValue === item.value;
          return (
            <BaseTabs.Tab
              key={item.value}
              value={item.value}
              disabled={item.disabled}
              className="relative inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium whitespace-nowrap text-fg-muted transition-colors hover:text-fg disabled:cursor-not-allowed disabled:opacity-45 data-active:text-fg"
            >
              <span>{item.label}</span>
              {item.badge !== undefined ? (
                <span className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-fg-muted tabular-nums">
                  {item.badge}
                </span>
              ) : null}
              {isControlledActive ? (
                <m.span
                  layoutId={`tabs-indicator-${indicatorId}`}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="pointer-events-none absolute right-1 bottom-0 left-1 h-0.5 rounded-full bg-fg"
                />
              ) : null}
            </BaseTabs.Tab>
          );
        })}
        {value === undefined ? (
          <BaseTabs.Indicator className="pointer-events-none absolute bottom-0 left-0 h-0.5 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-fg transition-all duration-150 ease-out" />
        ) : null}
      </BaseTabs.List>

      {items.map((item) => (
        <BaseTabs.Panel
          key={item.value}
          value={item.value}
          className={cn('outline-none', fill && 'flex min-h-0 flex-1 flex-col [&[hidden]]:hidden')}
        >
          {item.content}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  );
}

export interface WizardStep {
  id: string;
  title: string;
  summary?: string;
  content: ReactNode;
  canProceed?: boolean;
}

export interface StepWizardProps {
  steps: ReadonlyArray<WizardStep>;
  currentStep: number;
  onStepChange: (nextStep: number) => void;
  onComplete?: () => void | Promise<void>;
  completing?: boolean;
  completeLabel?: string;
  allowStepJump?: boolean;
  className?: string;
}

export function StepWizard({
  steps,
  currentStep,
  onStepChange,
  onComplete,
  completing = false,
  completeLabel,
  allowStepJump = false,
  className,
}: StepWizardProps) {
  const { t } = useI18n();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const previousStepRef = useRef(currentStep);

  const clampedIndex = Math.max(0, Math.min(currentStep, Math.max(0, steps.length - 1)));
  const activeStep = steps[clampedIndex];
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === steps.length - 1;

  useEffect(() => {
    if (previousStepRef.current !== clampedIndex) {
      previousStepRef.current = clampedIndex;
      headingRef.current?.focus();
    }
  }, [clampedIndex]);

  if (!activeStep) return null;

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      <nav aria-label={t('common.wizard.progress')} className="border-b border-border pb-3">
        <div className="mb-2 flex items-center justify-between text-xs text-fg-muted md:hidden">
          <span className="font-mono tabular-nums">
            {t('common.wizard.stepOf', { current: clampedIndex + 1, total: steps.length })}
          </span>
          <span className="truncate font-medium text-fg">{activeStep.title}</span>
        </div>
        <ol className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {steps.map((step, index) => {
            const done = index < clampedIndex;
            const current = index === clampedIndex;
            const clickable = allowStepJump && index < clampedIndex;

            return (
              <li
                key={step.id}
                aria-current={current ? 'step' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors',
                  current
                    ? 'border-border-strong bg-surface text-fg'
                    : done
                      ? 'border-border bg-surface text-fg'
                      : 'border-border/70 bg-subtle/50 text-fg-muted',
                )}
              >
                <span
                  className={cn(
                    'inline-flex size-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold tabular-nums',
                    current
                      ? 'bg-primary text-primary-fg'
                      : done
                        ? 'bg-success-soft text-success'
                        : 'bg-subtle text-fg-muted',
                  )}
                >
                  {done ? <Check className="size-3" aria-hidden="true" /> : index + 1}
                </span>
                {clickable ? (
                  <button
                    type="button"
                    onClick={() => onStepChange(index)}
                    className="min-w-0 flex-1 truncate text-left font-medium hover:underline"
                  >
                    {step.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate font-medium">{step.title}</span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="min-h-0">
        <AnimatePresence mode="wait" initial={false}>
          <m.div
            key={activeStep.id}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="flex flex-col gap-3"
          >
            <div>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="text-sm font-semibold text-fg outline-none"
              >
                {activeStep.title}
              </h2>
              {activeStep.summary ? (
                <p className="mt-0.5 text-xs text-fg-muted">{activeStep.summary}</p>
              ) : null}
            </div>
            <div>{activeStep.content}</div>
          </m.div>
        </AnimatePresence>
      </div>

      <StickyFormActions>
        {!isFirst ? (
          <Button
            variant="outline"
            disabled={completing}
            onClick={() => onStepChange(clampedIndex - 1)}
          >
            {t('common.action.previous')}
          </Button>
        ) : null}
        {isLast ? (
          <Button
            variant="primary"
            loading={completing}
            disabled={activeStep.canProceed === false}
            onClick={() => {
              void onComplete?.();
            }}
          >
            {completeLabel ?? t('common.action.finish')}
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={activeStep.canProceed === false}
            onClick={() => onStepChange(clampedIndex + 1)}
          >
            {t('common.action.next')}
          </Button>
        )}
      </StickyFormActions>
    </div>
  );
}
