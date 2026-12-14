import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, type WriteStream } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import {
  ensureGuardModelDir,
  GUARD_MODEL_FILES,
  GuardModelError,
  guardModelFilePath,
  guardModelFileUrl,
  isGuardModelFileValid,
  type GuardModelFileSpec,
  writeGuardManifest,
} from './model-store';

export type GuardFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface GuardDownloadOptions {
  /** Data root; weights land under `<dataDir>/models/astrlink-guard/<revision>/`. */
  dataDir: string;
  /** Override for tests; defaults to the pinned int8 file set with trusted digests. */
  files?: readonly GuardModelFileSpec[];
  fetchImpl?: GuardFetch;
  signal?: AbortSignal;
  onProgress?: (receivedBytes: number, totalBytes: number) => void;
  /** Receives cleanup failures that must not mask the primary download error. */
  onError?: (error: unknown) => void;
}

function abortError(): Error {
  const error = new Error('AstrLink Guard download aborted');
  error.name = 'AbortError';
  return error;
}

async function fetchModelFile(
  url: string,
  fetchImpl: GuardFetch,
  signal: AbortSignal | undefined,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, signal ? { signal } : undefined);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw new GuardModelError('download', `Failed to reach the official model source: ${url}`, {
      cause: error,
    });
  }
  if (!response.ok) {
    throw new GuardModelError(
      'download',
      `Official model source returned HTTP ${response.status} for ${url}`,
    );
  }
  return response;
}

async function finishStream(stream: WriteStream): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  stream.once('error', reject);
  stream.end(resolve);
  await promise;
}

/**
 * Download the pinned int8 weights from the canonical Hugging Face revision into the data
 * directory, verifying every file against the trusted SHA-256 digests before it is moved into
 * place. Already-verified files (for example those placed manually) are reused, so this both
 * repairs partial installs and completes operator-provided ones. The install is only "complete"
 * once the manifest is written, so interrupted runs never become loadable.
 */
export async function downloadGuardModel(options: GuardDownloadOptions): Promise<void> {
  const files = options.files ?? GUARD_MODEL_FILES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = options.signal;
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let receivedBytes = 0;
  const report = () => options.onProgress?.(receivedBytes, totalBytes);

  await ensureGuardModelDir(options.dataDir);
  report();

  for (const file of files) {
    if (signal?.aborted) throw abortError();
    if (await isGuardModelFileValid(options.dataDir, file)) {
      receivedBytes += file.size;
      report();
      continue;
    }

    const url = guardModelFileUrl(file.name);
    const response = await fetchModelFile(url, fetchImpl, signal);
    if (!response.body) {
      throw new GuardModelError(
        'download',
        `Official model source returned no body for ${file.name}`,
      );
    }

    const targetPath = guardModelFilePath(options.dataDir, file.name);
    const partialPath = `${targetPath}.partial`;
    const hash = createHash('sha256');
    const stream = createWriteStream(partialPath);
    try {
      for await (const chunk of response.body) {
        if (signal?.aborted) throw abortError();
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        hash.update(bytes);
        receivedBytes += bytes.byteLength;
        if (!stream.write(bytes)) await once(stream, 'drain');
        report();
      }
      await finishStream(stream);

      const digest = hash.digest('hex');
      const info = await stat(partialPath);
      if (digest !== file.sha256 || info.size !== file.size) {
        throw new GuardModelError(
          'verification',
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
      if (error instanceof GuardModelError) throw error;
      if (signal?.aborted) throw abortError();
      throw new GuardModelError('download', `Failed to download ${file.name}`, { cause: error });
    }
  }

  await writeGuardManifest(options.dataDir, files);
}
