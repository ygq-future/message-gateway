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

export const defaultGuardModelSource: GuardModelSource = {
  totalBytes: GUARD_MODEL_TOTAL_BYTES,
  isInstalled: isGuardModelInstalled,
  read: readGuardModelFiles,
  install: installGuardModel,
  download: downloadGuardModel,
  remove: deleteGuardModel,
};

export const defaultTimers: GuardTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export function importInference(): Promise<GuardInferenceModule> {
  return Promise.resolve<GuardInferenceModule>({
    async loadModel(files) {
      const worker = new TaskWorker<GuardTask, GuardDetectedSpan[]>(
        new URL('./inference.ts', import.meta.url),
      );
      try {
        const buffers = Object.values(files)
          .map((file: Uint8Array) => file.buffer)
          .filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer);
        await worker.run({ operation: 'load', files }, [...new Set(buffers)]);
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
