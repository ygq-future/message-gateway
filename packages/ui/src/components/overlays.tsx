import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { AlertDialog as BaseAlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Drawer as BaseDrawer } from '@base-ui/react/drawer';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { AlertCircle, X } from 'lucide-react';
import { AnimatePresence, usePresence } from 'motion/react';
import { cn } from '../cn';
import { useI18n } from '../i18n';
import { Button } from './forms';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const DIALOG_SIZES = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
} as const;

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  className,
}: DialogProps) {
  const { t } = useI18n();

  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-[1px] transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <BaseDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <BaseDialog.Popup
            className={cn(
              'flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-lg border border-border bg-surface text-fg shadow-xl transition-[opacity,scale] duration-200 ease-[cubic-bezier(0.2,0,0,1)] outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0',
              DIALOG_SIZES[size],
              className,
            )}
          >
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
              <div className="min-w-0">
                <BaseDialog.Title className="text-sm font-semibold text-fg">
                  {title}
                </BaseDialog.Title>
                {description ? (
                  <BaseDialog.Description className="mt-0.5 text-xs text-fg-muted">
                    {description}
                  </BaseDialog.Description>
                ) : null}
              </div>
              <BaseDialog.Close
                aria-label={t('common.action.close')}
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
              >
                <X className="size-4" aria-hidden="true" />
              </BaseDialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
            {footer ? (
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-4 py-2.5">
                {footer}
              </div>
            ) : null}
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export type DrawerSide = 'responsive' | 'right' | 'left' | 'bottom';

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  side?: DrawerSide;
  children: ReactNode;
  footer?: ReactNode;
  /** Always-visible error banner pinned in the sticky footer area above action buttons. */
  footerError?: string | null;
  /** Blocks every close attempt while a save is in flight. */
  saving?: boolean;
  className?: string;
}

function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

/** Keep conditional drawer hosts mounted through Base UI's close transition. */
export function DrawerPresence({ children }: { children: ReactNode }) {
  return <AnimatePresence initial={false}>{children}</AnimatePresence>;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  side = 'responsive',
  children,
  footer,
  footerError,
  saving = false,
  className,
}: DrawerProps) {
  const { t } = useI18n();
  const isDesktop = useIsDesktopViewport();
  const [present, remove] = usePresence();
  const swipeDirection =
    side === 'left'
      ? 'left'
      : side === 'bottom'
        ? 'down'
        : side === 'right'
          ? 'right'
          : isDesktop
            ? 'right'
            : 'down';

  const viewportAlign =
    side === 'left'
      ? 'items-stretch justify-start'
      : side === 'bottom'
        ? 'items-end justify-center'
        : side === 'right'
          ? 'items-stretch justify-end'
          : 'items-end justify-center md:items-stretch md:justify-end';

  const popupLayout =
    side === 'left'
      ? 'h-dvh w-[min(280px,84vw)] border-r data-starting-style:-translate-x-full data-ending-style:-translate-x-full'
      : side === 'bottom'
        ? 'max-h-[88dvh] w-full rounded-t-xl border-t data-starting-style:translate-y-full data-ending-style:translate-y-full'
        : side === 'right'
          ? 'h-dvh w-[min(520px,92vw)] border-l data-starting-style:translate-x-full data-ending-style:translate-x-full'
          : 'max-h-[88dvh] w-full rounded-t-xl border-t data-starting-style:translate-y-full data-ending-style:translate-y-full md:h-dvh md:max-h-dvh md:w-[min(520px,92vw)] md:rounded-none md:border-t-0 md:border-l md:data-starting-style:translate-x-full md:data-starting-style:translate-y-0 md:data-ending-style:translate-x-full md:data-ending-style:translate-y-0';

  return (
    <BaseDrawer.Root
      open={open && present}
      onOpenChangeComplete={(next) => {
        if (!next) remove?.();
      }}
      onOpenChange={(next) => {
        if (!next && saving) return;
        onOpenChange(next);
      }}
      swipeDirection={swipeDirection}
    >
      <BaseDrawer.Portal>
        <BaseDrawer.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-[1px] transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0 starting:opacity-0" />
        <BaseDrawer.Viewport className={cn('fixed inset-0 z-50 flex', viewportAlign)}>
          <BaseDrawer.Popup
            className={cn(
              'flex flex-col border-border bg-surface text-fg shadow-xl transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] outline-none',
              popupLayout,
              swipeDirection === 'right'
                ? 'starting:translate-x-full'
                : swipeDirection === 'left'
                  ? 'starting:-translate-x-full'
                  : 'starting:translate-y-full',
              className,
            )}
          >
            {side === 'bottom' || side === 'responsive' ? (
              <div
                className={cn(
                  'flex shrink-0 justify-center pt-2 pb-1',
                  side === 'responsive' && 'md:hidden',
                )}
                aria-hidden="true"
              >
                <span className="h-1 w-9 rounded-full bg-border-strong" />
              </div>
            ) : null}
            <div className="sticky top-0 z-10 flex w-full shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2.5">
              <div className="min-w-0">
                <BaseDrawer.Title className="text-sm font-semibold text-fg">
                  {title}
                </BaseDrawer.Title>
                {description ? (
                  <BaseDrawer.Description className="mt-0.5 text-xs text-fg-muted">
                    {description}
                  </BaseDrawer.Description>
                ) : null}
              </div>
              <BaseDrawer.Close
                aria-label={t('common.action.close')}
                disabled={saving}
                className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
              >
                <X className="size-4" aria-hidden="true" />
              </BaseDrawer.Close>
            </div>
            <BaseDrawer.Content className="min-h-0 flex-1 scrollbar-gutter-stable overflow-y-auto overscroll-contain px-4 py-4">
              {children}
            </BaseDrawer.Content>
            {footer || footerError ? (
              <div className="mg-sticky-actions sticky bottom-0 z-10 flex w-full shrink-0 flex-col gap-2 border-t border-border bg-surface px-4 pt-3">
                {footerError ? (
                  <p
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-danger/35 bg-danger-soft/70 px-2.5 py-2 text-xs leading-snug text-danger"
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 wrap-break-word">{footerError}</span>
                  </p>
                ) : null}
                {footer ? (
                  <div className="flex w-full flex-wrap items-center justify-end gap-2 [&>button]:min-w-0 [&>button]:flex-1 sm:[&>button]:flex-none">
                    {footer}
                  </div>
                ) : null}
              </div>
            ) : null}
          </BaseDrawer.Popup>
        </BaseDrawer.Viewport>
      </BaseDrawer.Portal>
    </BaseDrawer.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'default' | 'danger';
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = 'default',
  loading = false,
  onConfirm,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const confirmInFlightRef = useRef(false);

  const handleConfirm = async () => {
    if (loading || confirmInFlightRef.current) return;
    confirmInFlightRef.current = true;
    try {
      await onConfirm();
    } finally {
      confirmInFlightRef.current = false;
    }
  };

  return (
    <BaseAlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && (loading || confirmInFlightRef.current)) return;
        onOpenChange(next);
      }}
    >
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-[1px] transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <BaseAlertDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <BaseAlertDialog.Popup className="w-full max-w-md rounded-lg border border-border bg-surface p-4 text-fg shadow-xl transition-[opacity,scale] duration-200 ease-[cubic-bezier(0.2,0,0,1)] outline-none data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <BaseAlertDialog.Title className="text-sm font-semibold text-fg">
              {title}
            </BaseAlertDialog.Title>
            <BaseAlertDialog.Description className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">
              {description}
            </BaseAlertDialog.Description>
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <BaseAlertDialog.Close
                render={
                  <Button size="sm" variant="outline" disabled={loading}>
                    {cancelLabel ?? t('common.action.cancel')}
                  </Button>
                }
              />
              <Button
                size="sm"
                variant={variant === 'danger' ? 'danger' : 'primary'}
                loading={loading}
                onClick={() => {
                  void handleConfirm();
                }}
              >
                {confirmLabel ?? t('common.action.confirm')}
              </Button>
            </div>
          </BaseAlertDialog.Popup>
        </BaseAlertDialog.Viewport>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
  );
}

