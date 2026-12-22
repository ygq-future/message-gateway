import { describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { SERVER_EVENTS_PATH, type ServerEvent } from '@mg/shared/contracts';
import { ServerEventBus, registerAdminEventsRoute } from '../src/events';

async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  const { value, done } = await reader.read();
  if (done || !value) return '';
  return new TextDecoder().decode(value);
}

describe('ServerEventBus & SSE route', () => {
  it('streams formatted SSE events, sends keepalives, and unsubscribes on abort', async () => {
    const events = new ServerEventBus();
    const app = new Hono();
    registerAdminEventsRoute(app, events, { heartbeatMs: 25 });

    const controller = new AbortController();
    const response = await app.request(SERVER_EVENTS_PATH, { signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toContain('no-cache');
    expect(events.subscriberCount).toBe(1);

    const reader = response.body?.getReader();
    if (!reader) throw new Error('Expected SSE response stream');

    const hello = await readChunk(reader);
    expect(hello).toContain(': connected');

    const payload: ServerEvent = { type: 'delivery.changed', ids: ['job-1', 'job-2'] };
    events.emit(payload);
    const message = await readChunk(reader);
    expect(message).toBe(`event: delivery.changed\ndata: ${JSON.stringify(payload)}\n\n`);

    const keepalive = await readChunk(reader);
    expect(keepalive).toContain(': keepalive');

    controller.abort();
    expect(events.subscriberCount).toBe(0);
    const closed = await reader.read();
    expect(closed.done).toBe(true);
  });

  it('closes active SSE streams when the event bus shuts down', async () => {
    const events = new ServerEventBus();
    const app = new Hono();
    registerAdminEventsRoute(app, events, { heartbeatMs: 60_000 });

    const response = await app.request(SERVER_EVENTS_PATH);
    expect(events.subscriberCount).toBe(1);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Expected SSE response stream');
    await readChunk(reader);

    events.close();
    expect(events.subscriberCount).toBe(0);
    const tail = await reader.read();
    expect(tail.done).toBe(true);
  });

  it('does not subscribe when the request signal is already aborted', async () => {
    const events = new ServerEventBus();
    const app = new Hono();
    registerAdminEventsRoute(app, events);

    const controller = new AbortController();
    controller.abort();
    await app.request(SERVER_EVENTS_PATH, { signal: controller.signal });
    expect(events.subscriberCount).toBe(0);
  });
});
