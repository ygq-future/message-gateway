import path from 'node:path';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'bun:test';
import { GUARD_TEST_LIMIT, defaultGuardSettings } from '@mg/shared/contracts';
import type { GuardSettings } from '@mg/shared/contracts';
import type { GuardDetectedSpan } from '../../../src/redaction/astrlink-guard/inference';
import {
  GUARD_MODEL_FILES,
  GUARD_MODEL_REVISION,
  GuardModelError,
  guardModelDir,
  guardModelFileUrl,
} from '../../../src/redaction/astrlink-guard/model-store';
import {
  GuardUnavailableError,
  type GuardInferenceModule,
  type GuardModelSource,
  type GuardTimers,
} from '../../../src/redaction/astrlink-guard/contracts';
import { GuardManager } from '../../../src/redaction/astrlink-guard/manager';

const DATA_DIR = '/virtual/data';
const temporaryDirs: string[] = [];

async function makeDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mg-guard-manager-'));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const NAME_SPAN: GuardDetectedSpan = {
  start: 0,
  end: 2,
  type: 'NAME',
  value: '张三',
  ruleId: 'astrlink:name',
  ruleKey: 'name',
  sortOrder: 0,
};

function settings(overrides: Partial<GuardSettings> = {}): GuardSettings {
  return { ...defaultGuardSettings, enabled: true, ...overrides };
}

interface FakeSourceState {
  installed: boolean;
  installCalls: number;
  downloadCalls: number;
  removeCalls: number;
  readCalls: number;
}

interface FakeSourceOptions {
  installed?: boolean;
  installError?: Error;
  installPublishes?: boolean;
  downloadError?: Error;
  downloadPublishes?: boolean;
  readError?: Error;
  /** When true the first failing read also flips the fake install to missing. */
  readRemovesInstall?: boolean;
  removeError?: Error;
  /** When false the failed removal leaves the fake install intact. */
  removePartially?: boolean;
}

function createSource(options: FakeSourceOptions = {}) {
  const state: FakeSourceState = {
    installed: options.installed ?? false,
    installCalls: 0,
    downloadCalls: 0,
    removeCalls: 0,
    readCalls: 0,
  };
  let downloadGate: Promise<void> | null = null;
  let releaseDownload: (() => void) | null = null;

  const source: GuardModelSource = {
    totalBytes: 6,
    isInstalled: () => state.installed,
    read: () => {
      state.readCalls += 1;
      if (options.readError && state.readCalls === 1) {
        if (options.readRemovesInstall) state.installed = false;
        return Promise.reject(options.readError);
      }
      return Promise.resolve({
        tokenizer: new Uint8Array([1]),
        model: new Uint8Array([2]),
        data: new Uint8Array([3]),
      });
    },
    install: () => {
      state.installCalls += 1;
      if (options.installError) return Promise.reject(options.installError);
      state.installed = options.installPublishes ?? true;
      return Promise.resolve();
    },
    download: async (downloadOptions) => {
      state.downloadCalls += 1;
      downloadOptions.onProgress?.(2, 6);
      if (downloadGate) await downloadGate;
      if (options.downloadError) throw options.downloadError;
      downloadOptions.onProgress?.(6, 6);
      state.installed = options.downloadPublishes ?? true;
    },
    remove: () => {
      state.removeCalls += 1;
      if (options.removeError && state.removeCalls === 1) {
        if (options.removePartially !== false) state.installed = false;
        return Promise.reject(options.removeError);
      }
      state.installed = false;
      return Promise.resolve();
    },
  };

  return {
    source,
    state,
    deferDownload: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      downloadGate = promise;
      releaseDownload = resolve;
    },
    finishDownload: () => {
      releaseDownload?.();
      releaseDownload = null;
    },
  };
}

interface InferenceCounts {
  loadCalls: number;
  detectCalls: number;
  releaseCalls: number;
  lastThreshold: number | undefined;
}

