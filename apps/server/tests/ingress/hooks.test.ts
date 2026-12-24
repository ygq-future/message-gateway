import { describe, expect, it } from 'bun:test';
import { attachRequestRemoteIp, computeInboundHmac, type CanonicalEvent } from '@mg/shared';
import type { Hono } from 'hono';
import { FixedWindowRateLimiter } from '../../src/ingress/rate-limiter';
import { createTestPublicApp, createTestRuntime, seedSource } from '../testing';
import {
  buildSourcePayload,
  createSourceDraft,
  shoutrrrUrl,
} from '../../../console/src/features/source/model';

const NOW_MS = 1_700_000_000_000;

function jsonHook(app: Hono, path: string, payload: unknown, headers?: Record<string, string>) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
}

const genericJsonAdapter = { type: 'generic_json' as const, mapping: { contentPath: 'text' } };

describe('public webhook pipeline', () => {
  it('accepts a Shoutrrr JSON notification with the generated Bearer header', async () => {
    const events: CanonicalEvent[] = [];
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      onEvent: (event) => {
        events.push(event);
      },
    });
    try {
      const secret = 'beszel+test/'.repeat(3);
      const source = seedSource(
        runtime,
        buildSourcePayload(
          {
            ...createSourceDraft(),
            key: 'beszel',
            name: 'Beszel',
            adapterType: 'shoutrrr',
            secret,
          },
          {},
        ),
      );
      const url = new URL(shoutrrrUrl(`https://notify.example/hooks/${source.key}`, secret));
      expect(url.protocol).toBe('generic:');
      expect(url.searchParams.get('template')).toBe('json');
      expect(url.searchParams.has('disabletls')).toBe(false);
      const authorization = url.searchParams.get('@Authorization') ?? '';
      const app = createTestPublicApp(runtime);
      const payload = { title: 'CPU alert', message: 'NAS above 90%' };
      expect(
        (await jsonHook(app, url.pathname, payload, { authorization: 'Bearer wrong' })).status,
      ).toBe(401);
      expect((await jsonHook(app, url.pathname, payload, { authorization })).status).toBe(202);
      expect(events).toMatchObject([
        { sourceKey: 'beszel', title: 'CPU alert', content: 'NAS above 90%' },
      ]);
    } finally {
      runtime.close();
    }
  });

  it('reply mode returns the configured challenge payload without invoking the pipeline', async () => {
    let sinkCalls = 0;
    const runtime = createTestRuntime({ now: () => NOW_MS, onEvent: () => void (sinkCalls += 1) });
    try {
      seedSource(runtime, {
        key: 'challenge',
        name: 'Challenge source',
        auth: { type: 'none' },
        trustedInternal: true,
        mode: 'reply',
        reply: {
          status: 202,
          headers: { 'x-challenge': 'accepted' },
          body: { challenge: 'verify-me' },
          bodyType: 'json',
        },
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const res = await jsonHook(app, '/hooks/challenge', { text: 'ignored' });

      expect(res.status).toBe(202);
      expect(res.headers.get('x-challenge')).toBe('accepted');
      expect(await res.json()).toEqual({ challenge: 'verify-me' });
      expect(sinkCalls).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('normalizes a signed android SMS payload into CanonicalEvent v1 end-to-end', async () => {
    let captured: CanonicalEvent | undefined;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      onEvent: (event) => {
        captured = event;
      },
    });
    try {
      const secret = 'android-hmac-secret';
      seedSource(runtime, {
        key: 'android-sms',
        name: 'Android SMS',
        sourceType: 'sms',
        auth: { type: 'hmac', algorithm: 'sha256', encoding: 'hex', payloadMode: 'raw-body' },
        authSecret: secret,
        adapter: { type: 'android_income_sms_gateway_webhook' },
      });

      const app = createTestPublicApp(runtime);
      const body = JSON.stringify({
        from: '+8613800000000',
        text: 'Your code is 654321',
        sentStamp: NOW_MS / 1000,
        receivedStamp: NOW_MS / 1000,
        sim: 'SIM-1',
      });
      const signature = computeInboundHmac({
        secret,
        algorithm: 'sha256',
        encoding: 'hex',
        payloadMode: 'raw-body',
        rawBody: body,
      });

      const res = await app.request('/hooks/android-sms', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
        },
        body,
      });

      expect(res.status).toBe(202);
      expect(captured).toBeDefined();
      expect(captured?.sourceType).toBe('sms');
      expect(captured?.sourceKey).toBe('android-sms');
      expect(captured?.sender.address).toBe('+8613800000000');
      expect(captured?.content).toBe('Your code is 654321');
      expect(captured?.occurredAt).toBe(new Date(NOW_MS).toISOString());
      expect(captured?.metadata.sim).toBe('SIM-1');
    } finally {
      runtime.close();
    }
  });

  it('returns 429 once the per-source fixed window is exceeded', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSource(runtime, {
        key: 'limited',
        name: 'Limited source',
        auth: { type: 'none' },
        trustedInternal: true,
        mode: 'reply',
        rateLimit: { limit: 2, windowSeconds: 60 },
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const reqFrom = (peerIp: string, xff?: string) => {
        const req = new Request('http://localhost/hooks/limited', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(xff ? { 'x-forwarded-for': xff } : {}),
          },
          body: JSON.stringify({ text: 'msg' }),
        });
        attachRequestRemoteIp(req, peerIp);
        return app.request(req);
      };

      expect((await reqFrom('198.51.100.1')).status).toBe(200);
      expect((await reqFrom('198.51.100.1')).status).toBe(200);
      const third = await reqFrom('198.51.100.1');
      expect(third.status).toBe(429);
      expect(third.headers.get('retry-after')).toBeTruthy();

      // Untrusted peer cannot bypass per-IP rate limiting by spoofing x-forwarded-for.
      expect((await reqFrom('198.51.100.1', '203.0.113.99')).status).toBe(429);

      // A different direct socket peer IP gets its own bucket.
      expect((await reqFrom('198.51.100.2')).status).toBe(200);
    } finally {
      runtime.close();
    }
  });

  it('rejects oversized webhook payloads with 413 before authentication', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS, webhookMaxBodyBytes: 64 });
    try {
      seedSource(runtime, {
        key: 'capped',
        name: 'Capped source',
        auth: { type: 'bearer' },
        authSecret: 'secret-token',
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const oversized = await jsonHook(app, '/hooks/capped', { text: 'x'.repeat(200) });
      expect(oversized.status).toBe(413);
    } finally {
      runtime.close();
    }
  });

  it('bounds FixedWindowRateLimiter memory under key floods', () => {
    const limiter = new FixedWindowRateLimiter(3);
    expect(limiter.check('a', 10, 60, NOW_MS).allowed).toBe(true);
    expect(limiter.check('b', 10, 60, NOW_MS).allowed).toBe(true);
    expect(limiter.check('c', 10, 60, NOW_MS).allowed).toBe(true);
    expect(limiter.check('d', 10, 60, NOW_MS).allowed).toBe(true);
    // Oldest key 'a' was evicted when capacity filled; reinserting starts fresh.
    expect(limiter.check('a', 1, 60, NOW_MS).allowed).toBe(true);
    expect(limiter.check('a', 1, 60, NOW_MS).allowed).toBe(false);
  });

  it('defaults HMAC sources to raw-body without requiring x-timestamp', async () => {
    let sinkCalls = 0;
    const runtime = createTestRuntime({
      now: () => NOW_MS,
      onEvent: () => void (sinkCalls += 1),
    });
    try {
      const secret = 'hmac-raw-secret';
      seedSource(runtime, {
        key: 'hmac-raw',
        name: 'HMAC raw source',
        dedupWindowSeconds: 0,
        auth: {
          type: 'hmac',
          algorithm: 'sha256',
          encoding: 'hex',
          signatureHeader: 'x-hub-signature-256',
          signaturePrefix: 'sha256=',
        },
        authSecret: secret,
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const body = JSON.stringify({ text: 'signed raw payload' });
      const signature = computeInboundHmac({
        secret,
        algorithm: 'sha256',
        encoding: 'hex',
        signaturePrefix: 'sha256=',
        payloadMode: 'raw-body',
        rawBody: body,
      });

      const first = await app.request('/hooks/hmac-raw', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body,
      });
      expect(first.status).toBe(202);

      // Without timestamp anti-replay and with dedup disabled, identical deliveries stay allowed.
      const second = await app.request('/hooks/hmac-raw', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body,
      });
      expect(second.status).toBe(202);
      expect(sinkCalls).toBe(2);

      const tampered = await app.request('/hooks/hmac-raw', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body: JSON.stringify({ text: 'tampered' }),
      });
      expect(tampered.status).toBe(401);
    } finally {
      runtime.close();
    }
  });

  it('enforces optional timestamp anti-replay on raw-body HMAC when requireTimestamp is enabled', async () => {
    let nowMs = NOW_MS;
    const runtime = createTestRuntime({ now: () => nowMs });
    try {
      const secret = 'hmac-opt-ts-secret';
      seedSource(runtime, {
        key: 'hmac-opt-ts',
        name: 'HMAC optional timestamp',
        auth: {
          type: 'hmac',
          algorithm: 'sha256',
          encoding: 'hex',
          payloadMode: 'raw-body',
          requireTimestamp: true,
          timestampHeader: 'x-timestamp',
          timestampToleranceSeconds: 60,
        },
        authSecret: secret,
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const body = JSON.stringify({ text: 'timestamped raw body' });
      const signature = computeInboundHmac({
        secret,
        algorithm: 'sha256',
        encoding: 'hex',
        payloadMode: 'raw-body',
        rawBody: body,
      });

      const missingTs = await app.request('/hooks/hmac-opt-ts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signature': signature },
        body,
      });
      expect(missingTs.status).toBe(401);

      const valid = await app.request('/hooks/hmac-opt-ts', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
          'x-timestamp': String(nowMs),
        },
        body,
      });
      expect(valid.status).toBe(202);

      nowMs = NOW_MS + 61_000;
      const expired = await app.request('/hooks/hmac-opt-ts', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
          'x-timestamp': String(NOW_MS),
        },
        body,
      });
      expect(expired.status).toBe(401);
    } finally {
      runtime.close();
    }
  });

  it('verifies raw-body+ts HMAC signatures and rejects timestamp-swap replays', async () => {
    let sinkCalls = 0;
    let nowMs = NOW_MS;
    const runtime = createTestRuntime({
      now: () => nowMs,
      onEvent: () => void (sinkCalls += 1),
    });
    try {
      const secret = 'hmac-secret';
      seedSource(runtime, {
        key: 'hmac',
        name: 'HMAC source',
        auth: {
          type: 'hmac',
          algorithm: 'sha256',
          encoding: 'hex',
          payloadMode: 'raw-body+ts',
        },
        authSecret: secret,
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const body = JSON.stringify({ text: 'signed payload' });
      const timestamp = String(NOW_MS / 1000);
      const signature = computeInboundHmac({
        secret,
        algorithm: 'sha256',
        encoding: 'hex',
        payloadMode: 'raw-body+ts',
        rawBody: body,
        timestamp,
      });

      const valid = await app.request('/hooks/hmac', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
          'x-timestamp': timestamp,
        },
        body,
      });
      expect(valid.status).toBe(202);
      expect(sinkCalls).toBe(1);

      // Replacing timestamp header with the old signature must fail verification.
      nowMs = NOW_MS + 60_000;
      const replayedTs = await app.request('/hooks/hmac', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
          'x-timestamp': String(nowMs / 1000),
        },
        body,
      });
      expect(replayedTs.status).toBe(401);

      const tampered = await app.request('/hooks/hmac', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
          'x-timestamp': timestamp,
        },
        body: JSON.stringify({ text: 'tampered payload' }),
      });
      expect(tampered.status).toBe(401);

      nowMs = NOW_MS + 301_000;
      const expired = await app.request('/hooks/hmac', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': signature,
          'x-timestamp': timestamp,
        },
        body,
      });
      expect(expired.status).toBe(401);
      expect(sinkCalls).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('deduplicates an identical inbound request within the window and stops downstream calls', async () => {
    let sinkCalls = 0;
    let nowMs = NOW_MS;
    const runtime = createTestRuntime({
      now: () => nowMs,
      onEvent: () => void (sinkCalls += 1),
    });
    try {
      seedSource(runtime, {
        key: 'dedup',
        name: 'Dedup source',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const payload = { text: 'same message' };

      const first = await jsonHook(app, '/hooks/dedup', payload);
      const second = await jsonHook(app, '/hooks/dedup', payload);
      expect(first.status).toBe(202);
      expect(second.status).toBe(200);
      const duplicateBody = (await second.json()) as { status: string };
      expect(duplicateBody.status).toBe('deduplicated');
      expect(sinkCalls).toBe(1);

      nowMs = NOW_MS + 301_000;
      const afterWindow = await jsonHook(app, '/hooks/dedup', payload);
      expect(afterWindow.status).toBe(202);
      expect(sinkCalls).toBe(2);
    } finally {
      runtime.close();
    }
  });

  it('prefers a configured dedup header over the content fingerprint', async () => {
    let sinkCalls = 0;
    const runtime = createTestRuntime({ now: () => NOW_MS, onEvent: () => void (sinkCalls += 1) });
    try {
      seedSource(runtime, {
        key: 'header-dedup',
        name: 'Header dedup source',
        auth: { type: 'none' },
        trustedInternal: true,
        dedupHeaderName: 'x-idempotency-key',
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const first = await jsonHook(
        app,
        '/hooks/header-dedup',
        { text: 'body one' },
        {
          'x-idempotency-key': 'key-1',
        },
      );
      const second = await jsonHook(
        app,
        '/hooks/header-dedup',
        { text: 'body two' },
        {
          'x-idempotency-key': 'key-1',
        },
      );

      expect(first.status).toBe(202);
      expect(second.status).toBe(200);
      const duplicateBody = (await second.json()) as { status: string };
      expect(duplicateBody.status).toBe('deduplicated');
      expect(sinkCalls).toBe(1);
    } finally {
      runtime.close();
    }
  });

  it('supports bearer, header-token and query-token authentication', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      for (const [key, auth] of [
        ['bearer', { type: 'bearer' }],
        ['header', { type: 'header_token', headerName: 'x-hook-token' }],
        ['query', { type: 'query_token', queryParam: 'token' }],
      ] as const) {
        seedSource(runtime, {
          key,
          name: key,
          auth,
          authSecret: 'token-secret',
          adapter: genericJsonAdapter,
        });
      }

      const app = createTestPublicApp(runtime);
      const bearer = await jsonHook(
        app,
        '/hooks/bearer',
        { text: 'ok' },
        {
          authorization: 'Bearer token-secret',
        },
      );
      const header = await jsonHook(
        app,
        '/hooks/header',
        { text: 'ok' },
        {
          'x-hook-token': 'token-secret',
        },
      );
      const query = await jsonHook(app, '/hooks/query?token=token-secret', { text: 'ok' });

      expect(bearer.status).toBe(202);
      expect(header.status).toBe(202);
      expect(query.status).toBe(202);

      const wrong = await jsonHook(
        app,
        '/hooks/bearer',
        { text: 'ok' },
        {
          authorization: 'Bearer wrong-secret',
        },
      );
      expect(wrong.status).toBe(401);
    } finally {
      runtime.close();
    }
  });

  it('rejects malformed adapter payloads with 400 and ignores disabled sources', async () => {
    const runtime = createTestRuntime({ now: () => NOW_MS });
    try {
      seedSource(runtime, {
        key: 'malformed',
        name: 'Malformed source',
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: { type: 'generic_json', mapping: { contentPath: 'missing.path' } },
      });
      seedSource(runtime, {
        key: 'disabled',
        name: 'Disabled source',
        enabled: false,
        auth: { type: 'none' },
        trustedInternal: true,
        adapter: genericJsonAdapter,
      });

      const app = createTestPublicApp(runtime);
      const malformed = await jsonHook(app, '/hooks/malformed', { text: 'no matching path' });
      expect(malformed.status).toBe(400);

      const disabled = await jsonHook(app, '/hooks/disabled', { text: 'ignored' });
      expect(disabled.status).toBe(404);
    } finally {
      runtime.close();
    }
  });
});
