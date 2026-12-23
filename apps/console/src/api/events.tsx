import { SERVER_EVENTS_PATH, type ServerEvent, type ServerEventType } from '@mg/shared/contracts';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { withConsoleBasePath } from '../shared/base-path';
import {
  ServerEventsContext,
  type AnyServerEventHandler,
  type ServerEventsRegistry,
} from './events-context';

const SERVER_EVENT_TYPES: readonly ServerEventType[] = [
  'mail.monitoring',
  'mail.logs',
  'delivery.changed',
  'outbox.changed',
  'guard.status',
  'binding.session',
  'proxy.status',
];

/**
 * Maintains one authenticated `EventSource` connection per console tab and fans out server events
 * to mounted pages/drawers. Fires reconnect handlers after any transient disconnect so views
 * catch up on missed transitions.
 */
export function ServerEventsProvider({
  authenticated,
  children,
}: {
  authenticated: boolean;
  children: ReactNode;
}) {
  const listenersRef = useRef(new Map<ServerEventType, Set<AnyServerEventHandler>>());
  const reconnectListenersRef = useRef(new Set<() => void>());

  const registry = useMemo<ServerEventsRegistry>(
    () => ({
      subscribe(type, handler) {
        let bucket = listenersRef.current.get(type);
        if (!bucket) {
          bucket = new Set();
          listenersRef.current.set(type, bucket);
        }
        const wrapped: AnyServerEventHandler = (event) => {
          handler(event as Extract<ServerEvent, { type: typeof type }>);
        };
        bucket.add(wrapped);
        return () => {
          bucket.delete(wrapped);
        };
      },
      subscribeReconnect(handler) {
        reconnectListenersRef.current.add(handler);
        return () => {
          reconnectListenersRef.current.delete(handler);
        };
      },
    }),
    [],
  );

  useEffect(() => {
    if (!authenticated || typeof EventSource === 'undefined') return;

    const source = new EventSource(withConsoleBasePath(SERVER_EVENTS_PATH), {
      withCredentials: true,
    });
    let openedOnce = false;

    const handleOpen = () => {
      if (openedOnce) {
        for (const handler of reconnectListenersRef.current) handler();
        return;
      }
      openedOnce = true;
    };

    const typeListeners = SERVER_EVENT_TYPES.map((type) => {
      const listener = (message: MessageEvent<string>) => {
        const bucket = listenersRef.current.get(type);
        if (!bucket || bucket.size === 0) return;
        let parsed: ServerEvent;
        try {
          parsed = JSON.parse(message.data) as ServerEvent;
        } catch {
          return;
        }
        if (parsed.type !== type) return;
        for (const handler of bucket) handler(parsed);
      };
      source.addEventListener(type, listener);
      return { type, listener };
    });

    source.addEventListener('open', handleOpen);

    return () => {
      source.removeEventListener('open', handleOpen);
      for (const { type, listener } of typeListeners) {
        source.removeEventListener(type, listener);
      }
      source.close();
    };
  }, [authenticated]);

  return <ServerEventsContext.Provider value={registry}>{children}</ServerEventsContext.Provider>;
}
