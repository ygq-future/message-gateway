import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BACKUP_FORMAT, BACKUP_VERSION } from '@mg/shared/contracts';
import { api, HubApiError, requestResponse, setUnauthorizedListener } from '../src/api';
import {
  detectBackupEnvelope,
  groupItems,
  shouldKeepCurrentProxyOnMerge,
} from '../src/features/backup/backup-envelope';
import { errorMessage } from '../src/shared/error-message';
import { useAsyncResource } from '../src/shared/use-async-resource';
import { useConfirmAction } from '../src/shared/use-confirm-action';
import {
  useDebouncedServerRefresh,
  type DebouncedServerRefreshController,
} from '../src/shared/use-debounced-server-refresh';
import { useKeyedAction, type KeyedActionController } from '../src/shared/use-keyed-action';
import { useProxyProbe } from '../src/shared/use-proxy-probe';

function AsyncResourceProbe({ enabled }: { enabled: boolean }) {
  const res = useAsyncResource(() => Promise.resolve('ok'), { enabled });
  return <span data-loading={String(res.loading)} data-error={res.error ?? ''} />;
}

function ConfirmActionProbe() {
  const action = useConfirmAction<string>({ onConfirm: async () => {} });
  return (
    <span
      data-open={String(action.target !== null)}
      data-busy={String(action.busy)}
      data-error={action.error ?? ''}
    />
  );
}

function ProxyProbeHarness() {
  const probe = useProxyProbe();
  return (
    <span
      data-testing={String(probe.testing)}
      data-has-result={String(probe.resultFor('http://127.0.0.1:7890') !== null)}
    />
  );
}

function KeyedActionProbe({ onReady }: { onReady: (ctrl: KeyedActionController<string>) => void }) {
  const action = useKeyedAction<string>();
  onReady(action);
  return <span data-any-pending={String(action.anyPending)} />;
}

function DebouncedRefreshProbe({
  onRefresh,
  delayMs,
  onReady,
}: {
  onRefresh: () => void | Promise<unknown>;
  delayMs: number;
  onReady: (ctrl: DebouncedServerRefreshController) => void;
}) {
  const ctrl = useDebouncedServerRefresh(onRefresh, { events: ['delivery.changed'], delayMs });
  onReady(ctrl);
  return <span />;
}

