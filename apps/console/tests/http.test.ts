import { afterEach, describe, expect, test } from 'bun:test';
import { HubApiError, requestJson, setUnauthorizedListener } from '../src/api/http';
import { backupApi } from '../src/api/backup';

const originalFetch = globalThis.fetch;
const originalDocument = globalThis.document;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.document = originalDocument;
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

  test('prefixes API requests with the runtime mg-base-path meta value', async () => {
    const requestedUrls: string[] = [];
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        querySelector: (selector: string) =>
          selector === 'meta[name="mg-base-path"]'
            ? { getAttribute: (attr: string) => (attr === 'content' ? '/console' : null) }
            : null,
      },
    });
    globalThis.fetch = Object.assign(
      (input: string | URL | Request) => {
        requestedUrls.push(
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        );
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
      { preconnect: () => {} },
    );

    await requestJson('/api/health');
    expect(requestedUrls).toEqual(['/console/api/health']);
  });

  test('exportBackup notifies unauthorized listener on HTTP 401', async () => {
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
      await backupApi.exportBackup({
        sections: ['routing_rules'],
        passphrase: 'secret-passphrase-123',
      });
    } catch (err) {
      caught = err;
    }

    expect(unauthorizedCalls).toBe(1);
    expect(caught).toBeInstanceOf(HubApiError);
    expect((caught as HubApiError).status).toBe(401);
  });
});
