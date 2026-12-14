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

export async function importInference(): Promise<GuardInferenceModule> {
  // Runtime-selected plugin import: onnxruntime-web must not be evaluated until a detection
  // actually needs the model (disabled/not-installed managers pay zero import cost).
  return import('./inference');
}