function createInference(
  options: {
    failLoads?: number;
    failDetects?: number;
    spans?: GuardDetectedSpan[];
  } = {},
) {
  let remainingLoadFailures = options.failLoads ?? 0;
  let remainingDetectFailures = options.failDetects ?? 0;
  let loadGate: Promise<void> | null = null;
  let releaseGate: (() => void) | null = null;
  let detectGate: Promise<void> | null = null;
  let releaseDetectGate: (() => void) | null = null;
  const counts: InferenceCounts = {
    loadCalls: 0,
    detectCalls: 0,
    releaseCalls: 0,
    lastThreshold: undefined,
  };

  const module: GuardInferenceModule = {
    loadModel: async () => {
      counts.loadCalls += 1;
      if (loadGate) await loadGate;
      if (remainingLoadFailures > 0) {
        remainingLoadFailures -= 1;
        throw new Error('load failed');
      }
      return {
        detect: async (_text, threshold) => {
          counts.detectCalls += 1;
          counts.lastThreshold = threshold;
          if (detectGate) await detectGate;
          if (remainingDetectFailures > 0) {
            remainingDetectFailures -= 1;
            throw new Error('inference failed');
          }
          return options.spans ?? [];
        },
        release: () => {
          counts.releaseCalls += 1;
          return Promise.resolve();
        },
      };
    },
  };

  return {
    module,
    counts,
    deferLoad() {
      const { promise, resolve } = Promise.withResolvers<void>();
      loadGate = promise;
      releaseGate = resolve;
    },
    resolveLoad() {
      releaseGate?.();
      releaseGate = null;
    },
    deferDetect() {
      const { promise, resolve } = Promise.withResolvers<void>();
      detectGate = promise;
      releaseDetectGate = resolve;
    },
    resolveDetect() {
      releaseDetectGate?.();
      releaseDetectGate = null;
    },
  };
}

function createTimers() {
  let pending: { callback: () => void; delay: number } | null = null;
  const timers: GuardTimers = {
    setTimeout: (callback, ms) => {
      pending = { callback, delay: ms };
      return { unref: () => {} };
    },
    clearTimeout: () => {
      pending = null;
    },
  };
  return {
    timers,
    fire: () => {
      const timer = pending;
      pending = null;
      timer?.callback();
    },
    get delay(): number | null {
      return pending?.delay ?? null;
    },
    get active(): boolean {
      return pending !== null;
    },
  };
}

function createManager(options: {
  source: GuardModelSource;
  inference: GuardInferenceModule;
  timers: GuardTimers;
  dataDir?: string;
  overrides?: Partial<GuardSettings>;
  onError?: (error: unknown) => void;
  now?: () => number;
}): GuardManager {
  return new GuardManager(options.dataDir ?? DATA_DIR, settings(options.overrides), {
    source: options.source,
    loadInference: () => Promise.resolve(options.inference),
    timers: options.timers,
    ...(options.onError ? { onError: options.onError } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}

function createClock(start = 1_000) {
  let value = start;
  return {
    now: () => value,
    advance(ms: number) {
      value += ms;
    },
  };
}

/** Drain promise chains without wall-clock timers; every fake source settles in microtasks. */
async function flushMicrotasks(): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
}

describe('GuardManager installation', () => {
  it('reports the absolute pinned directory and canonical official download links', async () => {
    const dataDir = await makeDataDir();
    const { source } = createSource();
    const manager = createManager({
      source,
      inference: createInference().module,
      timers: createTimers().timers,
      dataDir,
      overrides: { enabled: false },
    });

    const installation = manager.installation();
    expect(installation.directory).toBe(path.resolve(guardModelDir(dataDir)));
    expect(installation.directory).toContain(GUARD_MODEL_REVISION);
    expect((await stat(installation.directory)).isDirectory()).toBe(true);
    expect(installation.files).toEqual(
      GUARD_MODEL_FILES.map((file) => ({
        name: file.name,
        size: file.size,
        url: `https://huggingface.co/QuantumNous/astrlink-guard/resolve/${GUARD_MODEL_REVISION}/int8/${file.name}`,
      })),
    );
    expect(installation.files[0]?.url).toBe(guardModelFileUrl('tokenizer.json'));
  });

  it('publishes an installed status after verifying manually placed files', async () => {
    const { source, state } = createSource({ installed: false });
    const manager = createManager({
      source,
      inference: createInference().module,
      timers: createTimers().timers,
      overrides: { enabled: false },
    });

    await manager.install();

    expect(state.installCalls).toBe(1);
    expect(state.downloadCalls).toBe(0);
    expect(manager.status()).toMatchObject({
      state: 'installed',
      installed: true,
      error: null,
      receivedBytes: 6,
    });
  });

  it('keeps download() as the independent official-source installation path', async () => {
    const { source, state, deferDownload, finishDownload } = createSource({ installed: false });
    deferDownload();
    const manager = createManager({
      source,
      inference: createInference().module,
      timers: createTimers().timers,
      overrides: { enabled: false },
    });

    await manager.download();
    expect(state.downloadCalls).toBe(1);
    expect(manager.status()).toMatchObject({ state: 'downloading', receivedBytes: 2 });

    finishDownload();
    await flushMicrotasks();
    expect(manager.status()).toMatchObject({ state: 'installed', installed: true });
  });

  it('starts a warm load when installing under an enabled guard', async () => {
    const { source } = createSource({ installed: false });
    const inference = createInference();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });

    await manager.install();
    expect(manager.status().state).toBe('loading');
    await flushMicrotasks();

    expect(inference.counts.loadCalls).toBe(1);
    expect(manager.status()).toMatchObject({ state: 'ready', installed: true, error: null });
  });

  it('surfaces verification failures through status instead of throwing', async () => {
    const error = new GuardModelError('verification', 'hash mismatch');
    const { source, state } = createSource({
      installed: false,
      installError: error,
    });
    const errors: unknown[] = [];
    const manager = createManager({
      source,
      inference: createInference().module,
      timers: createTimers().timers,
      overrides: { enabled: true },
      onError: (reported) => errors.push(reported),
    });

    await manager.install();

    expect(state.installCalls).toBe(1);
    expect(state.downloadCalls).toBe(0);
    expect(errors).toEqual([error]);
    expect(manager.status()).toMatchObject({
      state: 'error',
      installed: false,
      error: 'verification',
    });
    expect(manager.detector).toBeUndefined();
  });
});

