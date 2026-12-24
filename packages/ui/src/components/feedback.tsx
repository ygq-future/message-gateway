import { useMemo, type ReactNode } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Toast as BaseToast } from '@base-ui/react/toast';
import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { LazyMotion, MotionConfig, domMax } from 'motion/react';
import { cn } from '../cn';
import { useI18n } from '../i18n';

export interface UiMotionProviderProps {
  children: ReactNode;
}

export function UiMotionProvider({ children }: UiMotionProviderProps) {
  // domMax is required for shared layout / layoutId animations used in motion, shell, forms, and data-display.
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
                'flex gap-2.5 rounded-lg border bg-elevated px-3 py-2 text-fg shadow-lg transition-[transform,opacity] duration-180 ease-[cubic-bezier(0.2,0,0,1)] data-ending-style:translate-y-2 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0',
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
        if (typeof document === 'undefined') return '';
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
  /** Optional trailing controls aligned on the same baseline as the tab bar. */
  actions?: ReactNode;
  /** Fill the parent flex column's remaining height so active tab panels can scroll internally. */
  fill?: boolean;
  className?: string;
}

export function Tabs({
  items,
  value,
  defaultValue,
  onValueChange,
  actions,
  fill = false,
  className,
}: TabsProps) {
  const fallback = defaultValue ?? items[0]?.value ?? '';
  const panels = items.map((item) => (
    <BaseTabs.Panel
      key={item.value}
      value={item.value}
      className={cn(
        'mg-fade outline-none',
        fill && 'flex min-h-0 flex-1 flex-col [[hidden]]:hidden',
      )}
    >
      {item.content}
    </BaseTabs.Panel>
  ));

  const tabList = (
    <BaseTabs.List className="relative flex min-w-0 flex-1 scrollbar-none items-center gap-1 overflow-x-auto overflow-y-hidden pb-px [&::-webkit-scrollbar]:hidden">
      {items.map((item) => (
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
        </BaseTabs.Tab>
      ))}
      <BaseTabs.Indicator className="pointer-events-none absolute bottom-0 left-0 h-0.5 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-fg transition-[transform,width] duration-200 ease-[cubic-bezier(0.2,0,0,1)]" />
    </BaseTabs.List>
  );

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
      <div className="flex max-w-full shrink-0 items-center justify-between gap-3 border-b border-border">
        {tabList}
        {actions ? (
          <div className="flex shrink-0 items-center gap-1.5 pb-1.5">{actions}</div>
        ) : null}
      </div>

      {panels}
    </BaseTabs.Root>
  );
}
