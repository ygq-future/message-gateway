/**
 * Pure-TypeScript XLM-R SentencePiece Unigram tokenizer.
 *
 * The AstrLink Guard model ships a Hugging Face `tokenizer.json` whose normalizer is a
 * SentencePiece `precompiled_charsmap` (nmt_nfkc) and whose pre-tokenizer is a
 * `Split`/`Split`/`Metaspace` sequence. This module decodes the charsmap's Darts trie directly so
 * normalization and offsets match the model without pulling in a native tokenizer or WASM
 * tokenizer runtime.
 *
 * Offsets returned by {@link GuardTokenizer.tokenize} are UTF-16 indices into the original input
 * string, ready to slice with `String.prototype.slice`.
 */

export interface GuardTokenizerToken {
  id: number;
  start: number;
  end: number;
  text: string;
}

interface TokenizerModelJson {
  type?: unknown;
  vocab?: unknown;
  unk_id?: unknown;
}

interface TokenizerJson {
  model?: unknown;
  normalizer?: unknown;
  pre_tokenizer?: unknown;
}

interface CodePoint {
  char: string;
  byteStart: number;
  byteEnd: number;
  utf16Start: number;
}

interface BackPointer {
  previous: number;
  id: number;
  text: string;
  unknown: boolean;
}

interface NormalizedText {
  text: string;
  /** Original UTF-16 start for each normalized UTF-16 code unit. */
  starts: Int32Array;
  /** Original UTF-16 end for each normalized UTF-16 code unit. */
  ends: Int32Array;
}

const DEFAULT_UNK_ID = 3;
const UNKNOWN_PENALTY = 10;
const WHITESPACE = /\s/u;
const REMOVED_WHITESPACE = /(?<![0-9\s])\s+|^\s+/gu;
const METASPACE = '\u2581';
const decoder = new TextDecoder();

