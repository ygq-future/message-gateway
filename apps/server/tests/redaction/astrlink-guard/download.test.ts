import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import {
  downloadGuardModel,
  type GuardFetch,
} from '../../../src/redaction/astrlink-guard/download';
import {
  GuardModelError,
  guardModelDir,
  guardModelFilePath,
  guardModelFileUrl,
  GUARD_MODEL_REVISION,
  isGuardModelInstalled,
  readGuardModelFiles,
  type GuardModelFileSpec,
} from '../../../src/redaction/astrlink-guard/model-store';

const temporaryDirs: string[] = [];

async function makeDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mg-guard-download-'));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function tinyModel() {
  const contents: Record<string, Uint8Array> = {
    'tokenizer.json': new Uint8Array([1, 2, 3, 4]),
    'model_int8.onnx': new Uint8Array([5, 6, 7]),
    'model_int8.onnx_data': new Uint8Array([8, 9]),
  };
  const files: GuardModelFileSpec[] = Object.entries(contents).map(([name, bytes]) => ({
    name,
    size: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }));
  return { files, contents };
}

function serveFiles(contents: Record<string, Uint8Array>, calls: string[] = []): GuardFetch {
  return (url) => {
    calls.push(url);
    const name = url.slice(url.lastIndexOf('/') + 1);
    const bytes = contents[name];
    return Promise.resolve(
      bytes
        ? new Response(bytes as unknown as BodyInit)
        : new Response('not found', { status: 404 }),
    );
  };
}

describe('AstrLink Guard official download', () => {
  it('targets the canonical pinned Hugging Face links', () => {
    expect(guardModelFileUrl('tokenizer.json')).toBe(
      `https://huggingface.co/QuantumNous/astrlink-guard/resolve/${GUARD_MODEL_REVISION}/int8/tokenizer.json`,
    );
  });

  it('downloads every file, reports byte progress and installs the manifest last', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    const calls: string[] = [];
    const progress: number[] = [];

    await downloadGuardModel({
      dataDir,
      files,
      fetchImpl: serveFiles(contents, calls),
      onProgress: (received) => progress.push(received),
    });

    expect(calls).toEqual(files.map((file) => guardModelFileUrl(file.name)));
    expect(progress.at(-1)).toBe(9);
    expect(progress).toContain(4);
    expect(isGuardModelInstalled(dataDir, files)).toBe(true);
  });

  it('reuses verified files instead of downloading them again', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await downloadGuardModel({ dataDir, files, fetchImpl: serveFiles(contents) });

    const calls: string[] = [];
    await downloadGuardModel({ dataDir, files, fetchImpl: serveFiles(contents, calls) });

    expect(calls).toEqual([]);
  });

  it('rejects a digest mismatch and leaves no install or partial file behind', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    const tampered = { ...contents, 'model_int8.onnx': new Uint8Array([9, 9, 9]) };

    const error = await downloadGuardModel({
      dataDir,
      files,
      fetchImpl: serveFiles(tampered),
    }).then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(GuardModelError);
    expect((error as GuardModelError).kind).toBe('verification');
    expect(isGuardModelInstalled(dataDir, files)).toBe(false);
    expect(await readdir(guardModelDir(dataDir))).not.toContain('model_int8.onnx.partial');
  });

  it('aborts before touching the network when the signal is already aborted', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    const calls: string[] = [];
    const controller = new AbortController();
    controller.abort();

    const error = await downloadGuardModel({
      dataDir,
      files,
      fetchImpl: serveFiles(contents, calls),
      signal: controller.signal,
    }).then(
      () => null,
      (failure: unknown) => failure,
    );

    expect((error as Error).name).toBe('AbortError');
    expect(calls).toEqual([]);
    expect(await readdir(guardModelDir(dataDir))).toEqual([]);
  });

  it('rejects same-size disk tampering when reading files for inference', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await downloadGuardModel({ dataDir, files, fetchImpl: serveFiles(contents) });

    const tampered = Uint8Array.from(contents['tokenizer.json'] ?? []);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await writeFile(guardModelFilePath(dataDir, 'tokenizer.json'), tampered);

    const error = await readGuardModelFiles(dataDir, files).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(GuardModelError);
  });
});
