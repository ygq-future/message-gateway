import { describe, expect, test } from 'bun:test';
import { isExistingInstanceRunning, startWindowsTray } from '../src/tray-windows';

describe('Windows system tray worker', () => {
  test('starts and stops cleanly in dryRun mode on Windows', async () => {
    if (process.platform !== 'win32') return;
    let workerError: Error | undefined;
    const tray = startWindowsTray({
      tooltip: 'Message Gateway Test',
      dryRun: true,
      onOpenConsole: () => {},
      onOpenDataDir: () => {},
      onExit: () => {},
      onError: (err) => {
        workerError = err;
      },
    });
    expect(tray).not.toBeNull();
    await tray?.ready;
    tray?.stop();
    await tray?.closed;
    expect(workerError).toBeUndefined();
  });

  test('isExistingInstanceRunning probes /api/health under a configured sub-path', async () => {
    const requestedPaths: string[] = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname;
        requestedPaths.push(pathname);
        if (pathname === '/console/api/health') {
          return Response.json({ ok: true, service: 'webhook-hub' });
        }
        return Response.json({ ok: false }, { status: 404 });
      },
    });
    try {
      const ok = await isExistingInstanceRunning(`http://127.0.0.1:${server.port}/console`);
      expect(ok).toBe(true);
      expect(requestedPaths).toEqual(['/console/api/health']);
    } finally {
      await server.stop(true);
    }
  });
});
