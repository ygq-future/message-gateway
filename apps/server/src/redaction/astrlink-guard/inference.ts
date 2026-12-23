/**
 * AstrLink Guard ONNX inference.
 *
 * Model files are supplied as memory buffers so the same code path works from `data/models`, a
 * Docker volume, or a `bun build --compile` executable. `onnxruntime-web` runs the INT8 graph on
 * the WASM CPU backend; the standalone executable case materializes the ORT runtime assets that
 * the build embedded (`--asset`) and points `env.wasm.wasmPaths` at them.
 */

import { REDACTION_LIMITS, resolveGuardWasmThreads } from '@mg/shared/contracts';
import { serveTasks } from '@mg/shared/task-worker';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import * as ort from 'onnxruntime-web';
import type * as Ort from 'onnxruntime-web';
import type { DetectedSpan } from '../types';
import type { GuardModelBuffers } from './model-store';
import type { GuardLoadOptions } from './contracts';
import {
  decodeGuardSpans,
  resolveGuardSpans,
  GUARD_LABEL_COUNT,
  type GuardEntityType,
  type GuardPrediction,
  type GuardSpan,
} from './labels';
import { GuardTokenizer, type GuardTokenizerToken } from './tokenizer';

export type GuardDetectedSpan = DetectedSpan;

export interface GuardModel {
  detect(text: string, threshold: number): Promise<GuardDetectedSpan[]>;
  release(): Promise<void>;
}

export const GUARD_WINDOW_TOKENS = REDACTION_LIMITS.guardWindowTokens;
export const GUARD_WINDOW_OVERLAP = REDACTION_LIMITS.guardWindowOverlapTokens;
/** `<s>` and `</s>` occupy two of the model's 512 positions. */
export const GUARD_WINDOW_CONTENT = GUARD_WINDOW_TOKENS - 2;
const GUARD_RULE_ID = 'astrlink-guard';
const RULE_KEYS: Readonly<Record<GuardEntityType, string>> = {
  NAME: 'astrlink-private-person',
  ADDRESS: 'astrlink-private-address',
  ACCOUNT: 'astrlink-account',
  SECRET: 'astrlink-common-secret',
  PHONE: 'astrlink-phone',
  EMAIL: 'astrlink-email',
  DATE: 'astrlink-private-date',
  BANK_CARD: 'astrlink-payment-card',
  IP: 'astrlink-ip-address',
  URL: 'astrlink-url',
};

type OrtNamespace = typeof ort;

let ortEnvironment: Promise<OrtNamespace> | undefined;

function configureWasmDir(ortInstance: OrtNamespace, explicitWasmDir?: string): void {
  const dir = explicitWasmDir?.trim() || process.env['MG_ORT_WASM_DIR']?.trim();
  if (!dir) return;
  ortInstance.env.wasm.wasmPaths = {
    wasm: join(dir, 'ort-wasm-simd-threaded.wasm'),
    mjs: join(dir, 'ort-wasm-simd-threaded.mjs'),
  };
}

async function getOrt(wasmDir?: string, numThreads?: number): Promise<OrtNamespace> {
  const threads = numThreads ?? resolveGuardWasmThreads(process.env, availableParallelism());
  if (ortEnvironment !== undefined) {
    const resolved = await ortEnvironment;
    resolved.env.wasm.numThreads = threads;
    configureWasmDir(resolved, wasmDir);
    return resolved;
  }
  const pending = Promise.resolve().then(() => {
    ort.env.wasm.numThreads = threads;
    ort.env.wasm.proxy = false;
    configureWasmDir(ort, wasmDir);
    return ort;
  });
  ortEnvironment = pending;
  try {
    return await pending;
  } catch (error) {
    if (ortEnvironment === pending) ortEnvironment = undefined;
    throw error;
  }
}

/** Window content-token ranges for one inference pass, with a 128-token overlap. */
export function buildGuardWindows(tokenCount: number): Array<[number, number]> {
  if (tokenCount <= 0) return [];
  const windows: Array<[number, number]> = [];
  let start = 0;
  for (;;) {
    const end = Math.min(start + GUARD_WINDOW_CONTENT, tokenCount);
    windows.push([start, end]);
    if (end >= tokenCount) break;
    start = end - GUARD_WINDOW_OVERLAP;
  }
  return windows;
}

function softmaxAt(logits: Float32Array, offset: number): { labelId: number; score: number } {
  let max = Number.NEGATIVE_INFINITY;
  let labelId = 0;
  for (let index = 0; index < GUARD_LABEL_COUNT; index += 1) {
    const value = logits[offset + index] ?? Number.NEGATIVE_INFINITY;
    if (value > max) {
      max = value;
      labelId = index;
    }
  }
  let sum = 0;
  for (let index = 0; index < GUARD_LABEL_COUNT; index += 1) {
    const value = logits[offset + index];
    if (value !== undefined && Number.isFinite(value)) sum += Math.exp(value - max);
  }
  const score = sum > 0 && Number.isFinite(sum) ? 1 / sum : 0;
  return { labelId, score };
}

function normalizeThreshold(threshold: number): number {
  if (!Number.isFinite(threshold)) return 0.8;
  return Math.min(1, Math.max(0, threshold));
}

class GuardModelImpl implements GuardModel {
  private readonly session: Ort.InferenceSession;
  private readonly tokenizer: GuardTokenizer;
  private readonly ort: OrtNamespace;
  private pending: Promise<void> = Promise.resolve();
  private released = false;

  constructor(session: Ort.InferenceSession, tokenizer: GuardTokenizer, ort: OrtNamespace) {
    this.session = session;
    this.tokenizer = tokenizer;
    this.ort = ort;
  }

