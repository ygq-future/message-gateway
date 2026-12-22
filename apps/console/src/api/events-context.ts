import type { ServerEvent, ServerEventType } from '@mg/shared/contracts';
import { createContext, useContext, useEffect, useRef } from 'react';

export type ServerEventHandler<T extends ServerEventType> = (
  event: Extract<ServerEvent, { type: T }>,
) => void;

export type AnyServerEventHandler = (event: ServerEvent) => void;

export interface ServerEventsRegistry {
  subscribe<T extends ServerEventType>(type: T, handler: ServerEventHandler<T>): () => void;
  subscribeReconnect(handler: () => void): () => void;
}

export const ServerEventsContext = createContext<ServerEventsRegistry | null>(null);

/** Subscribes to one typed SSE event stream. No-ops safely when rendered without a provider. */
export function useServerEvent<T extends ServerEventType>(
  type: T,
  handler: ServerEventHandler<T>,
  enabled = true,
): void {
  const registry = useContext(ServerEventsContext);
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(() => {
    if (!registry || !enabled) return;
    return registry.subscribe(type, (event) => {
      handlerRef.current(event);
    });
  }, [registry, type, enabled]);
}

/** Runs after the shared SSE stream reconnects following a disconnect or server restart. */
export function useServerReconnect(handler: () => void, enabled = true): void {
  const registry = useContext(ServerEventsContext);
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(() => {
    if (!registry || !enabled) return;
    return registry.subscribeReconnect(() => {
      handlerRef.current();
    });
  }, [registry, enabled]);
}
