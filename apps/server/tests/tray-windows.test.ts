import { describe, expect, test } from 'bun:test';
import { startWindowsTray } from '../src/tray-windows';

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
});