describe('console shared helpers', () => {
  it('errorMessage extracts Error messages and stringifies other values', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain failure')).toBe('plain failure');
    expect(errorMessage(404)).toBe('404');
    expect(errorMessage(null)).toBe('null');
  });

  it('shouldKeepCurrentProxyOnMerge preserves a working host proxy only during merge when backup proxy fails', () => {
    expect(
      shouldKeepCurrentProxyOnMerge({
        mode: 'merge',
        backupProxyOk: false,
        currentGlobalProxyUrl: 'http://10.254.254.254:7890',
        currentGlobalProxyUnhealthy: false,
      }),
    ).toBe(true);
    expect(
      shouldKeepCurrentProxyOnMerge({
        mode: 'replace',
        backupProxyOk: false,
        currentGlobalProxyUrl: 'http://10.254.254.254:7890',
        currentGlobalProxyUnhealthy: false,
      }),
    ).toBe(false);
    expect(
      shouldKeepCurrentProxyOnMerge({
        mode: 'merge',
        backupProxyOk: false,
        currentGlobalProxyUrl: 'http://10.254.254.254:7890',
        currentGlobalProxyUnhealthy: true,
      }),
    ).toBe(false);
    expect(
      shouldKeepCurrentProxyOnMerge({
        mode: 'merge',
        backupProxyOk: false,
        currentGlobalProxyUrl: null,
        currentGlobalProxyUnhealthy: false,
      }),
    ).toBe(false);
    expect(
      shouldKeepCurrentProxyOnMerge({
        mode: 'merge',
        backupProxyOk: true,
        currentGlobalProxyUrl: 'http://10.254.254.254:7890',
        currentGlobalProxyUnhealthy: false,
      }),
    ).toBe(false);
  });

  it('useAsyncResource derives initial loading from enabled without cascading state', () => {
    expect(renderToStaticMarkup(<AsyncResourceProbe enabled />)).toContain('data-loading="true"');
    expect(renderToStaticMarkup(<AsyncResourceProbe enabled={false} />)).toContain(
      'data-loading="false"',
    );
  });

  it('useConfirmAction starts idle with no pending target', () => {
    const html = renderToStaticMarkup(<ConfirmActionProbe />);
    expect(html).toContain('data-open="false"');
    expect(html).toContain('data-busy="false"');
    expect(html).toContain('data-error=""');
  });

  it('useProxyProbe starts idle with no cached probe result', () => {
    const html = renderToStaticMarkup(<ProxyProbeHarness />);
    expect(html).toContain('data-testing="false"');
    expect(html).toContain('data-has-result="false"');
  });

  it('useKeyedAction enforces synchronous per-key locking and isolates concurrent keys', async () => {
    let ctrl: KeyedActionController<string> | undefined;
    renderToStaticMarkup(
      <KeyedActionProbe
        onReady={(c) => {
          ctrl = c;
        }}
      />,
    );
    expect(ctrl).toBeDefined();
    if (!ctrl) return;

    let releaseA!: () => void;
    let releaseB!: () => void;
    let callsA = 0;
    let callsB = 0;

    const pA = ctrl.run('row-a', async () => {
      callsA += 1;
      await new Promise<void>((resolve) => {
        releaseA = resolve;
      });
      return 'done-a';
    });
    const dupA = ctrl.run('row-a', () => {
      callsA += 1;
      return Promise.resolve('dup');
    });
    const pB = ctrl.run('row-b', async () => {
      callsB += 1;
      await new Promise<void>((resolve) => {
        releaseB = resolve;
      });
      return 'done-b';
    });

    expect(ctrl.isInFlight('row-a')).toBe(true);
    expect(ctrl.isInFlight('row-b')).toBe(true);
    expect(await dupA).toBeUndefined();
    expect(callsA).toBe(1);
    expect(callsB).toBe(1);

    releaseA();
    expect(await pA).toBe('done-a');
    expect(ctrl.isInFlight('row-a')).toBe(false);
    expect(ctrl.isInFlight('row-b')).toBe(true);

    releaseB();
    expect(await pB).toBe('done-b');
    expect(ctrl.isInFlight('row-b')).toBe(false);

    let threw = false;
    try {
      await ctrl.run('row-err', () => Promise.reject(new Error('boom')));
    } catch (err) {
      threw = err instanceof Error && err.message === 'boom';
    }
    expect(threw).toBe(true);
    expect(ctrl.isInFlight('row-err')).toBe(false);
  });

  it('useDebouncedServerRefresh coalesces bursts, cancels, and absorbs rejections', async () => {
    let calls = 0;
    let ctrl: DebouncedServerRefreshController | undefined;
    renderToStaticMarkup(
      <DebouncedRefreshProbe
        delayMs={15}
        onRefresh={() => {
          calls += 1;
          return Promise.reject(new Error('transient'));
        }}
        onReady={(c) => {
          ctrl = c;
        }}
      />,
    );
    expect(ctrl).toBeDefined();
    if (!ctrl) return;

    ctrl.schedule();
    ctrl.schedule();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toBe(1);

    ctrl.schedule();
    ctrl.cancel();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toBe(1);
  });

  it('requestResponse and backupApi.exportBackup share 401 handling and HubApiError parsing', async () => {
    const originalFetch = globalThis.fetch;
    let unauthorizedCount = 0;
    setUnauthorizedListener(() => {
      unauthorizedCount += 1;
    });
    try {
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'Session expired', code: 'session_expired' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
        )) as unknown as typeof fetch;

      let exportErr: unknown;
      try {
        await api.backup.exportBackup({ sections: ['sources'], passphrase: 'Strong!1Password' });
      } catch (err) {
        exportErr = err;
      }
      expect(exportErr).toMatchObject({
        name: 'HubApiError',
        status: 401,
        code: 'session_expired',
        message: 'Session expired',
      });
      expect(unauthorizedCount).toBe(1);

      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'Wrong passphrase', code: 'invalid_passphrase' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
        )) as unknown as typeof fetch;

      let previewErr: unknown;
      try {
        await requestResponse('/api/backup/preview', {
          method: 'POST',
          ignoreUnauthorizedCodes: ['invalid_passphrase'],
        });
      } catch (err) {
        previewErr = err;
      }
      expect(previewErr).toBeInstanceOf(HubApiError);
      expect(unauthorizedCount).toBe(1);

      globalThis.fetch = (() =>
        Promise.resolve(
          new Response('{"ok":true}', {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'content-disposition': 'attachment; filename="mg-2026.json"',
            },
          }),
        )) as unknown as typeof fetch;

      const exported = await api.backup.exportBackup({
        sections: ['sources'],
        passphrase: 'Strong!1Password',
      });
      expect(exported.filename).toBe('mg-2026.json');
      expect(await exported.blob.text()).toBe('{"ok":true}');
    } finally {
      setUnauthorizedListener(null);
      globalThis.fetch = originalFetch;
    }
  });
});

describe('backup-envelope helpers', () => {
  it('detects encrypted, plain, unsupported-version, and invalid envelopes', () => {
    expect(
      detectBackupEnvelope(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION,
          encrypted: true,
          kdf: { name: 'scrypt' },
          cipher: 'aes-256-gcm',
          iv: 'aa',
          tag: 'bb',
          ciphertext: 'cc',
        }),
      ),
    ).toEqual({ kind: 'encrypted' });

    expect(
      detectBackupEnvelope(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION,
          encrypted: false,
          data: {},
        }),
      ),
    ).toEqual({ kind: 'plain' });

    expect(
      detectBackupEnvelope(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: 999,
          encrypted: false,
          data: {},
        }),
      ),
    ).toEqual({ kind: 'unsupported_version', version: '999' });

    expect(detectBackupEnvelope('not json')).toEqual({ kind: 'invalid' });
    expect(
      detectBackupEnvelope(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION,
          encrypted: true,
        }),
      ),
    ).toEqual({ kind: 'invalid' });
  });

  it('groups items in canonical backup group order', () => {
    const grouped = groupItems([
      { id: 'a', group: 'history' as const },
      { id: 'b', group: 'ingress' as const },
      { id: 'c', group: 'history' as const },
    ]);
    expect(grouped).toEqual([
      { group: 'ingress', items: [{ id: 'b', group: 'ingress' }] },
      {
        group: 'history',
        items: [
          { id: 'a', group: 'history' },
          { id: 'c', group: 'history' },
        ],
      },
    ]);
  });
});