describe('GuardManager configuration', () => {
  it('refuses to enable a guard without verified model files', async () => {
    const { source } = createSource({ installed: false });
    const inference = createInference();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: false },
    });

    manager.configure(settings({ enabled: true }));
    await flushMicrotasks();

    expect(manager.status().settings.enabled).toBe(false);
    expect(manager.detector).toBeUndefined();
    expect(inference.counts.loadCalls).toBe(0);
  });

  it('starts a background load on the enabling transition', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference();
    inference.deferLoad();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: false, idleMs: 60_000 },
    });

    manager.configure(settings({ enabled: true, idleMs: 60_000 }));
    expect(manager.status()).toMatchObject({ state: 'loading', installed: true, error: null });
    expect(manager.detector).toBeDefined();

    inference.resolveLoad();
    await flushMicrotasks();
    expect(manager.status().state).toBe('ready');
  });

  it('releases the model when disabled and keeps regex-only detection', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });

    expect(await manager.detect('张三')).toEqual([NAME_SPAN]);
    manager.configure(settings({ enabled: false, idleMs: 60_000 }));
    await flushMicrotasks();

    expect(inference.counts.releaseCalls).toBe(1);
    expect(manager.detector).toBeUndefined();
    expect(manager.status()).toMatchObject({ state: 'installed', installed: true });
    expect(await manager.detect('张三')).toEqual([]);
  });

  it('loads resident settings at startup and never arms an idle timer', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference();
    inference.deferLoad();
    const timers = createTimers();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: timers.timers,
      overrides: { enabled: true, idleMs: null },
    });

    expect(manager.status().state).toBe('loading');
    inference.resolveLoad();
    await flushMicrotasks();

    expect(manager.status().state).toBe('ready');
    expect(timers.active).toBe(false);
    expect(inference.counts.loadCalls).toBe(1);
  });

  it('moves between resident and idle policies without reloading', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference();
    const timers = createTimers();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: timers.timers,
      overrides: { enabled: true, idleMs: null },
    });
    await flushMicrotasks();
    expect(timers.active).toBe(false);

    manager.configure(settings({ enabled: true, idleMs: 4_000 }));
    expect(timers.delay).toBe(4_000);

    manager.configure(settings({ enabled: true, idleMs: null }));
    expect(timers.active).toBe(false);
    expect(inference.counts.loadCalls).toBe(1);
    expect(manager.status().state).toBe('ready');
  });
});

