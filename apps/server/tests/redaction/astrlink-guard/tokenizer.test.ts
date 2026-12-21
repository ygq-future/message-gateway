import { describe, expect, it } from 'bun:test';
import { GuardTokenizer } from '../../../src/redaction/astrlink-guard/tokenizer';

const VOCAB: Array<[string, number]> = [
  ['<s>', 0],
  ['<pad>', 0],
  ['</s>', 0],
  ['<unk>', 0],
  ['▁', -1],
  ['▁hello', -2],
  ['hello', -3],
  ['▁world', -2],
  ['world', -4],
  ['▁12', -2],
  ['12', -2],
  ['34', -2],
  ['▁34', -2],
  ['▁a', -1],
  ['a', -2],
  ['b', -2],
  ['▁😀', -2],
  ['▁test', -2],
  ['test', -3],
];

function tokenizerJson(vocab: Array<[string, number]> = VOCAB): unknown {
  return {
    normalizer: null,
    pre_tokenizer: { type: 'Metaspace' },
    model: { type: 'Unigram', vocab, unk_id: 3 },
  };
}

describe('GuardTokenizer', () => {
  const tokenizer = GuardTokenizer.fromJson(tokenizerJson());

  it('tokenizes words with SentencePiece metaspace pieces and UTF-16 offsets', () => {
    expect(tokenizer.tokenize('hello world')).toEqual([
      { id: 5, text: '▁hello', start: 0, end: 5 },
      { id: 7, text: '▁world', start: 6, end: 11 },
    ]);
  });

  it('keeps a whitespace piece only when it follows a digit', () => {
    expect(tokenizer.tokenize('hello 12 34')).toEqual([
      { id: 5, text: '▁hello', start: 0, end: 5 },
      { id: 9, text: '▁12', start: 6, end: 8 },
      { id: 4, text: '▁', start: 8, end: 9 },
      { id: 12, text: '▁34', start: 9, end: 11 },
    ]);
  });

  it('removes leading whitespace and keeps original offsets', () => {
    expect(tokenizer.tokenize(' hello')).toEqual([{ id: 5, text: '▁hello', start: 1, end: 6 }]);
  });

  it('maps astral code points back to UTF-16 offsets', () => {
    expect(tokenizer.tokenize('😀 hello')).toEqual([
      { id: 16, text: '▁😀', start: 0, end: 2 },
      { id: 5, text: '▁hello', start: 3, end: 8 },
    ]);
  });

  it('uses the Unigram Viterbi path across a metaspace boundary', () => {
    expect(tokenizer.tokenize('helloworld')).toEqual([
      { id: 5, text: '▁hello', start: 0, end: 5 },
      { id: 8, text: 'world', start: 5, end: 10 },
    ]);
  });

  it('emits <unk> for characters missing from the vocabulary', () => {
    const tokens = tokenizer.tokenize('x');
    expect(tokens.map((token) => token.id)).toEqual([4, 3]);
    expect(tokens.map((token) => [token.start, token.end])).toEqual([
      [0, 1],
      [0, 1],
    ]);
  });

  it('rejects unsupported or malformed tokenizer JSON', () => {
    expect(() => GuardTokenizer.fromJson({ model: { type: 'BPE', vocab: [] } })).toThrow(
      'Unsupported tokenizer model type',
    );
    expect(() => GuardTokenizer.fromJson({ model: { type: 'Unigram', vocab: [] } })).toThrow(
      'empty vocabulary',
    );
    expect(() =>
      GuardTokenizer.fromJson({
        normalizer: { type: 'BertNormalizer' },
        model: { type: 'Unigram', vocab: [['a', 0]], unk_id: 0 },
      }),
    ).toThrow('Unsupported tokenizer normalizer type');
  });
});
