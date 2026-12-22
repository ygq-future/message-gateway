/**
 * On-demand ONNX Runtime WASM assets for AstrLink Guard.
 *
 * Neither Docker images nor standalone executables bundle `ort-wasm-simd-threaded.{wasm,mjs}`
 * (~14.2 MiB). Source checkouts use `onnxruntime-web/dist/` directly; packaged builds download
 * the pinned files into `<dataDir>/models/ort/<version>/` on demand and verify SHA-256 digests.
 */

import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { GuardFetch } from './download';

export const ORT_WASM_VERSION = '1.31.1';

export interface OrtWasmFileSpec {
  readonly name: 'ort-wasm-simd-threaded.wasm' | 'ort-wasm-simd-threaded.mjs';
  readonly size: number;
  readonly sha256: string;
}

/** Pinned digests matching `onnxruntime-web@1.31.1` `dist/`. */
export const ORT_WASM_FILES: readonly OrtWasmFileSpec[] = [
  {
    name: 'ort-wasm-simd-threaded.wasm',
    size: 14_848_852,
    sha256: '4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d',
  },
  {
    name: 'ort-wasm-simd-threaded.mjs',
    size: 24_738,
    sha256: '30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3',
  },
];

export function ortWasmDir(dataDir: string): string {
  return path.join(dataDir, 'models', 'ort', ORT_WASM_VERSION);
}

export function ortWasmFileUrl(fileName: OrtWasmFileSpec['name']): string {
  return `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_WASM_VERSION}/dist/${fileName}`;
}

function hasCompleteOrtWasmFiles(dir: string, files: readonly OrtWasmFileSpec[]): boolean {
  for (const file of files) {
    const filePath = path.join(dir, file.name);
    if (!existsSync(filePath)) return false;
    try {
      if (statSync(filePath).size !== file.size) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** True when the local source tree already provides ORT WASM files under `node_modules`. */
function hasSourceOrtWasm(): boolean {
  if (typeof Bun !== 'undefined' && Bun.isStandaloneExecutable) return false;
  if (import.meta.url.endsWith('.js')) return false;
  const candidate = path.resolve(import.meta.dir, '../../../node_modules/onnxruntime-web/dist');
  return hasCompleteOrtWasmFiles(candidate, ORT_WASM_FILES);
}

export function isOrtWasmInstalled(
  dataDir: string,
  files: readonly OrtWasmFileSpec[] = ORT_WASM_FILES,
): boolean {
  return hasCompleteOrtWasmFiles(ortWasmDir(dataDir), files);
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  const file = Bun.file(filePath);
  for await (const chunk of file.stream()) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

async function isOrtFileValid(dir: string, file: OrtWasmFileSpec): Promise<boolean> {
  const filePath = path.join(dir, file.name);
  if (!existsSync(filePath)) return false;
  try {
    if ((await stat(filePath)).size !== file.size) return false;
    return (await sha256File(filePath)) === file.sha256;
  } catch {
    return false;
  }
}

async function finishStream(stream: WriteStream): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  stream.once('error', reject);
  stream.end(resolve);
  await promise;
}

export interface EnsureOrtWasmOptions {
  dataDir: string;
  fetchImpl?: GuardFetch;
  signal?: AbortSignal;
  files?: readonly OrtWasmFileSpec[];
  onError?: (error: unknown) => void;
}

/**
 * Resolves a usable directory containing `ort-wasm-simd-threaded.{wasm,mjs}`, returning
 * `undefined` when source `node_modules` can be used directly. Packaged runtimes download and
 * SHA-256 verify missing files into `<dataDir>/models/ort/<version>/`.
 */
export async function ensureOrtWasm(options: EnsureOrtWasmOptions): Promise<string | undefined> {
  const explicitDir = process.env['MG_ORT_WASM_DIR']?.trim();
  if (explicitDir && explicitDir.length > 0) return explicitDir;

  const files = options.files ?? ORT_WASM_FILES;
  if (options.files === undefined && hasSourceOrtWasm()) return undefined;

  const targetDir = ortWasmDir(options.dataDir);
  await mkdir(targetDir, { recursive: true });

  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = options.signal;

  for (const file of files) {
    if (signal?.aborted) {
      const error = new Error('ONNX Runtime WASM download aborted');
      error.name = 'AbortError';
      throw error;
    }
    if (await isOrtFileValid(targetDir, file)) continue;

    const url = ortWasmFileUrl(file.name);
    const response = await fetchImpl(url, signal ? { signal } : undefined);
    if (!response.ok || !response.body) {
      throw new Error(
        `Failed to download ONNX Runtime asset ${file.name}: HTTP ${response.status}`,
      );
    }

    const targetPath = path.join(targetDir, file.name);
    const partialPath = `${targetPath}.partial`;
    const hash = createHash('sha256');
    const stream = createWriteStream(partialPath);
    try {
      for await (const chunk of response.body) {
        if (signal?.aborted) {
          const error = new Error('ONNX Runtime WASM download aborted');
          error.name = 'AbortError';
          throw error;
        }
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        hash.update(bytes);
        if (!stream.write(bytes)) await once(stream, 'drain');
      }
      await finishStream(stream);

      const digest = hash.digest('hex');
      const info = await stat(partialPath);
      if (digest !== file.sha256 || info.size !== file.size) {
        throw new Error(
          `SHA-256 verification failed for ${file.name} (expected ${file.sha256}, got ${digest})`,
        );
      }

      await rm(targetPath, { force: true });
      await rename(partialPath, targetPath);
    } catch (error) {
      stream.destroy();
      await rm(partialPath, { force: true }).catch((cleanupError) =>
        options.onError?.(cleanupError),
      );
      throw error;
    }
  }

  return targetDir;
}
