import { describe, expect, it } from 'bun:test';
import {
  GUARD_ENTITY_TYPES,
  decodeGuardSpans,
  resolveGuardSpans,
  type GuardEntityType,
  type GuardPrediction,
  type GuardSpan,
} from '../../../src/redaction/astrlink-guard/labels';

const B = {
  email: 1,
  phone: 3,
  account: 5,
  payment_card: 7,
  ip_address: 9,
  url: 11,
  common_secret: 13,
  private_address: 15,
  private_date: 17,
  private_person: 19,
} as const;
const I = {
  email: 2,
  phone: 4,
  account: 6,
  payment_card: 8,
  ip_address: 10,
  url: 12,
  common_secret: 14,
  private_address: 16,
  private_date: 18,
  private_person: 20,
} as const;

function prediction(labelId: number, start: number, end: number, score = 0.95): GuardPrediction {
  return { labelId, start, end, score };
}

describe('AstrLink Guard label decoding', () => {
  it('maps every BIO entity class to its placeholder type', () => {
    const expected: GuardEntityType[] = [
      'EMAIL',
      'PHONE',
      'ACCOUNT',
      'BANK_CARD',
      'IP',
      'URL',
      'SECRET',
      'ADDRESS',
      'DATE',
      'NAME',
    ];
    const decoded = expected.map((_, index) => {
      const kind = Object.keys(B)[index] as keyof typeof B;
      return decodeGuardSpans([prediction(B[kind], 0, 5)], 0.8, 'value')[0]?.type;
    });
    expect(decoded).toEqual(expected);
    expect(new Set(decoded)).toEqual(new Set(GUARD_ENTITY_TYPES));
  });

  it('merges I- tags across whitespace gaps but not across content gaps', () => {
    expect(
      decodeGuardSpans(
        [prediction(B.private_person, 0, 4), prediction(I.private_person, 5, 8)],
        0.8,
        'Jane Doe',
      ).map((span) => span.value),
    ).toEqual(['Jane Doe']);

    expect(
      decodeGuardSpans(
        [prediction(B.private_person, 0, 4), prediction(I.private_person, 5, 8)],
        0.8,
        'Jane,Doe',
      ).map((span) => span.value),
    ).toEqual(['Jane', 'Doe']);
  });

  it('treats an orphan I- tag as a new span', () => {
    expect(
      decodeGuardSpans([prediction(I.phone, 0, 11)], 0.8, '13800001380').map((span) => span.type),
    ).toEqual(['PHONE']);
  });

  it('drops spans below the confidence threshold using the weakest token score', () => {
    const predictions = [prediction(B.email, 0, 4, 0.99), prediction(I.email, 4, 8, 0.81)];
    expect(decodeGuardSpans(predictions, 0.8, 'a@b.test')).toHaveLength(1);
    expect(decodeGuardSpans(predictions, 0.85, 'a@b.test')).toHaveLength(0);
    expect(decodeGuardSpans([prediction(B.email, 0, 8, 0.79)], 0.8, 'a@b.test')).toHaveLength(0);
  });

  it('trims URL punctuation and keeps balanced brackets', () => {
    const text = 'see https://example.com/a?b=1。';
    const url = 'https://example.com/a?b=1';
    const start = text.indexOf(url);
    expect(
      decodeGuardSpans([prediction(B.url, start, start + url.length + 1)], 0.8, text)[0]?.value,
    ).toBe(url);

    const balanced = 'go https://example.com/a(b) now';
    const inner = 'https://example.com/a(b)';
    const innerStart = balanced.indexOf(inner);
    expect(
      decodeGuardSpans([prediction(B.url, innerStart, innerStart + inner.length)], 0.8, balanced)[0]
        ?.value,
    ).toBe(inner);
  });

  it('removes a port suffix from IP spans', () => {
    const text = 'server 10.0.3.17:8080 now';
    expect(decodeGuardSpans([prediction(B.ip_address, 7, 21)], 0.8, text)[0]?.value).toBe(
      '10.0.3.17',
    );
  });

  it('merges duplicate window spans and drops cross-type overlaps', () => {
    const duplicate = decodeGuardSpans(
      [prediction(B.email, 0, 8), prediction(B.email, 0, 8)],
      0.8,
      'a@b.test',
    );
    expect(duplicate).toHaveLength(1);

    const overlapping: GuardSpan[] = [
      { start: 0, end: 8, type: 'EMAIL', value: '', score: 0.9 },
      { start: 2, end: 10, type: 'URL', value: '', score: 0.9 },
    ];
    expect(resolveGuardSpans(overlapping).map((span) => span.type)).toEqual(['EMAIL']);
  });
});
