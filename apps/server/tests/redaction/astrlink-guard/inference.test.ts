import { describe, expect, it } from 'bun:test';
import { buildGuardWindows, loadModel } from '../../../src/redaction/astrlink-guard/inference';
import { importInference } from '../../../src/redaction/astrlink-guard/defaults';

async function expectRejection(promise: Promise<unknown>, expected: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(caught instanceof Error ? caught.message : String(caught)).toContain(expected);
}

function tinyTokenizer(): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      normalizer: null,
      model: {
        type: 'Unigram',
        vocab: [
          ['<unk>', 0],
          ['a', 0],
        ],
        unk_id: 0,
      },
    }),
  );
}

describe('AstrLink Guard windowing', () => {
  it('returns no windows for empty input', () => {
    expect(buildGuardWindows(0)).toEqual([]);
  });

  it('keeps short input in a single window', () => {
    expect(buildGuardWindows(1)).toEqual([[0, 1]]);
    expect(buildGuardWindows(510)).toEqual([[0, 510]]);
  });

  it('slides with a 128-token overlap and includes the tail', () => {
    expect(buildGuardWindows(511)).toEqual([
      [0, 510],
      [382, 511],
    ]);
    expect(buildGuardWindows(1000)).toEqual([
      [0, 510],
      [382, 892],
      [764, 1000],
    ]);
    const windows = buildGuardWindows(1000);
    expect(windows[1]![0]).toBe(windows[0]![1] - 128);
    expect(windows[2]![0]).toBe(windows[1]![1] - 128);
  });
});

describe('AstrLink Guard model loading', () => {
  it('reports tokenizer failures from the background model loader', async () => {
    const inference = await importInference();
    await expectRejection(
      inference.loadModel({
        tokenizer: new TextEncoder().encode('{}'),
        model: new Uint8Array([1]),
        data: new Uint8Array([1]),
      }),
      'Failed to parse AstrLink Guard tokenizer',
    );
  });

  it('rejects empty model buffers before touching ONNX Runtime', async () => {
    await expectRejection(
      loadModel({ tokenizer: new Uint8Array(), model: new Uint8Array(), data: new Uint8Array() }),
      'tokenizer buffer is empty',
    );
    await expectRejection(
      loadModel({ tokenizer: tinyTokenizer(), model: new Uint8Array(), data: new Uint8Array() }),
      'model buffer is empty',
    );
    await expectRejection(
      loadModel({ tokenizer: tinyTokenizer(), model: new Uint8Array([1]), data: new Uint8Array() }),
      'external data buffer is empty',
    );
  });

  it('rejects malformed tokenizer JSON', async () => {
    await expectRejection(
      loadModel({
        tokenizer: new TextEncoder().encode('{}'),
        model: new Uint8Array([1]),
        data: new Uint8Array([1]),
      }),
      'Failed to parse AstrLink Guard tokenizer',
    );
  });

  it('rejects a corrupt ONNX graph without leaving a half-loaded model', async () => {
    await expectRejection(
      loadModel({
        tokenizer: tinyTokenizer(),
        model: new Uint8Array([1, 2, 3, 4]),
        data: new Uint8Array([0]),
      }),
      'Failed to create AstrLink Guard ONNX session',
    );
    // Also exercises the multi-threaded session fallback path (`numThreads > 1` -> `1`).
    await expectRejection(
      loadModel(
        {
          tokenizer: tinyTokenizer(),
          model: new Uint8Array([1, 2, 3, 4]),
          data: new Uint8Array([0]),
        },
        { numThreads: 4 },
      ),
      'Failed to create AstrLink Guard ONNX session',
    );
  });
});
