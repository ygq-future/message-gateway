import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Pinned Hugging Face revision; weights are never bundled with the app. */
export const GUARD_MODEL_REVISION = '7216b6a3b897ef903d4b1ba367ae6fb95b0fa5e4';
export const GUARD_MODEL_REPO = 'QuantumNous/astrlink-guard';
export const GUARD_MODEL_VARIANT = 'int8';

export interface GuardModelFileSpec {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

/**
 * Trusted SHA-256 digests from the pinned revision's `int8/CHECKSUMS.json`. Downloads are rejected
 * unless every byte matches one of these digests.
 */
export const GUARD_MODEL_FILES: readonly GuardModelFileSpec[] = [
  {
    name: 'tokenizer.json',
    size: 1_502_881,
    sha256: '0cf3b235ef125658015a6c8026a5fe6f28088bf825101a990ec18a10200feef4',
  },
  {
    name: 'model_int8.onnx',
    size: 330_781,
    sha256: '0a070d3113615e33ba3b84d6bd486f663a377c04c4b056e7381732179f51832a',
  },
  {
    name: 'model_int8.onnx_data',
    size: 37_124_608,
    sha256: '0ba34216ceead01e0ae2dfd8e46d52b67e7aee80b04f722d9b758613a91c0067',
  },
];

export const GUARD_MODEL_TOTAL_BYTES = GUARD_MODEL_FILES.reduce((sum, file) => sum + file.size, 0);

const MANIFEST_NAME = 'manifest.json';

export interface GuardModelBuffers {
  readonly tokenizer: Uint8Array;
  readonly model: Uint8Array;
  readonly data: Uint8Array;
}

interface GuardManifest {
  readonly revision: string;
  readonly installedAt: string;
  readonly files: Record<string, { readonly sha256: string; readonly size: number }>;
}

export class GuardModelError extends Error {
  readonly kind: 'download' | 'verification' | 'storage';

  constructor(
    kind: 'download' | 'verification' | 'storage',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'GuardModelError';
    this.kind = kind;
  }
}

/** Absolute directory holding the pinned model revision (`<dataDir>/models/astrlink-guard/<rev>/`). */
export function guardModelDir(dataDir: string): string {
  return path.join(dataDir, 'models', 'astrlink-guard', GUARD_MODEL_REVISION);
}

export function guardModelFilePath(dataDir: string, fileName: string): string {
  return path.join(guardModelDir(dataDir), fileName);
}

/** Canonical pinned Hugging Face download link shown to the operator for manual placement. */
export function guardModelFileUrl(fileName: string): string {
  return `https://huggingface.co/${GUARD_MODEL_REPO}/resolve/${GUARD_MODEL_REVISION}/${GUARD_MODEL_VARIANT}/${fileName}`;
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Uint8Array);
  }
  return hash.digest('hex');
}

function readManifest(dataDir: string): GuardManifest | null {
  try {
    const raw = readFileSync(path.join(guardModelDir(dataDir), MANIFEST_NAME), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('revision' in parsed) ||
      !('files' in parsed)
    ) {
      return null;
    }
    const manifest = parsed as GuardManifest;
    if (manifest.revision !== GUARD_MODEL_REVISION) return null;
    if (
      typeof manifest.files !== 'object' ||
      manifest.files === null ||
      Array.isArray(manifest.files)
    ) {
      return null;
    }
    return manifest;
  } catch {
    return null;
  }
}

/**
 * Installed means: our manifest is present for the pinned revision, records the trusted digest for
 * each file, and every file's current size still matches. A missing manifest (partial or foreign
 * files) is not trusted, so a half-finished download never reaches the inference runtime.
 *
 * This is a cheap size/manifest check, not a content verification. `GuardManager` caches the
 * result at construction and after download/delete, so request paths never stat the model files;
 * `readGuardModelFiles` hashes the bytes immediately before inference.
 */