function utf8Length(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  if (codePoint < 0x10000) return 3;
  return 4;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function findPrecompiledCharsmap(normalizer: unknown): string | null {
  if (normalizer === null || normalizer === undefined) return null;
  if (!isObject(normalizer)) throw new Error('Unsupported tokenizer normalizer');
  if (normalizer['type'] === 'Precompiled') {
    const charsmap = normalizer['precompiled_charsmap'];
    if (typeof charsmap !== 'string') {
      throw new Error('Precompiled normalizer is missing its precompiled_charsmap');
    }
    return charsmap;
  }
  if (normalizer['type'] === 'Sequence') {
    const nested = normalizer['normalizers'];
    if (!Array.isArray(nested)) throw new Error('Sequence normalizer is missing normalizers');
    for (const item of nested) {
      const found = findPrecompiledCharsmap(item);
      if (found !== null) return found;
    }
    return null;
  }
  throw new Error(`Unsupported tokenizer normalizer type: ${String(normalizer['type'])}`);
}

class PrecompiledNormalizer {
  private readonly trie: Uint32Array;
  private readonly normalizedBlob: Uint8Array;

  constructor(base64: string) {
    const blob = Uint8Array.from(Buffer.from(base64, 'base64'));
    if (blob.length < 8) throw new Error('precompiled_charsmap is too short');
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    const trieBytes = view.getUint32(0, true);
    if (trieBytes === 0 || trieBytes % 4 !== 0 || 4 + trieBytes >= blob.length) {
      throw new Error('precompiled_charsmap has an invalid trie size');
    }
    this.trie = new Uint32Array(trieBytes / 4);
    for (let index = 0; index < this.trie.length; index += 1) {
      this.trie[index] = view.getUint32(4 + index * 4, true);
    }
    this.normalizedBlob = blob.subarray(4 + trieBytes);
  }

  normalize(text: string): NormalizedText {
    const bytes = Buffer.from(text, 'utf8');
    const codePoints: CodePoint[] = [];
    let byteCursor = 0;
    let utf16Cursor = 0;
    for (const char of text) {
      const byteLength = utf8Length(char.codePointAt(0) ?? 0xfffd);
      codePoints.push({
        char,
        byteStart: byteCursor,
        byteEnd: byteCursor + byteLength,
        utf16Start: utf16Cursor,
      });
      byteCursor += byteLength;
      utf16Cursor += char.length;
    }

    let normalized = '';
    const starts: number[] = [];
    const ends: number[] = [];
    const append = (value: string, start: number, end: number): void => {
      normalized += value;
      for (let index = 0; index < value.length; index += 1) {
        starts.push(start);
        ends.push(end);
      }
    };

    let byteIndex = 0;
    let codePointIndex = 0;
    while (byteIndex < bytes.length) {
      const codePoint = codePoints[codePointIndex];
      if (codePoint === undefined || codePoint.byteStart !== byteIndex) {
        throw new Error('precompiled_charsmap normalizer lost UTF-8 alignment');
      }
      const match = this.longestPrefix(bytes, byteIndex);
      if (match.length === 0) {
        append(codePoint.char, codePoint.utf16Start, codePoint.utf16Start + codePoint.char.length);
        byteIndex = codePoint.byteEnd;
        codePointIndex += 1;
        continue;
      }

      const byteEnd = byteIndex + match.length;
      let endIndex = codePointIndex;
      while (endIndex < codePoints.length && codePoints[endIndex]!.byteEnd <= byteEnd) {
        endIndex += 1;
      }
      const first = codePoints[codePointIndex]!;
      const last = codePoints[endIndex - 1];
      if (last === undefined || last.byteEnd !== byteEnd) {
        throw new Error('precompiled_charsmap match is not on a code point boundary');
      }
      const replacement = this.replacement(match.value);
      append(replacement, first.utf16Start, last.utf16Start + last.char.length);
      byteIndex = byteEnd;
      codePointIndex = endIndex;
    }

    return {
      text: normalized,
      starts: Int32Array.from(starts),
      ends: Int32Array.from(ends),
    };
  }

  private longestPrefix(bytes: Uint8Array, start: number): { length: number; value: number } {
    let position = this.offset(this.trie[0] ?? 0);
    let length = 0;
    let value = 0;
    for (let index = start; index < bytes.length; index += 1) {
      const byte = bytes[index]!;
      position ^= byte;
      const unit = this.trie[position];
      if (unit === undefined || this.label(unit) !== byte) break;
      position ^= this.offset(unit);
      if (this.hasLeaf(unit)) {
        length = index + 1 - start;
        const leaf = this.trie[position];
        if (leaf === undefined) throw new Error('precompiled_charsmap has a dangling leaf');
        value = this.value(leaf);
      }
    }
    return { length, value };
  }

  private replacement(offset: number): string {
    if (offset >= this.normalizedBlob.length) {
      throw new Error('precompiled_charsmap replacement offset is out of range');
    }
    let end = offset;
    while (end < this.normalizedBlob.length && this.normalizedBlob[end] !== 0) end += 1;
    return decoder.decode(this.normalizedBlob.subarray(offset, end));
  }

  private label(unit: number): number {
    return unit & 0x800000ff;
  }

  private hasLeaf(unit: number): boolean {
    return ((unit >>> 8) & 1) === 1;
  }

  private value(unit: number): number {
    return unit & 0x7fffffff;
  }

  private offset(unit: number): number {
    return (unit >>> 10) << ((unit & (1 << 9)) >>> 6);
  }
}

function splitRemoved(text: string): Array<[number, number]> {
  const pieces: Array<[number, number]> = [];
  let cursor = 0;
  for (const match of text.matchAll(REMOVED_WHITESPACE)) {
    const index = match.index;
    if (index > cursor) pieces.push([cursor, index]);
    cursor = index + match[0].length;
  }
  if (cursor < text.length) pieces.push([cursor, text.length]);
  return pieces;
}

function splitIsolatedWhitespace(
  text: string,
  start: number,
  end: number,
): Array<[number, number]> {
  const pieces: Array<[number, number]> = [];
  let runStart = start;
  let index = start;
  while (index < end) {
    const codePoint = text.codePointAt(index) ?? 0xfffd;
    const char = String.fromCodePoint(codePoint);
    if (WHITESPACE.test(char)) {
      if (index > runStart) pieces.push([runStart, index]);
      pieces.push([index, index + char.length]);
      runStart = index + char.length;
    }
    index += char.length;
  }
  if (runStart < end) pieces.push([runStart, end]);
  return pieces;
}

/**
 * XLM-R (SentencePiece Unigram) tokenizer for AstrLink Guard.
 */
export class GuardTokenizer {
  private readonly scores: Float64Array;
  private readonly pieceToId: Map<string, number>;
  private readonly minScore: number;
  private readonly unkId: number;
  private readonly maxPieceCodePoints: number;
  private readonly normalizer: PrecompiledNormalizer | null;

  private constructor(
    vocab: readonly [string, number][],
    unkId: number,
    normalizer: PrecompiledNormalizer | null,
  ) {
    this.scores = Float64Array.from(vocab, ([, score]) => score);
    this.pieceToId = new Map();
    let minScore = Infinity;
    let maxPieceCodePoints = 0;
    for (let id = 0; id < vocab.length; id += 1) {
      const [piece, score] = vocab[id]!;
      this.pieceToId.set(piece, id);
      if (score < minScore) minScore = score;
      const codePoints = Array.from(piece).length;
      if (codePoints > maxPieceCodePoints) maxPieceCodePoints = codePoints;
    }
    if (!Number.isFinite(minScore)) throw new Error('Unigram vocabulary has no scores');
    this.minScore = minScore;
    this.unkId = unkId;
    this.maxPieceCodePoints = Math.max(1, maxPieceCodePoints);
    this.normalizer = normalizer;
  }

  static fromJson(raw: unknown): GuardTokenizer {
    if (!isObject(raw)) throw new Error('tokenizer.json must be an object');
    const json = raw as TokenizerJson;
    const model = json.model;
    if (!isObject(model)) throw new Error('tokenizer.json is missing its model');
    const modelJson = model as TokenizerModelJson;
    if (modelJson.type !== 'Unigram') {
      throw new Error(`Unsupported tokenizer model type: ${String(modelJson.type)}`);
    }
    if (!Array.isArray(modelJson.vocab) || modelJson.vocab.length === 0) {
      throw new Error('Unigram tokenizer has an empty vocabulary');
    }
    const vocab: Array<[string, number]> = [];
    for (const entry of modelJson.vocab) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'number') {
        throw new Error('Unigram vocabulary entries must be [piece, score]');
      }
      vocab.push([entry[0], entry[1]]);
    }
    const unkId = typeof modelJson.unk_id === 'number' ? modelJson.unk_id : DEFAULT_UNK_ID;
    if (!Number.isInteger(unkId) || unkId < 0 || unkId >= vocab.length) {
      throw new Error('Unigram tokenizer has an invalid unk_id');
    }
    const charsmap = findPrecompiledCharsmap(json.normalizer);
    return new GuardTokenizer(
      vocab,
      unkId,
      charsmap === null ? null : new PrecompiledNormalizer(charsmap),
    );
  }

  tokenize(text: string): GuardTokenizerToken[] {
    if (text.length === 0) return [];
    const normalized = this.normalizer?.normalize(text) ?? this.identity(text);
    const tokens: GuardTokenizerToken[] = [];
    for (const [pieceStart, pieceEnd] of splitRemoved(normalized.text)) {
      for (const [start, end] of splitIsolatedWhitespace(normalized.text, pieceStart, pieceEnd)) {
        this.tokenizeMetaspacePiece(normalized, start, end, tokens);
      }
    }
    return tokens;
  }

  private identity(text: string): NormalizedText {
    const starts = new Int32Array(text.length);
    const ends = new Int32Array(text.length);
    for (let index = 0; index < text.length; index += 1) {
      starts[index] = index;
      ends[index] = index + 1;
    }
    return { text, starts, ends };
  }

  private tokenizeMetaspacePiece(
    normalized: NormalizedText,
    start: number,
    end: number,
    output: GuardTokenizerToken[],
  ): void {
    let mapped = '';
    const starts: number[] = [];
    const ends: number[] = [];
    for (let index = start; index < end; index += 1) {
      const char = normalized.text[index]!;
      const replacement = char === ' ' ? METASPACE : char;
      mapped += replacement;
      for (let unit = 0; unit < replacement.length; unit += 1) {
        starts.push(normalized.starts[index]!);
        ends.push(normalized.ends[index]!);
      }
    }
    if (!mapped.startsWith(METASPACE)) {
      const firstStart = normalized.starts[start] ?? 0;
      const firstEnd = normalized.ends[start] ?? 0;
      mapped = METASPACE + mapped;
      starts.unshift(firstStart);
      ends.unshift(firstEnd);
    }

    let subStart = 0;
    for (let index = 1; index < mapped.length; index += 1) {
      if (mapped[index] !== METASPACE) continue;
      this.tokenizeSubPiece(mapped, starts, ends, subStart, index, output);
      subStart = index;
    }
    this.tokenizeSubPiece(mapped, starts, ends, subStart, mapped.length, output);
  }

  private tokenizeSubPiece(
    mapped: string,
    starts: readonly number[],
    ends: readonly number[],
    start: number,
    end: number,
    output: GuardTokenizerToken[],
  ): void {
    if (start >= end) return;
    const piece = mapped.slice(start, end);
    for (const token of this.unigram(piece)) {
      let originalStart = Number.POSITIVE_INFINITY;
      let originalEnd = Number.NEGATIVE_INFINITY;
      for (let index = token.start; index < token.end; index += 1) {
        const sourceStart = starts[start + index];
        const sourceEnd = ends[start + index];
        if (sourceStart === undefined || sourceEnd === undefined) continue;
        if (sourceStart < originalStart) originalStart = sourceStart;
        if (sourceEnd > originalEnd) originalEnd = sourceEnd;
      }
      if (!Number.isFinite(originalStart) || !Number.isFinite(originalEnd)) continue;
      output.push({
        id: token.id,
        start: originalStart,
        end: originalEnd,
        text: token.text,
      });
    }
  }

  private unigram(piece: string): Array<{ id: number; text: string; start: number; end: number }> {
    const chars: string[] = [];
    const offsets: number[] = [];
    let offset = 0;
    for (const char of piece) {
      chars.push(char);
      offsets.push(offset);
      offset += char.length;
    }
    const count = chars.length;
    if (count === 0) return [];
    offsets.push(piece.length);

    const best = new Float64Array(count + 1);
    best.fill(Number.NEGATIVE_INFINITY);
    best[0] = 0;
    const back: Array<BackPointer | undefined> = new Array<BackPointer | undefined>(count + 1).fill(
      undefined,
    );
    const maxLength = Math.min(this.maxPieceCodePoints, count);

    for (let start = 0; start < count; start += 1) {
      const base = best[start]!;
      if (base === Number.NEGATIVE_INFINITY) continue;
      let candidate = '';
      let hasSingle = false;
      for (let length = 1; length <= maxLength && start + length <= count; length += 1) {
        candidate += chars[start + length - 1]!;
        const id = this.pieceToId.get(candidate);
        if (id === undefined) continue;
        if (length === 1) hasSingle = true;
        const score = base + this.scores[id]!;
        if (score > best[start + length]!) {
          best[start + length] = score;
          back[start + length] = { previous: start, id, text: candidate, unknown: false };
        }
      }
      if (!hasSingle) {
        const score = base + this.minScore - UNKNOWN_PENALTY;
        if (score > best[start + 1]!) {
          best[start + 1] = score;
          back[start + 1] = {
            previous: start,
            id: this.unkId,
            text: chars[start]!,
            unknown: true,
          };
        }
      }
    }

    const sequence: Array<BackPointer & { startCodePoint: number; endCodePoint: number }> = [];
    let cursor = count;
    while (cursor > 0) {
      const pointer = back[cursor];
      if (pointer === undefined) throw new Error('Unigram Viterbi failed to reach the end');
      sequence.push({ ...pointer, startCodePoint: pointer.previous, endCodePoint: cursor });
      cursor = pointer.previous;
    }
    sequence.reverse();

    const fused: Array<{
      id: number;
      text: string;
      startCodePoint: number;
      endCodePoint: number;
    }> = [];
    for (const token of sequence) {
      const last = fused[fused.length - 1];
      if (token.unknown && last !== undefined && last.id === this.unkId) {
        last.text += token.text;
        last.endCodePoint = token.endCodePoint;
      } else {
        fused.push({
          id: token.id,
          text: token.text,
          startCodePoint: token.startCodePoint,
          endCodePoint: token.endCodePoint,
        });
      }
    }
    return fused.map((token) => ({
      id: token.id,
      text: token.text,
      start: offsets[token.startCodePoint] ?? 0,
      end: offsets[token.endCodePoint] ?? piece.length,
    }));
  }
}
