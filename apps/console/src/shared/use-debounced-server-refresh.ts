import type { ServerEvent, ServerEventType } from '@mg/shared/contracts';
import { useCallback, useContext, useEffect, useRef } from 'react';
import { ServerEventsContext } from '../api/events-context';

export interface UseDebouncedServerRefreshOptions {
  /** Server event types that trigger a debounced refresh. */
  events: readonly ServerEventType[];
  /** Whether to also trigger a refresh after SSE reconnects. Defaults to true. */
  onReconnect?: boolean;
  /** Whether subscriptions and scheduled timers are active. Defaults to true. */
  enabled?: boolean;
  /** Debounce delay in milliseconds. Defaults to 150. */
  delayMs?: number;
  /** Optional predicate to ignore unrelated events before scheduling a refresh. */
  filter?: (event: ServerEvent) => boolean;
}

export interface DebouncedServerRefreshController {
  /** Schedules (or resets) the debounced refresh timer. */
  schedule: () => void;
  /** Cancels any pending refresh timer without invoking the callback. */
  cancel: () => void;
}

/**
 * Coalesces bursts of SSE events (and optional stream reconnects) into a single debounced
 * silent refresh callback, automatically cancelling pending timers on disable or unmount.
 */
export function useDebouncedServerRefresh(
  onRefresh: () => void | Promise<unknown>,
  {
    events,
    onReconnect = true,
    enabled = true,
    delayMs = 150,
    filter,
  }: UseDebouncedServerRefreshOptions,
): DebouncedServerRefreshController {
  const registry = useContext(ServerEventsContext);
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const refs = useRef({ onRefresh, filter, enabled, delayMs });

  useEffect(() => {
    refs.current = { onRefresh, filter, enabled, delayMs };
  });

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const schedule = useCallback(() => {
    if (!refs.current.enabled) return;
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current);
    }
    timerRef.current = globalThis.setTimeout(() => {
      timerRef.current = null;
      if (refs.current.enabled) {
        void Promise.resolve(refs.current.onRefresh()).catch(() => undefined);
      }
    }, refs.current.delayMs);
  }, []);

  const eventsKey = events.join(',');

  useEffect(() => {
    if (!enabled) {
      cancel();
      return;
    }
    if (!registry) return cancel;

    const eventList = (eventsKey ? eventsKey.split(',') : []) as ServerEventType[];
    const unsubs = eventList.map((type) =>
      registry.subscribe(type, (event) => {
        if (!refs.current.filter || refs.current.filter(event)) {
          schedule();
        }
      }),
    );
    if (onReconnect) {
      unsubs.push(registry.subscribeReconnect(schedule));
    }
    return () => {
      for (const unsub of unsubs) unsub();
      cancel();
    };
  }, [registry, eventsKey, onReconnect, enabled, schedule, cancel]);

  return { schedule, cancel };
}