describe('GuardManager idle and retry', () => {
  it('unloads after the idle window and wakes on the next cold request', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    const timers = createTimers();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: timers.timers,
      overrides: { enabled: true, idleMs: 5_000 },
    });

    expect(await manager.detect('张三')).toEqual([NAME_SPAN]);
    expect(timers.delay).toBe(5_000);
    expect(manager.status().state).toBe('ready');

    timers.fire();
    await flushMicrotasks();
    expect(inference.counts.releaseCalls).toBe(1);
    expect(manager.status()).toMatchObject({ state: 'installed', installed: true });

    expect(await manager.detect('张三')).toEqual([NAME_SPAN]);
    expect(inference.counts.loadCalls).toBe(2);
    expect(manager.status().state).toBe('ready');
  });

  it('retries after a load failure once the explicit retry clears the cooldown', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ failLoads: 1 });
    const clock = createClock();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
      now: clock.now,
    });

    await manager.retry();
    await flushMicrotasks();
    expect(manager.status()).toMatchObject({ state: 'error', error: 'load' });
    expect(manager.detector).toBeUndefined();

    clock.advance(1_000);
    await manager.retry();
    expect(manager.status().state).toBe('loading');
    await flushMicrotasks();
    expect(manager.status()).toMatchObject({ state: 'ready', error: null });
    expect(inference.counts.loadCalls).toBe(2);
  });

  it('does not warm a missing model on retry', async () => {
    const { source } = createSource({ installed: false });
    const inference = createInference();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true },
    });

    await manager.retry();

    expect(inference.counts.loadCalls).toBe(0);
    expect(manager.status()).toMatchObject({
      state: 'missing',
      installed: false,
      error: null,
    });
  });
});

describe('GuardManager deletion', () => {
  it('disables immediately, releases the model and removes every model file', async () => {
    const { source, state } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });
    expect(await manager.detect('张三')).toEqual([NAME_SPAN]);

    const deletion = manager.delete();
    expect(manager.status().settings.enabled).toBe(false);
    expect(manager.detector).toBeUndefined();
    await deletion;
    await flushMicrotasks();

    expect(state.removeCalls).toBe(1);
    expect(inference.counts.releaseCalls).toBe(1);
    expect(manager.status()).toMatchObject({
      state: 'missing',
      installed: false,
      error: null,
      receivedBytes: 0,
    });
    expect(await manager.detect('张三')).toEqual([]);
  });

  it('waits for a deferred resident warmup before removing files', async () => {
    const { source, state } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    inference.deferLoad();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: null },
    });
    await flushMicrotasks();
    expect(manager.status().state).toBe('loading');
    expect(inference.counts.loadCalls).toBe(1);

    let settled = false;
    const deletion = manager.delete().then(() => {
      settled = true;
    });
    await flushMicrotasks();
    expect(settled).toBe(false);
    expect(state.removeCalls).toBe(0);
    expect(manager.status().settings.enabled).toBe(false);

    inference.resolveLoad();
    await deletion;

    expect(state.removeCalls).toBe(1);
    expect(inference.counts.releaseCalls).toBe(1);
    expect(manager.status()).toMatchObject({
      state: 'missing',
      installed: false,
      error: null,
      receivedBytes: 0,
      settings: { enabled: false },
    });
  });

  it('ignores a warmup failure that resolves after deletion starts', async () => {
    const { source, state } = createSource({ installed: true });
    const inference = createInference({ failLoads: 1 });
    inference.deferLoad();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: null },
    });
    await flushMicrotasks();

    const deletion = manager.delete();
    inference.resolveLoad();
    await deletion;

    expect(state.removeCalls).toBe(1);
    expect(manager.status()).toMatchObject({
      state: 'missing',
      installed: false,
      error: null,
      settings: { enabled: false },
    });
  });

  it('keeps deletion failures visible without re-enabling the guard', async () => {
    const error = new Error('permission denied');
    const { source } = createSource({
      installed: true,
      removeError: error,
      removePartially: false,
    });
    const errors: unknown[] = [];
    const manager = createManager({
      source,
      inference: createInference().module,
      timers: createTimers().timers,
      overrides: { enabled: true },
      onError: (reported) => errors.push(reported),
    });

    await manager.delete();

    expect(errors).toEqual([error]);
    expect(manager.status()).toMatchObject({
      state: 'error',
      installed: true,
      error: 'delete',
      settings: { enabled: false },
    });
  });
});