export function isGuardModelInstalled(
  dataDir: string,
  files: readonly GuardModelFileSpec[] = GUARD_MODEL_FILES,
): boolean {
  const manifest = readManifest(dataDir);
  if (!manifest) return false;
  for (const file of files) {
    const recorded = manifest.files[file.name];
    if (!recorded || recorded.sha256 !== file.sha256 || recorded.size !== file.size) return false;
    try {
      const info = statSync(guardModelFilePath(dataDir, file.name));
      if (!info.isFile() || info.size !== file.size) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Verify already-read buffers against the trusted digests before they reach ONNX. */
export function verifyGuardModelBuffers(
  buffers: GuardModelBuffers,
  files: readonly GuardModelFileSpec[] = GUARD_MODEL_FILES,
): void {
  const values = [buffers.tokenizer, buffers.model, buffers.data];
  files.forEach((file, index) => {
    const bytes = values[index];
    if (!bytes || bytes.byteLength !== file.size) {
      throw new GuardModelError(
        'verification',
        `Size verification failed for ${file.name} (expected ${file.size}, got ${bytes?.byteLength ?? 0})`,
      );
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== file.sha256) {
      throw new GuardModelError(
        'verification',
        `SHA-256 verification failed for ${file.name} (expected ${file.sha256}, got ${digest})`,
      );
    }
  });
}

/**
 * Read the installed files and verify their digests in memory. Same-size disk tampering is
 * rejected here, before any bytes reach the inference runtime.
 */
export async function readGuardModelFiles(
  dataDir: string,
  files: readonly GuardModelFileSpec[] = GUARD_MODEL_FILES,
): Promise<GuardModelBuffers> {
  const [tokenizerSpec, modelSpec, dataSpec] = files;
  if (!tokenizerSpec || !modelSpec || !dataSpec) {
    throw new GuardModelError('storage', 'AstrLink Guard model file manifest is incomplete');
  }
  const [tokenizer, model, data] = await Promise.all([
    readFile(guardModelFilePath(dataDir, tokenizerSpec.name)),
    readFile(guardModelFilePath(dataDir, modelSpec.name)),
    readFile(guardModelFilePath(dataDir, dataSpec.name)),
  ]);
  const buffers = { tokenizer, model, data };
  verifyGuardModelBuffers(buffers, files);
  return buffers;
}

/**
 * Drop the install manifest after an integrity failure, so the next process does not present the
 * corrupt files as installed and `download()` can repair them instead of loading them again.
 */
export function invalidateGuardModelInstall(dataDir: string): void {
  rmSync(path.join(guardModelDir(dataDir), MANIFEST_NAME), { force: true });
}

export async function writeGuardManifest(
  dataDir: string,
  files: readonly GuardModelFileSpec[],
  installedAt = new Date().toISOString(),
): Promise<void> {
  const manifest: GuardManifest = {
    revision: GUARD_MODEL_REVISION,
    installedAt,
    files: Object.fromEntries(
      files.map((file) => [file.name, { sha256: file.sha256, size: file.size }]),
    ),
  };
  const target = path.join(guardModelDir(dataDir), MANIFEST_NAME);
  const temporary = `${target}.partial`;
  await writeFile(temporary, JSON.stringify(manifest), 'utf8');
  await rm(target, { force: true });
  await rename(temporary, target);
}

export async function ensureGuardModelDir(dataDir: string): Promise<string> {
  const dir = guardModelDir(dataDir);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Synchronous variant for `installation()`, which must expose an existing placeholder directory. */
export function ensureGuardModelDirSync(dataDir: string): string {
  const dir = guardModelDir(dataDir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Remove every downloaded artifact for the pinned revision, including partial files. */
export async function deleteGuardModel(dataDir: string): Promise<void> {
  await rm(guardModelDir(dataDir), { recursive: true, force: true });
}

/** True when an already-downloaded file can be reused instead of re-fetched. */
export async function isGuardModelFileValid(
  dataDir: string,
  file: GuardModelFileSpec,
): Promise<boolean> {
  try {
    const info = await stat(guardModelFilePath(dataDir, file.name));
    if (!info.isFile() || info.size !== file.size) return false;
    return (await sha256File(guardModelFilePath(dataDir, file.name))) === file.sha256;
  } catch {
    return false;
  }
}

/**
 * Verify the three manually placed files against the pinned sizes/digests, then publish the
 * install manifest last. A failed verification drops any stale manifest so corrupt files never
 * present as installed on the next status check or process start.
 */
export async function installGuardModel(
  dataDir: string,
  files: readonly GuardModelFileSpec[] = GUARD_MODEL_FILES,
): Promise<void> {
  try {
    for (const file of files) {
      let info;
      try {
        info = await stat(guardModelFilePath(dataDir, file.name));
      } catch (error) {
        throw new GuardModelError('verification', `Missing ${file.name} for AstrLink Guard`, {
          cause: error,
        });
      }
      if (!info.isFile() || info.size !== file.size) {
        throw new GuardModelError(
          'verification',
          `Size verification failed for ${file.name} (expected ${file.size}, got ${info.size})`,
        );
      }
      const digest = await sha256File(guardModelFilePath(dataDir, file.name));
      if (digest !== file.sha256) {
        throw new GuardModelError(
          'verification',
          `SHA-256 verification failed for ${file.name} (expected ${file.sha256}, got ${digest})`,
        );
      }
    }
    await writeGuardManifest(dataDir, files);
  } catch (error) {
    invalidateGuardModelInstall(dataDir);
    throw error;
  }
}
