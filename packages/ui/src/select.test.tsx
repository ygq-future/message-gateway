import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import * as UI from './index';
import {
  clearFilteredSelection,
  filterSelectOptions,
  invertFilteredSelection,
  selectAllFiltered,
  type SelectOption,
} from './components/select-model';

const options: SelectOption[] = [
  { value: 'mailbox', label: '邮箱通知', description: 'mailbox channel', keywords: ['smtp'] },
  { value: 'webhook', label: 'Webhook', description: 'HTTP 回调', keywords: ['hook', '回调'] },
  { value: 'archived', label: '归档', description: 'disabled channel', disabled: true },
];

describe('Select filtering and filtered selection helpers', () => {
  test('filters label, description and keywords case-insensitively with trimmed queries', () => {
    expect(filterSelectOptions(options, '  ').map((option) => option.value)).toEqual([
      'mailbox',
      'webhook',
      'archived',
    ]);
    expect(filterSelectOptions(options, 'SMTP').map((option) => option.value)).toEqual(['mailbox']);
    expect(filterSelectOptions(options, 'http 回调').map((option) => option.value)).toEqual([
      'webhook',
    ]);
    expect(filterSelectOptions(options, 'HOOK').map((option) => option.value)).toEqual(['webhook']);
    expect(filterSelectOptions(options, 'missing')).toEqual([]);
  });

  test('select all adds only enabled filtered options without duplicating existing selections', () => {
    const filtered = options.slice(0, 3);
    expect(selectAllFiltered(filtered, ['kept', 'mailbox'])).toEqual([
      'kept',
      'mailbox',
      'webhook',
    ]);
  });

  test('invert toggles enabled filtered options and preserves disabled or non-filtered selections', () => {
    const filtered = options.slice(0, 2);
    expect(invertFilteredSelection(filtered, ['mailbox', 'kept', 'archived'])).toEqual([
      'kept',
      'archived',
      'webhook',
    ]);
    expect(invertFilteredSelection(options, ['archived', 'kept'])).toEqual([
      'archived',
      'kept',
      'mailbox',
      'webhook',
    ]);
  });

  test('clear removes only enabled filtered selections and preserves disabled selections', () => {
    const filtered = options.slice(0, 2);
    expect(clearFilteredSelection(filtered, ['mailbox', 'webhook', 'kept', 'archived'])).toEqual([
      'kept',
      'archived',
    ]);
    expect(clearFilteredSelection(options, ['mailbox', 'archived', 'kept'])).toEqual([
      'archived',
      'kept',
    ]);
  });
});

describe('Select searchable and multiple SSR contracts', () => {
  test('searchable single renders a real editable combobox input with localized placeholder', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN">
        <UI.Select
          searchable
          aria-label="通知渠道"
          value="mailbox"
          onValueChange={() => {}}
          options={options}
        />
      </UI.MgUiProvider>,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="通知渠道"');
    expect(html).toContain('value="邮箱通知"');
    expect(html).toContain('placeholder="请选择…"');
    expect(html).not.toMatch(/readonly/i);
    expect(html).not.toMatch(/<select[\s>]/i);
  });

  test('searchable single shows unavailable state for a stale value', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN">
        <UI.Select searchable aria-label="通知渠道" value="removed" options={options} />
      </UI.MgUiProvider>,
    );
    expect(html).toContain('已选项不可用，请重新选择');
    expect(html).toContain('data-invalid="true"');
  });

  test('multiple non-searchable trigger is readonly and summarizes selected labels', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN">
        <UI.Select
          multiple
          aria-label="渠道"
          value={['mailbox', 'webhook']}
          onValueChange={() => {}}
          options={options}
        />
      </UI.MgUiProvider>,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toMatch(/readonly/i);
    expect(html).toContain('value="邮箱通知, Webhook"');
  });

  test('multiple searchable trigger is editable and falls back to count/value text for many selections', () => {
    const html = renderToStaticMarkup(
      <UI.MgUiProvider defaultLocale="zh-CN">
        <UI.Select
          multiple
          searchable
          aria-label="渠道"
          value={['mailbox', 'webhook', 'missing']}
          onValueChange={() => {}}
          options={options}
        />
      </UI.MgUiProvider>,
    );
    expect(html).toContain('role="combobox"');
    expect(html).not.toMatch(/readonly/i);
    expect(html).toContain('value="已选 3 项"');
    expect(html).toContain('title="邮箱通知 (mailbox channel), Webhook (HTTP 回调), missing"');
  });
});