export interface PopoverProps {
  trigger: ReactElement;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  width?: 'trigger' | 'content';
  className?: string;
}

export function Popover({
  trigger,
  children,
  open,
  onOpenChange,
  side = 'bottom',
  align = 'end',
  sideOffset = 6,
  width,
  className,
}: PopoverProps) {
  return (
    <BasePopover.Root open={open} onOpenChange={(next) => onOpenChange?.(next)}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50">
          <BasePopover.Popup
            className={cn(
              'max-h-(--available-height) max-w-(--available-width) origin-(--transform-origin) overflow-y-auto rounded-md border border-border bg-elevated p-2 text-fg shadow-lg duration-150 ease-out outline-none data-ending-style:animate-out data-ending-style:fade-out-0 data-ending-style:zoom-out-95 data-starting-style:animate-in data-starting-style:fade-in-0 data-starting-style:zoom-in-95',
              width === 'trigger'
                ? 'w-(--anchor-width)'
                : width === 'content'
                  ? 'w-max'
                  : 'min-w-44',
              className,
            )}
          >
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

export interface TooltipProviderProps {
  children: ReactNode;
  delay?: number;
}

export function TooltipProvider({ children, delay = 250 }: TooltipProviderProps) {
  return <BaseTooltip.Provider delay={delay}>{children}</BaseTooltip.Provider>;
}

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  sideOffset?: number;
}

export function Tooltip({ content, children, side = 'top', sideOffset = 6 }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={sideOffset} className="z-50">
          <BaseTooltip.Popup className="max-w-[min(20rem,var(--available-width))] origin-(--transform-origin) rounded-md border border-border bg-elevated px-2.5 py-1.5 text-xs font-medium text-fg shadow-md duration-150 ease-out data-ending-style:animate-out data-ending-style:fade-out-0 data-starting-style:animate-in data-starting-style:fade-in-0">
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
