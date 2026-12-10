import { describe, expect, it } from 'bun:test';
import { getByPath, parsePathSegments, renderTemplate } from '../index';

describe('@mg/shared expr (getByPath & template renderer)', () => {
  const sample = {
    event: {
      title: 'Bank Alert',
      sender: { name: 'ICBC', address: '95588' },
    },
    items: [
      { text: 'First item', tags: ['otp', 'sms'] },
      { text: 'Second item', count: 42 },
    ],
    matrix: [
      ['a0', 'a1'],
      ['b0', 'b1'],
    ],
    headers: {
      'x-request-id': 'req-123',
      'dot.key': 'dotted-value',
    },
    flag: true,
    zero: 0,
    empty: '',
    nullable: null,
  };

  it('reads nested dot paths, bracket indices, root arrays, and quoted property keys', () => {
    expect(getByPath(sample, 'event.sender.name')).toBe('ICBC');
    expect(getByPath(sample, 'items[0].text')).toBe('First item');
    expect(getByPath(sample, 'items[0].tags[1]')).toBe('sms');
    expect(getByPath(sample, 'matrix[1][0]')).toBe('b0');
    expect(getByPath(sample, "headers['x-request-id']")).toBe('req-123');
    expect(getByPath(sample, 'headers["dot.key"]')).toBe('dotted-value');
    expect(getByPath([{ id: 'root-0' }], '[0].id')).toBe('root-0');
    expect(getByPath(sample, 'zero')).toBe(0);
    expect(getByPath(sample, 'flag')).toBe(true);
    expect(getByPath(sample, 'empty')).toBe('');
  });

  it('returns undefined safely on missing paths, out-of-bounds indices, malformed syntax, and prototype keys', () => {
    expect(getByPath(sample, 'items[5].text')).toBeUndefined();
    expect(getByPath(sample, 'event.missing.deep')).toBeUndefined();
    expect(getByPath(null, 'a.b')).toBeUndefined();
    expect(getByPath(sample, '')).toBeUndefined();
    expect(getByPath(sample, 'items[0')).toBeUndefined();
    expect(parsePathSegments('a..b')).toBeNull();

    expect(getByPath(sample, '__proto__')).toBeUndefined();
    expect(getByPath(sample, 'event.constructor')).toBeUndefined();
    expect(getByPath(sample, 'event.prototype')).toBeUndefined();
    expect(getByPath(sample, 'event.toString')).toBeUndefined();
  });

  it('renders {{ path }} templates in a single pass without re-evaluating substituted placeholders', () => {
    const rendered = renderTemplate(
      '[{{ event.sender.name }}] {{ event.title }}: {{ items[0].text }} (#{{ items[1].count }})',
      sample,
    );
    expect(rendered).toBe('[ICBC] Bank Alert: First item (#42)');

    const injectedContext = {
      a: '{{ b }}',
      b: 'SHOULD_NOT_EXPAND',
    };
    expect(renderTemplate('val={{ a }}', injectedContext)).toBe('val={{ b }}');
  });

  it('handles missing/null values according to options (empty, keep, custom fallback, custom stringify)', () => {
    expect(renderTemplate('x={{ missing.key }}|y={{ nullable }}', sample)).toBe('x=|y=');
    expect(
      renderTemplate('x={{ missing.key }}|y={{ event.title }}', sample, { missing: 'keep' }),
    ).toBe('x={{ missing.key }}|y=Bank Alert');
    expect(renderTemplate('x={{ missing.key }}', sample, { missing: { fallback: 'N/A' } })).toBe(
      'x=N/A',
    );

    const dateCtx = { at: new Date('2026-12-10T00:00:00.000Z'), meta: { ok: true } };
    expect(renderTemplate('{{ at }} {{ meta }}', dateCtx)).toBe(
      '2026-12-10T00:00:00.000Z {"ok":true}',
    );
    expect(
      renderTemplate('{{ event.title }}', sample, {
        stringify: (v) => String(v).toUpperCase(),
      }),
    ).toBe('BANK ALERT');
  });
});
