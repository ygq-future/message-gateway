import { describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  BodyTooLargeError,
  parseJsonBody,
  parseQuery,
  readBodyWithLimit,
  readResponseBodyWithLimit,
} from './http';

describe('http body limit readers', () => {
  it('reads request and response bodies within maxBytes', async () => {
    const req = new Request('http://local/test', {
      method: 'POST',
      body: 'hello world',
    });
    const res = new Response('response ok');

    expect((await readBodyWithLimit(req, 32)).toString('utf8')).toBe('hello world');
    expect((await readResponseBodyWithLimit(res, 32)).toString('utf8')).toBe('response ok');
  });

  it('rejects bodies exceeding Content-Length or streamed maxBytes', async () => {
    const headerOverflow = new Request('http://local/test', {
      method: 'POST',
      headers: { 'content-length': '100' },
      body: 'tiny',
    });
    let headerErr: unknown;
    try {
      await readBodyWithLimit(headerOverflow, 10);
    } catch (err) {
      headerErr = err;
    }
    expect(headerErr).toBeInstanceOf(BodyTooLargeError);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.enqueue(new Uint8Array(6));
        controller.close();
      },
    });
    const streamRes = new Response(stream);
    let streamErr: unknown;
    try {
      await readResponseBodyWithLimit(streamRes, 10);
    } catch (err) {
      streamErr = err;
    }
    expect(streamErr).toBeInstanceOf(BodyTooLargeError);
  });
});

describe('parseJsonBody & parseQuery', () => {
  const payloadSchema = z.object({
    name: z.string().min(1).optional(),
    count: z.coerce.number().int().min(1).optional(),
  });

  const app = new Hono();
  app.post('/strict', async (c) => {
    const parsed = await parseJsonBody(c, payloadSchema, 'Invalid strict payload', {
      code: 'invalid_request',
    });
    if (!parsed.ok) return parsed.response;
    return c.json({ ok: true, data: parsed.data });
  });
  app.post('/optional', async (c) => {
    const parsed = await parseJsonBody(c, payloadSchema, 'Invalid optional payload', {
      allowEmpty: true,
    });
    if (!parsed.ok) return parsed.response;
    return c.json({ ok: true, data: parsed.data });
  });
  app.get('/query', (c) => {
    const parsed = parseQuery(c, payloadSchema, 'Invalid query');
    if (!parsed.ok) return parsed.response;
    return c.json({ ok: true, data: parsed.data });
  });

  it('rejects malformed JSON and preserves optional error code', async () => {
    const res = await app.request('/strict', {
      method: 'POST',
      body: '{not-json',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      code: 'invalid_request',
      error: 'Invalid JSON request body',
    });
  });

  it('returns formatted Zod issues on invalid JSON fields', async () => {
    const res = await app.request('/strict', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ count: 0 }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      ok: boolean;
      code: string;
      error: string;
      issues: Array<{ path: string; message: string }>;
    };
    expect(body.ok).toBe(false);
    expect(body.code).toBe('invalid_request');
    expect(body.error).toBe('Invalid strict payload');
    expect(body.issues[0]?.path).toBe('count');
  });

  it('treats empty body as {} when allowEmpty is enabled, but rejects invalid JSON', async () => {
    const emptyRes = await app.request('/optional', {
      method: 'POST',
      body: '   ',
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ ok: true, data: {} });

    const badRes = await app.request('/optional', {
      method: 'POST',
      body: '{bad',
    });
    expect(badRes.status).toBe(400);
    expect(await badRes.json()).toEqual({ ok: false, error: 'Invalid JSON request body' });
  });

  it('validates query parameters and returns formatted issues on failure', async () => {
    const okRes = await app.request('/query?name=alpha&count=3');
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true, data: { name: 'alpha', count: 3 } });

    const badRes = await app.request('/query?count=-1');
    expect(badRes.status).toBe(400);
    const body = (await badRes.json()) as {
      ok: boolean;
      error: string;
      issues: Array<{ path: string }>;
    };
    expect(body.ok).toBe(false);
    expect(body.error).toBe('Invalid query');
    expect(body.issues[0]?.path).toBe('count');
  });
});