  detect(text: string, threshold: number): Promise<GuardDetectedSpan[]> {
    if (this.released) return Promise.reject(new Error('AstrLink Guard model has been released'));
    const run = this.pending.then(() => this.detectNow(text, normalizeThreshold(threshold)));
    this.pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    await this.pending;
    await this.session.release();
  }

  private async detectNow(text: string, threshold: number): Promise<GuardDetectedSpan[]> {
    if (text.length === 0) return [];
    const tokens = this.tokenizer.tokenize(text);
    if (tokens.length === 0) return [];

    const spans: GuardSpan[] = [];
    for (const [start, end] of buildGuardWindows(tokens.length)) {
      const window = tokens.slice(start, end);
      spans.push(...(await this.inferWindow(window, text, threshold)));
    }
    const resolved = resolveGuardSpans(spans);
    return resolved.map((span, index) => ({
      start: span.start,
      end: span.end,
      type: span.type,
      value: text.slice(span.start, span.end),
      ruleId: GUARD_RULE_ID,
      ruleKey: RULE_KEYS[span.type],
      sortOrder: index,
    }));
  }

  private async inferWindow(
    window: readonly GuardTokenizerToken[],
    text: string,
    threshold: number,
  ): Promise<GuardSpan[]> {
    const length = window.length + 2;
    const ids = new BigInt64Array(length);
    const attention = new BigInt64Array(length);
    const tokenTypes = new BigInt64Array(length);
    ids[0] = 0n;
    ids[length - 1] = 2n;
    attention.fill(1n);
    tokenTypes.fill(0n);
    for (let index = 0; index < window.length; index += 1) {
      ids[index + 1] = BigInt(window[index]!.id);
    }

    const outputs = await this.session.run({
      input_ids: new this.ort.Tensor('int64', ids, [1, length]),
      attention_mask: new this.ort.Tensor('int64', attention, [1, length]),
      token_type_ids: new this.ort.Tensor('int64', tokenTypes, [1, length]),
    });
    const predictions: GuardPrediction[] = [];
    try {
      const logits = outputs['logits'];
      if (logits === undefined) throw new Error('AstrLink Guard model returned no logits');
      const dims = logits.dims;
      if (dims.length !== 3 || dims[1] !== length || dims[2] !== GUARD_LABEL_COUNT) {
        throw new Error(`Unexpected AstrLink Guard logits shape: ${dims.join('x')}`);
      }
      const data = logits.data;
      if (!(data instanceof Float32Array)) {
        throw new Error('AstrLink Guard logits are not float32');
      }
      for (let index = 0; index < window.length; index += 1) {
        const token = window[index]!;
        const offset = (index + 1) * GUARD_LABEL_COUNT;
        const prediction = softmaxAt(data, offset);
        predictions.push({
          labelId: prediction.labelId,
          score: prediction.score,
          start: token.start,
          end: token.end,
        });
      }
    } finally {
      for (const value of Object.values(outputs)) value.dispose();
    }
    return decodeGuardSpans(predictions, threshold, text);
  }
}

/**
 * Load the AstrLink Guard INT8 model from memory buffers.
 *
 * Rejects on malformed tokenizer JSON, empty/ corrupt model bytes, or an ONNX Runtime session
 * creation failure. A later call after a rejection is safe: only the process-wide ORT environment
 * is reused.
 */
export async function loadModel(
  files: GuardModelBuffers,
  options?: Pick<GuardLoadOptions, 'wasmDir' | 'numThreads'>,
): Promise<GuardModel> {
  if (files.tokenizer.length === 0) throw new Error('AstrLink Guard tokenizer buffer is empty');
  if (files.model.length === 0) throw new Error('AstrLink Guard model buffer is empty');
  if (files.data.length === 0) throw new Error('AstrLink Guard external data buffer is empty');

  let tokenizer: GuardTokenizer;
  try {
    tokenizer = GuardTokenizer.fromJson(JSON.parse(new TextDecoder().decode(files.tokenizer)));
  } catch (error) {
    throw new Error('Failed to parse AstrLink Guard tokenizer', { cause: error });
  }

  const ort = await getOrt(options?.wasmDir, options?.numThreads);
  const createSession = (): Promise<Ort.InferenceSession> =>
    ort.InferenceSession.create(files.model, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      externalData: [{ path: 'model_int8.onnx_data', data: files.data }],
    });
  let session: Ort.InferenceSession;
  try {
    session = await createSession();
  } catch (error) {
    if ((ort.env.wasm.numThreads ?? 1) > 1) {
      // Restricted runtimes may block WASM pthread workers; fall back to single-threaded WASM.
      ort.env.wasm.numThreads = 1;
      try {
        session = await createSession();
      } catch (fallbackError) {
        throw new Error('Failed to create AstrLink Guard ONNX session', { cause: fallbackError });
      }
    } else {
      throw new Error('Failed to create AstrLink Guard ONNX session', { cause: error });
    }
  }
  return new GuardModelImpl(session, tokenizer, ort);
}

export type GuardTask =
  | { operation: 'load'; files: GuardModelBuffers; wasmDir?: string; numThreads?: number }
  | { operation: 'detect'; text: string; threshold: number }
  | { operation: 'release' };

let model: GuardModel | undefined;
serveTasks<GuardTask, GuardDetectedSpan[]>(async (task) => {
  if (task.operation === 'load') {
    model = await loadModel(task.files, {
      ...(task.wasmDir ? { wasmDir: task.wasmDir } : {}),
      ...(task.numThreads !== undefined ? { numThreads: task.numThreads } : {}),
    });
    return [];
  }
  if (!model) throw new Error('Guard model is unavailable');
  if (task.operation === 'detect') return model.detect(task.text, task.threshold);
  await model.release();
  model = undefined;
  return [];
});
