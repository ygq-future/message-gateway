import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AnimatePresence, m, useIsPresent } from 'motion/react';

const preference =
  typeof window === 'undefined' ? undefined : window.matchMedia('(prefers-reduced-motion: reduce)');
const ReducedMotion = createContext(false);

function subscribe(update: () => void) {
  preference?.addEventListener('change', update);
  return () => preference?.removeEventListener('change', update);
}

function useReducedMotion() {
  return useSyncExternalStore(
    subscribe,
    () => preference?.matches ?? false,
    () => false,
  );
}

/** Keep the previous notice visible until both its text and spacing have collapsed. */
export function AnimatedNotice({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const notice = useRef<HTMLDivElement>(null);
  return (
    <AnimatePresence initial={false}>
      {children && (
        <m.div
          key="notice"
          className="overflow-clip"
          ref={notice}
          onAnimationStart={() => notice.current?.setAttribute('data-resizing', '')}
          onAnimationComplete={() => notice.current?.removeAttribute('data-resizing')}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.19, ease: 'easeOut' }}
        >
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}

export function SlidingHighlight({ id }: { id: string }) {
  const reduced = useReducedMotion();
  return (
    <m.span
      aria-hidden="true"
      layoutId={reduced ? undefined : id}
      className="pointer-events-none absolute inset-0 -z-10 rounded-md bg-surface shadow-sm"
      transition={{ duration: 0.19, ease: 'easeOut' }}
    />
  );
}

function SwapPanel({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return (
    <m.div
      inert={!present}
      className={present ? undefined : 'absolute inset-x-0 top-0'}
      initial={enter}
      animate={visible}
      exit={exit}
      transition={transition}
    >
      {children}
    </m.div>
  );
}

/** Only the incoming panel contributes to the measured height during a crossfade. */
export function AnimatedSwap({ view, children }: { view: string; children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <AutoHeight className="relative flow-root">
      {reduced ? (
        children
      ) : (
        <AnimatePresence initial={false}>
          <SwapPanel key={view}>{children}</SwapPanel>
        </AnimatePresence>
      )}
    </AutoHeight>
  );
}

export function ListPresence({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <ReducedMotion.Provider value={reduced}>
      <AnimatePresence initial={false}>{children}</AnimatePresence>
    </ReducedMotion.Provider>
  );
}

interface ListItemProps {
  as?: 'li' | 'tr' | 'article' | 'div';
  children: ReactNode;
  role?: 'listitem';
  className?: string;
  onClick?: (() => void) | undefined;
}

const enter = { opacity: 0, y: 4 };
const visible = { opacity: 1, y: 0 };
const exit = { opacity: 0 };
const transition = { duration: 0.16, ease: 'easeOut' } as const;

export function ListItem({ as = 'li', ...props }: ListItemProps) {
  const reduced = useContext(ReducedMotion);
  const present = useIsPresent();
  const Item = m[as];
  return (
    <Item
      {...props}
      inert={!present}
      layout={reduced ? false : 'position'}
      initial={reduced ? false : enter}
      animate={visible}
      exit={reduced ? visible : exit}
      transition={reduced ? { duration: 0 } : transition}
    />
  );
}

/** Keep the content at its natural size while its parent follows changes in block size. */
export function AutoHeight({ children, className }: { children: ReactNode; className?: string }) {
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const inner = content.current;
    const frame = inner?.parentElement;
    if (!inner || !frame || typeof ResizeObserver === 'undefined') return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let disclosureUntil = 0;
    const followDisclosure = (event: Event) => {
      if (
        event.target instanceof HTMLDetailsElement &&
        CSS.supports('interpolate-size: allow-keywords')
      ) {
        disclosureUntil = performance.now() + 190;
        cancel();
      }
    };
    let previous: ResizeObserverSize | undefined;
    let animation: Animation | undefined;
    const cancel = () => {
      animation?.cancel();
      animation = undefined;
      delete frame.dataset.resizing;
    };

    const observer = new ResizeObserver(([entry]) => {
      const size = entry?.borderBoxSize[0];
      if (!size) return;
      const last = previous;
      previous = size;
      if (!last || reduced.matches || size.inlineSize !== last.inlineSize || !size.inlineSize) {
        cancel();
        return;
      }
      if (size.blockSize === last.blockSize) return;

      // A disclosure or nested panel already interpolates its own layout each frame.
      if (
        performance.now() < disclosureUntil ||
        inner.querySelector('[data-resizing]') ||
        inner
          .getAnimations({ subtree: true })
          .some(
            (animation) =>
              animation instanceof CSSTransition &&
              animation.transitionProperty === 'grid-template-rows',
          )
      ) {
        cancel();
        return;
      }
      const from =
        animation?.playState === 'running' ? frame.getBoundingClientRect().height : last.blockSize;
      cancel();
      frame.dataset.resizing = '';
      animation = frame.animate(
        [
          { height: `${from}px`, overflow: 'clip' },
          { height: `${size.blockSize}px`, overflow: 'clip' },
        ],
        { duration: 190, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      );
      animation.onfinish = () => {
        delete frame.dataset.resizing;
        animation = undefined;
      };
    });
    observer.observe(inner, { box: 'border-box' });
    reduced.addEventListener('change', cancel);
    inner.addEventListener('toggle', followDisclosure, true);
    return () => {
      observer.disconnect();
      reduced.removeEventListener('change', cancel);
      inner.removeEventListener('toggle', followDisclosure, true);
      cancel();
    };
  }, []);

  return (
    <div className="min-w-0">
      <div ref={content} className={className ?? 'flow-root'}>
        {children}
      </div>
    </div>
  );
}
