import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import {
  deleteGuardModel,
  ensureGuardModelDir,
  GuardModelError,
  guardModelFilePath,
  GUARD_MODEL_REVISION,
  guardModelFileUrl,
  installGuardModel,
  isGuardModelInstalled,
  readGuardModelFiles,
  type GuardModelFileSpec,
} from '../../../src/redaction/astrlink-guard/model-store';

const temporaryDirs: string[] = [];

async function makeDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'mg-guard-install-'));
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

async function placeFiles(
  dataDir: string,
  contents: Record<string, Uint8Array>,
  skip?: string,
): Promise<void> {
  await ensureGuardModelDir(dataDir);
  await Promise.all(
    Object.entries(contents)
      .filter(([name]) => name !== skip)
      .map(([name, bytes]) => writeFile(guardModelFilePath(dataDir, name), bytes)),
  );
}

describe('AstrLink Guard manual installation', () => {
  it('advertises canonical official links for the pinned revision', () => {
    expect(guardModelFileUrl('tokenizer.json')).toBe(
      `https://huggingface.co/QuantumNous/astrlink-guard/resolve/${GUARD_MODEL_REVISION}/int8/tokenizer.json`,
    );
  });

  it('verifies the three placed files and publishes the manifest last', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await placeFiles(dataDir, contents);
    expect(isGuardModelInstalled(dataDir, files)).toBe(false);

    await installGuardModel(dataDir, files);

    expect(isGuardModelInstalled(dataDir, files)).toBe(true);
    const buffers = await readGuardModelFiles(dataDir, files);
    expect([...buffers.tokenizer]).toEqual([1, 2, 3, 4]);
    expect([...buffers.model]).toEqual([5, 6, 7]);
    expect([...buffers.data]).toEqual([8, 9]);
  });

  it('rejects a missing file without publishing an install', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await placeFiles(dataDir, contents, 'model_int8.onnx');

    const error = await installGuardModel(dataDir, files).then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(GuardModelError);
    expect((error as GuardModelError).kind).toBe('verification');
    expect(isGuardModelInstalled(dataDir, files)).toBe(false);
  });

  it('rejects same-size tampering and drops any stale manifest', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await placeFiles(dataDir, contents);
    await installGuardModel(dataDir, files);

    const tampered = Uint8Array.from(contents['model_int8.onnx'] ?? []);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await writeFile(guardModelFilePath(dataDir, 'model_int8.onnx'), tampered);

    const error = await installGuardModel(dataDir, files).then(
      () => null,
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(GuardModelError);
    expect((error as GuardModelError).kind).toBe('verification');
    expect(isGuardModelInstalled(dataDir, files)).toBe(false);
  });

  it('rejects same-size disk tampering when reading files for inference', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await placeFiles(dataDir, contents);
    await installGuardModel(dataDir, files);

    const tampered = Uint8Array.from(contents['tokenizer.json'] ?? []);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await writeFile(guardModelFilePath(dataDir, 'tokenizer.json'), tampered);

    const readError = await readGuardModelFiles(dataDir, files).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(readError).toBeInstanceOf(GuardModelError);
  });

  it('deletes the pinned revision artifacts', async () => {
    const dataDir = await makeDataDir();
    const { files, contents } = tinyModel();
    await placeFiles(dataDir, contents);
    await installGuardModel(dataDir, files);

    await deleteGuardModel(dataDir);

    expect(isGuardModelInstalled(dataDir, files)).toBe(false);
    const missing = await readGuardModelFiles(dataDir, files).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(missing).toBeInstanceOf(Error);
  });
});
