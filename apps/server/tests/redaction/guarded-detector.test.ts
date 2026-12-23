import { describe, expect, it } from 'bun:test';
import { GuardedRedactionDetector } from '../../src/redaction/guarded-detector';
import { RegexDetector } from '../../src/redaction/regex-detector';
import type { RedactionRule } from '../../src/redaction/rules';
import type { DetectedSpan, RedactionDetector } from '../../src/redaction/types';

const NOW_ISO = '2026-12-11T00:00:00.000Z';

function rule(overrides: Partial<RedactionRule>): RedactionRule {
  return {
    id: 'rule-1',
    key: 'phone',
    name: 'Phone',
    description: '',
    category: 'cn_privacy',
    placeholderType: 'PHONE',
    pattern: '(1[3-9]\\d{9})',
    flags: 'g',
    validator: 'none',
    captureGroup: 1,
    enabled: true,
    builtIn: true,
    sortOrder: 10,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function span(text: string, needle: string, type: DetectedSpan['type']): DetectedSpan | undefined {
  const start = text.indexOf(needle);
  if (start === -1) return undefined;
  return {
    start,
    end: start + needle.length,
    type,
    value: needle,
    ruleId: `guard-${type}`,
    ruleKey: `astrlink:${type}`,
    sortOrder: 1000,
  };
}

class NameGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  detect(text: string): Promise<DetectedSpan[]> {
    return Promise.resolve(
      [span(text, '张伟', 'NAME'), span(text, '北京市朝阳区建国路88号', 'ADDRESS')].filter(
        (entry): entry is DetectedSpan => entry !== undefined,
      ),
    );
  }
}

class ThrowingGuardDetector implements RedactionDetector {
  readonly id = 'astrlink-guard';
  detect(): Promise<DetectedSpan[]> {
    return Promise.reject(new Error('onnx session crashed'));
  }
}

describe('guarded redaction detector', () => {
  it('keeps the regex fast path synchronous when no model is installed', () => {
    const detector = new GuardedRedactionDetector({
      regex: new RegexDetector([rule({})]),
      guard: () => undefined,
    });

    const spans = detector.detect('call 13800138000 now');

    expect(Array.isArray(spans)).toBe(true);
    expect(spans as DetectedSpan[]).toHaveLength(1);
    expect((spans as DetectedSpan[])[0]?.type).toBe('PHONE');
  });

  it('unions model spans with regex spans when the model is ready', async () => {
    const detector = new GuardedRedactionDetector({
      regex: new RegexDetector([rule({})]),
      guard: () => new NameGuardDetector(),
    });

    const spans = await detector.detect('张伟 住在北京市朝阳区建国路88号，电话 13800138000');

    expect(spans.map((entry) => entry.type).sort()).toEqual(['ADDRESS', 'NAME', 'PHONE']);
    expect(spans.filter((entry) => entry.ruleKey.startsWith('astrlink:'))).toHaveLength(2);
  });

  it('degrades to regex-only spans when inference throws', async () => {
    const errors: unknown[] = [];
    const detector = new GuardedRedactionDetector({
      regex: new RegexDetector([rule({})]),
      guard: () => new ThrowingGuardDetector(),
      onGuardError: (error) => errors.push(error),
    });

    const spans = await detector.detect('张伟 电话 13800138000');

    expect(spans).toHaveLength(1);
    expect(spans[0]?.type).toBe('PHONE');
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('onnx session crashed');
  });

  it('does not mask contextual spans the regex rules cannot see when the model is absent', () => {
    const detector = new GuardedRedactionDetector({
      regex: new RegexDetector([rule({})]),
      guard: () => undefined,
    });

    expect(detector.detect('张伟 住在北京市朝阳区建国路88号')).toHaveLength(0);
  });

  it('never loads the model for empty or whitespace-only fields', () => {
    let guardReads = 0;
    const detector = new GuardedRedactionDetector({
      regex: new RegexDetector([rule({})]),
      guard: () => {
        guardReads += 1;
        return new NameGuardDetector();
      },
    });

    expect(detector.detect('')).toEqual([]);
    expect(detector.detect('   \n\t  ')).toEqual([]);
    expect(guardReads).toBe(0);
  });

  it('skips the model synchronously when regex spans already cover all non-whitespace text', () => {
    let guardReads = 0;
    const detector = new GuardedRedactionDetector({
      regex: new RegexDetector([rule({})]),
      guard: () => {
        guardReads += 1;
        return new NameGuardDetector();
      },
    });

    const single = detector.detect('13800138000');
    expect(Array.isArray(single)).toBe(true);
    expect((single as DetectedSpan[]).map((entry) => entry.value)).toEqual(['13800138000']);

    const packed = detector.detect('  13800138000\n\n13900139000  ');
    expect(Array.isArray(packed)).toBe(true);
    expect((packed as DetectedSpan[]).map((entry) => entry.value)).toEqual([
      '13800138000',
      '13900139000',
    ]);
    expect(guardReads).toBe(0);
  });
});
