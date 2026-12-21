import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { cn } from '../cn';

const TOOLTIP_POPUP_CLASS =
  'max-w-[min(20rem,var(--available-width))] origin-(--transform-origin) rounded-md border border-border bg-elevated px-2.5 py-1.5 text-xs font-medium text-fg shadow-md duration-150 ease-out data-ending-style:animate-out data-ending-style:fade-out-0 data-starting-style:animate-in data-starting-style:fade-in-0';

/** Shows a tooltip only when the measured element overflows its box. */
export function OverflowTooltip({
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

/** Single-line truncated label with an automatic overflow tooltip. */
export function OverflowText({
  text,
  className,
  id,
}: {
  text: string;
  className?: string;
  id?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  return (
    <OverflowTooltip content={text} measureRef={ref} disabled={!text}>
      <span ref={ref} id={id} className={cn('block min-w-0 truncate', className)}>
        {text}
      </span>
    </OverflowTooltip>
  );
}
