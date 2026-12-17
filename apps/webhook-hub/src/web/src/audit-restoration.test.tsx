import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuditRestorationNotice } from './components/AuditDetailDrawer';
import type { AuditRestorationSummary } from './api';

function render(
  summary: AuditRestorationSummary | undefined,
  locale: 'zh-CN' | 'en-US' = 'zh-CN',
): string {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale={locale} defaultTheme="light">
      <AuditRestorationNotice restoration={summary} />
    </MgUiProvider>,
  );
}

describe('audit restoration notice', () => {
  it('reports complete restoration with the restored count', () => {
    const html = render({ status: 'complete', restored: 3, expired: 0, unavailable: 0 });
    expect(html).toContain('占位符还原');
    expect(html).toContain('已还原');
    expect(html).toContain('已自动还原 3 处占位符');
    expect(html).not.toContain('映射保留期短于审计保留期');
  });

  it('clearly flags expired and unavailable mappings', () => {
    const expired = render({ status: 'expired', restored: 0, expired: 2, unavailable: 0 });
    expect(expired).toContain('映射已过期');
    expect(expired).toContain('2 处占位符的原文映射已过期');
    expect(expired).toContain('映射保留期短于审计保留期');

    const partial = render({ status: 'partial', restored: 1, expired: 2, unavailable: 3 });
    expect(partial).toContain('部分还原');
    expect(partial).toContain('已还原 1 处；2 处映射已过期，3 处无可用映射');

    const en = render({ status: 'unavailable', restored: 0, expired: 0, unavailable: 2 }, 'en-US');
    expect(en).toContain('No mapping');
    expect(en).toContain('no available source mapping');
  });

  it('stays hidden when there is nothing to restore', () => {
    expect(render(undefined)).toBe('');
    expect(render({ status: 'none', restored: 0, expired: 0, unavailable: 0 })).toBe('');
  });
});