describe('GuardManager local test', () => {
  it('refuses local tests while disabled without loading the model', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: false },
    });

    const error = await manager.test('张三').then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(GuardUnavailableError);
    expect(error).toMatchObject({ name: 'GuardUnavailableError', code: 'disabled' });
    expect(inference.counts.loadCalls).toBe(0);
    expect(inference.counts.detectCalls).toBe(0);
    expect(manager.status()).toMatchObject({ state: 'installed', installed: true });
  });

  it('uses the configured threshold while enabled and keeps the resident model', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    const timers = createTimers();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: timers.timers,
      overrides: { enabled: true, idleMs: null, threshold: 0.55 },
    });
    await flushMicrotasks();

    const result = await manager.test('张三');

    expect(result.text).not.toContain('张三');
    expect(result.text).toMatch(/^\{\{NAME_[0-9a-f]+\}\}$/);
    expect(result.spans).toHaveLength(1);
    expect(result.spans[0]).toMatchObject({
      start: 0,
      end: 2,
      type: 'NAME',
      placeholder: result.text,
      ruleId: 'astrlink:name',
      ruleKey: 'name',
    });
    expect(result.spans[0]).not.toHaveProperty('value');
    expect(inference.counts.lastThreshold).toBe(0.55);
    expect(inference.counts.releaseCalls).toBe(0);
    expect(timers.active).toBe(false);
    expect(manager.status().state).toBe('ready');
  });

  it('keeps skipped entities visible in both model detection and local testing until removed', async () => {
    const { source } = createSource({ installed: true });
    const ip = { ...NAME_SPAN, type: 'IP' as const, start: 3, end: 12, value: '127.0.0.1' };
    const inference = createInference({ spans: [NAME_SPAN, ip] });
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, skipLabels: ['ip_address', 'url'] },
    });
    const input = '张三 127.0.0.1';
    expect(await manager.detect(input)).toEqual([NAME_SPAN]);
    expect((await manager.test(input)).text).toMatch(/^\{\{NAME_[0-9a-f]+\}\} 127\.0\.0\.1$/);
    manager.configure(settings({ enabled: true, skipLabels: [] }));
    expect(await manager.detect(input)).toEqual([NAME_SPAN, ip]);
    await manager.close();
  });

  it('rejects oversized and unavailable tests with typed errors', async () => {
    const { source } = createSource({ installed: false });
    const inference = createInference();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true },
    });

    const oversized = await manager.test('x'.repeat(GUARD_TEST_LIMIT + 1)).then(
      () => null,
      (error: unknown) => error,
    );
    expect(oversized).toBeInstanceOf(RangeError);

    const missing = await manager.test('张三').then(
      () => null,
      (error: unknown) => error,
    );
    expect(missing).toBeInstanceOf(GuardUnavailableError);
    expect(missing).toMatchObject({ name: 'GuardUnavailableError', code: 'missing' });
    expect(inference.counts.loadCalls).toBe(0);
  });

  it('keeps load failures visible instead of returning unmasked text', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ failLoads: 1 });
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });

    const error = await manager.test('张三').then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GuardUnavailableError);
    expect(inference.counts.detectCalls).toBe(0);
    expect(manager.status()).toMatchObject({ state: 'error', error: 'load', installed: true });
  });

  it('keeps inference failures visible and releases the model', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ failDetects: 1 });
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });

    const error = await manager.test('张三').then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GuardUnavailableError);
    expect(manager.status()).toMatchObject({
      state: 'error',
      error: 'inference',
      installed: true,
    });
    expect(inference.counts.releaseCalls).toBe(1);
  });

  it('fails a test cleanly when the guard is disabled while loading', async () => {
    const { source } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    inference.deferLoad();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });

    const pending = manager.test('张三');
    await flushMicrotasks();
    manager.configure(settings({ enabled: false, idleMs: 60_000 }));
    inference.resolveLoad();
    const error = await pending.then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(GuardUnavailableError);
    expect(error).toMatchObject({ code: 'disabled' });
    expect(manager.status().settings.enabled).toBe(false);
    expect(inference.counts.detectCalls).toBe(0);
    expect(inference.counts.releaseCalls).toBe(1);
  });

  it('fails a test cleanly when the model is deleted while loading', async () => {
    const { source, state } = createSource({ installed: true });
    const inference = createInference({ spans: [NAME_SPAN] });
    inference.deferLoad();
    const manager = createManager({
      source,
      inference: inference.module,
      timers: createTimers().timers,
      overrides: { enabled: true, idleMs: 60_000 },
    });

    const pending = manager.test('张三');
    await flushMicrotasks();
    const deletion = manager.delete();
    inference.resolveLoad();
    const error = await pending.then(
      () => null,
      (failure: unknown) => failure,
    );
    await deletion;

    expect(error).toBeInstanceOf(GuardUnavailableError);
    expect(inference.counts.detectCalls).toBe(0);
    expect(state.removeCalls).toBe(1);
    expect(manager.status()).toMatchObject({ installed: false, error: null });
  });
});
