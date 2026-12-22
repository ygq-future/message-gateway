import { afterEach, describe, expect, test } from 'bun:test';
import { HubApiError, requestJson, setUnauthorizedListener } from '../src/api/http';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setUnauthorizedListener(null);
});

describe('requestJson unauthorized handling', () => {
  test('does not trigger session logout for ignored 401 codes such as backup passphrase errors', async () => {
    let unauthorizedCalls = 0;
    setUnauthorizedListener(() => {
      unauthorizedCalls += 1;
    });
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              ok: false,
              code: 'passphrase_required',
              error: 'Passphrase required',
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          ),
        ),
      { preconnect: () => {} },
    );

    let caught: unknown;
    try {
      await requestJson('/api/backup/preview', {
        method: 'POST',
        ignoreUnauthorizedCodes: ['passphrase_required', 'invalid_passphrase'],
        body: '{}',
      });
    } catch (err) {
      caught = err;
    }

    expect(unauthorizedCalls).toBe(0);
    expect(caught).toBeInstanceOf(HubApiError);
    expect((caught as HubApiError).status).toBe(401);
    expect((caught as HubApiError).code).toBe('passphrase_required');
  });

  test('still triggers session logout for unignored 401 responses', async () => {
    let unauthorizedCalls = 0;
    setUnauthorizedListener(() => {
      unauthorizedCalls += 1;
    });
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: false, code: 'unauthorized', error: 'Unauthorized' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      { preconnect: () => {} },
    );

    let caught: unknown;
    try {
      await requestJson('/api/backup/preview', {
        method: 'POST',
        ignoreUnauthorizedCodes: ['passphrase_required', 'invalid_passphrase'],
        body: '{}',
      });
    } catch (err) {
      caught = err;
    }

    expect(unauthorizedCalls).toBe(1);
    expect(caught).toBeInstanceOf(HubApiError);
    expect((caught as HubApiError).status).toBe(401);
  });
});
