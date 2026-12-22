import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ensureOrtWasm,
  isOrtWasmInstalled,
  ortWasmDir,
  ortWasmFileUrl,
  type OrtWasmFileSpec,
} from '../../../src/redaction/astrlink-guard/ort-runtime';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'mg-ort-test-'));
  tempDirs.push(dir);
  return dir;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeFixtures(): { files: OrtWasmFileSpec[]; payloads: Record<string, Uint8Array> } {
  const wasm = new TextEncoder().encode('fake-wasm-binary-payload');
  const mjs = new TextEncoder().encode('export default function init() {}');
  return {
    files: [
      { name: 'ort-wasm-simd-threaded.wasm', size: wasm.byteLength, sha256: sha256(wasm) },
      { name: 'ort-wasm-simd-threaded.mjs', size: mjs.byteLength, sha256: sha256(mjs) },
    ],
    payloads: {
      [ortWasmFileUrl('ort-wasm-simd-threaded.wasm')]: wasm,
      [ortWasmFileUrl('ort-wasm-simd-threaded.mjs')]: mjs,
    },
  };
}

afterEach(() => {
  delete process.env['MG_ORT_WASM_DIR'];
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ensureOrtWasm', () => {
  it('downloads pinned files, verifies sha256, and reuses valid cached files', async () => {
    const dataDir = createTempDir();
    const { files, payloads } = makeFixtures();
    const requested: string[] = [];
    const fetchImpl = (url: string): Promise<Response> => {
      requested.push(url);
      const body = payloads[url];
      if (!body) return Promise.resolve(new Response('not found', { status: 404 }));
      return Promise.resolve(new Response(Buffer.from(body), { status: 200 }));
    };

    const resolved = await ensureOrtWasm({ dataDir, files, fetchImpl });
    expect(resolved).toBe(ortWasmDir(dataDir));
    expect(isOrtWasmInstalled(dataDir, files)).toBe(true);
    expect(requested).toEqual([
      ortWasmFileUrl('ort-wasm-simd-threaded.wasm'),
      ortWasmFileUrl('ort-wasm-simd-threaded.mjs'),
    ]);
    expect(readFileSync(path.join(ortWasmDir(dataDir), 'ort-wasm-simd-threaded.mjs'), 'utf8')).toBe(
      'export default function init() {}',
    );

    requested.length = 0;
    const cached = await ensureOrtWasm({ dataDir, files, fetchImpl });
    expect(cached).toBe(ortWasmDir(dataDir));
    expect(requested).toEqual([]);
  });

  it('rejects mismatched sha256 and cleans up partial files', async () => {
    const dataDir = createTempDir();
    const { files } = makeFixtures();
    const corrupt = Buffer.alloc(files[0]!.size, 0x42);

    let caught: unknown;
    try {
      await ensureOrtWasm({
        dataDir,
        files,
        fetchImpl: () => Promise.resolve(new Response(corrupt, { status: 200 })),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('SHA-256 verification failed');
    const dir = ortWasmDir(dataDir);
    expect(existsSync(path.join(dir, 'ort-wasm-simd-threaded.wasm'))).toBe(false);
    expect(existsSync(path.join(dir, 'ort-wasm-simd-threaded.wasm.partial'))).toBe(false);
  });

  it('honors MG_ORT_WASM_DIR without downloading', async () => {
    const dataDir = createTempDir();
    const overrideDir = createTempDir();
    process.env['MG_ORT_WASM_DIR'] = overrideDir;
    const { files } = makeFixtures();
    let called = false;

    const resolved = await ensureOrtWasm({
      dataDir,
      files,
      fetchImpl: () => {
        called = true;
        return Promise.resolve(new Response('unexpected', { status: 500 }));
      },
    });

    expect(resolved).toBe(overrideDir);
    expect(called).toBe(false);
  });
});
