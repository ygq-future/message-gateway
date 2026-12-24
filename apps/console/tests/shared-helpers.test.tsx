import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BACKUP_FORMAT, BACKUP_VERSION } from '@mg/shared/contracts';
import { detectBackupEnvelope, groupItems } from '../src/features/backup/backup-envelope';
import { errorMessage } from '../src/shared/error-message';
import { useAsyncResource } from '../src/shared/use-async-resource';
import { useConfirmAction } from '../src/shared/use-confirm-action';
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

describe('console shared helpers', () => {
  it('errorMessage extracts Error messages and stringifies other values', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain failure')).toBe('plain failure');
    expect(errorMessage(404)).toBe('404');
    expect(errorMessage(null)).toBe('null');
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
