import { useCallback, useEffect, useRef, useState } from 'react';

export interface KeyedActionController<K extends string | number = string> {
  /** Reactive snapshot of keys currently in flight. */
  readonly pending: ReadonlySet<K>;
  /** True when at least one keyed action is currently running. */
  readonly anyPending: boolean;
  /** Returns true when `key` is currently running (reactive for render). */
  isPending: (key: K | null | undefined) => boolean;
  /** Synchronous lock check safe inside event handlers before React commits state. */
  isInFlight: (key: K) => boolean;
  /**
   * Executes `action` behind a synchronous per-key lock.
   * Returns `undefined` without calling `action` if `key` is already running.
   */
  run: <TResult>(key: K, action: () => Promise<TResult>) => Promise<TResult | undefined>;
}

/**
 * Row-level concurrent action lock combining a synchronous `Set<K>` ref guard with reactive
 * pending state so simultaneous operations on different rows never clobber each other.
 */
export function useKeyedAction<K extends string | number = string>(): KeyedActionController<K> {
  const [pending, setPending] = useState<ReadonlySet<K>>(() => new Set());
  const inFlightRef = useRef<Set<K>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isPending = useCallback(
    (key: K | null | undefined) => (key !== null && key !== undefined ? pending.has(key) : false),
    [pending],
  );

  const isInFlight = useCallback((key: K) => inFlightRef.current.has(key), []);

  const run = useCallback(
    async <TResult>(key: K, action: () => Promise<TResult>): Promise<TResult | undefined> => {
      if (inFlightRef.current.has(key)) return undefined;
      inFlightRef.current.add(key);
      if (mountedRef.current) {
        setPending(new Set(inFlightRef.current));
      }
      try {
        return await action();
      } finally {
        inFlightRef.current.delete(key);
        if (mountedRef.current) {
          setPending(new Set(inFlightRef.current));
        }
      }
    },
    [],
  );

  return {
    pending,
    anyPending: pending.size > 0,
    isPending,
    isInFlight,
    run,
  };
}
