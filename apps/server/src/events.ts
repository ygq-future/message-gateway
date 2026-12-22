import {
  SERVER_EVENT_HEARTBEAT_MS,
  SERVER_EVENTS_PATH,
  type ServerEvent,
} from '@mg/shared/contracts';
import type { Hono } from 'hono';

export type ServerEventListener = (event: ServerEvent) => void;

/**
 * In-process broadcast bus for real-time console updates.
 * Single-process `apps/server` emits domain transitions here; `GET /api/events` fans them out over
 * one SSE connection per browser tab.
 */
export class ServerEventBus {
  private readonly listeners = new Set<ServerEventListener>();
  private readonly closeListeners = new Set<() => void>();

  get subscriberCount(): number {
    return this.listeners.size;
  }

  emit(event: ServerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  subscribe(listener: ServerEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  close(): void {
    for (const listener of this.closeListeners) {
      listener();
    }
    this.closeListeners.clear();
    this.listeners.clear();
  }
}

export function formatSseEvent(event: ServerEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function registerAdminEventsRoute(
  app: Hono,
  events: ServerEventBus,
  options?: { heartbeatMs?: number },
): void {
  const heartbeatMs = options?.heartbeatMs ?? SERVER_EVENT_HEARTBEAT_MS;
  const encoder = new TextEncoder();

  app.get(SERVER_EVENTS_PATH, (c) => {
    const signal = c.req.raw.signal;
    let cleanup = () => {};

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };

        const unsubscribe = events.subscribe((event) => {
          send(formatSseEvent(event));
        });
        const unsubscribeClose = events.onClose(() => {
          cleanup();
        });
        const heartbeat = setInterval(() => {
          send(': keepalive\n\n');
        }, heartbeatMs);
        heartbeat.unref?.();

        const onAbort = () => cleanup();
        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          unsubscribeClose();
          signal.removeEventListener('abort', onAbort);
          try {
            controller.close();
          } catch {
            // Stream may already be closed by the client.
          }
        };

        if (signal.aborted) {
          cleanup();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        send(': connected\n\n');
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  });
}
