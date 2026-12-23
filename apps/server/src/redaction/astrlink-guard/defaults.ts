import { TaskWorker } from '@mg/shared/task-worker';
import type { GuardTask, GuardDetectedSpan } from './inference';
import type { GuardInferenceModule, GuardModelSource, GuardTimers } from './contracts';
import { downloadGuardModel } from './download';
import {
  deleteGuardModel,
  GUARD_MODEL_TOTAL_BYTES,
  installGuardModel,
  isGuardModelInstalled,
  readGuardModelFiles,
} from './model-store';
import { ensureOrtWasm } from './ort-runtime';

function resolveInferenceWorkerUrl(): URL {
  if (Bun.isStandaloneExecutable) {
    return new URL('./redaction/astrlink-guard/inference.ts', import.meta.url);
  }
  if (import.meta.url.endsWith('.js')) {
    return new URL('./redaction/astrlink-guard/inference.js', import.meta.url);
  }
  return new URL('./inference.ts', import.meta.url);
}

export const defaultGuardModelSource: GuardModelSource = {
  totalBytes: GUARD_MODEL_TOTAL_BYTES,
  isInstalled: isGuardModelInstalled,
  read: readGuardModelFiles,
  install: installGuardModel,
  async download(options) {
    await downloadGuardModel(options);
    await ensureOrtWasm({
      dataDir: options.dataDir,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onError ? { onError: options.onError } : {}),
    });
  },
  remove: deleteGuardModel,
};

export const defaultTimers: GuardTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export function importInference(): Promise<GuardInferenceModule> {
  return Promise.resolve<GuardInferenceModule>({
    async loadModel(files, options) {
      const wasmDir =
        options?.wasmDir ??
        (options?.dataDir
          ? await ensureOrtWasm({
              dataDir: options.dataDir,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            })
          : undefined);
      const worker = new TaskWorker<GuardTask, GuardDetectedSpan[]>(resolveInferenceWorkerUrl());
      try {
        const buffers = Object.values(files)
          .map((file: Uint8Array) => file.buffer)
          .filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer);
        await worker.run(
          {
            operation: 'load',
            files,
            ...(wasmDir ? { wasmDir } : {}),
            ...(options?.numThreads !== undefined ? { numThreads: options.numThreads } : {}),
          },
          [...new Set(buffers)],
        );
      } catch (error) {
        await worker.close();
        throw error;
      }
      return {
        detect: (text, threshold) => worker.run({ operation: 'detect', text, threshold }),
        async release() {
          try {
            await worker.run({ operation: 'release' });
          } finally {
            await worker.close();
          }
        },
      };
    },
  });
}
