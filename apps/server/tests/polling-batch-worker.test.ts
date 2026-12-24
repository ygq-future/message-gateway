import { describe, expect, it } from 'bun:test';
import { PollingBatchWorker } from '../src/polling-batch-worker';

describe('PollingBatchWorker', () => {
  it('keeps flush() single-flight against concurrent kick() and awaits flush() during stop()', async () => {
    const queue = [{ id: 'job-1' }, { id: 'job-2' }];
    let active = 0;
    let maxActive = 0;
    const executed: string[] = [];
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let allowFirstToFinish!: () => void;
    const finishFirst = new Promise<void>((resolve) => {
      allowFirstToFinish = resolve;
    });

    const worker = new PollingBatchWorker({
      pollIntervalMs: 60_000,
      recoverStale: () => 0,
      claimDueBatch: () => {
        const next = queue.shift();
        return next ? [next] : [];
      },
      executeJob: async (job) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        executed.push(job.id);
        if (job.id === 'job-1') {
          releaseFirst();
          await finishFirst;
        }
        active -= 1;
      },
      requeueInterruptedJob: () => {},
    });

    const flushing = worker.flush();
    await firstStarted;

    // Concurrent kick() while flush() is executing must coalesce rather than overlap.
    worker.kick();
    expect(maxActive).toBe(1);

    let stopResolved = false;
    const stopping = worker.stop().then(() => {
      stopResolved = true;
    });
    await Promise.resolve();
    expect(stopResolved).toBe(false);

    allowFirstToFinish();
    await Promise.all([flushing, stopping]);
    expect(stopResolved).toBe(true);
    expect(maxActive).toBe(1);
    expect(executed).toEqual(['job-1']);
  });

  it('requeues remaining claimed jobs when executeJob throws mid-batch', async () => {
    const requeued: string[] = [];
    let claimedOnce = false;

    const worker = new PollingBatchWorker({
      pollIntervalMs: 60_000,
      recoverStale: () => 0,
      claimDueBatch: () => {
        if (claimedOnce) return [];
        claimedOnce = true;
        return [{ id: 'job-a' }, { id: 'job-b' }, { id: 'job-c' }];
      },
      executeJob: (job) => {
        if (job.id === 'job-b') return Promise.reject(new Error('boom'));
        return Promise.resolve();
      },
      requeueInterruptedJob: (id) => {
        requeued.push(id);
      },
    });

    let caught: unknown;
    try {
      await worker.processOnce();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(requeued).toEqual(['job-b', 'job-c']);
  });
});
