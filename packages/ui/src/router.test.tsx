import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppShell, MgUiProvider, sectionPath, useSectionRoute } from './index';
import { readHistoryIndex, resolveSection } from './router';

const SECTIONS = ['overview', 'providers', 'dryRun'] as const;

describe('section router', () => {
  test('resolves the trailing path segment and falls back on unknown deep links', () => {
    expect(resolveSection('/', SECTIONS, 'overview')).toBe('overview');
    expect(resolveSection('/providers', SECTIONS, 'overview')).toBe('providers');
    expect(resolveSection('/gateway/providers/', SECTIONS, 'overview')).toBe('providers');
    expect(resolveSection('/DRYRUN', SECTIONS, 'overview')).toBe('dryRun');
    expect(resolveSection('/nope', SECTIONS, 'overview')).toBe('overview');
  });

  test('sectionPath is the canonical lowercase pathname', () => {
    expect(sectionPath('dryRun')).toBe('/dryrun');
  });

  test('AppShell renders href nav items as links with aria-current', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <AppShell
          serviceName="Webhook Hub"
          version="0.1.0"
          navItems={[
            { id: 'overview', label: 'Overview', icon: null, href: sectionPath('overview') },
            { id: 'providers', label: 'Providers', icon: null, href: sectionPath('providers') },
            { id: 'plain', label: 'Plain', icon: null },
          ]}
          activeNavId="providers"
          onSelectNav={() => {}}
        >
          <div />
        </AppShell>
      </MgUiProvider>,
    );
    expect(html).toContain('href="/providers"');
    expect(html).toContain('aria-current="page"');
  });

  test('readHistoryIndex validates non-negative integer depth from history state', () => {
    expect(readHistoryIndex({ mgIdx: 0 })).toBe(0);
    expect(readHistoryIndex({ mgIdx: 3 })).toBe(3);
    expect(readHistoryIndex({ mgIdx: -1 })).toBeNull();
    expect(readHistoryIndex({ mgIdx: 1.5 })).toBeNull();
    expect(readHistoryIndex({ mgIdx: '2' })).toBeNull();
    expect(readHistoryIndex(null)).toBeNull();
    expect(readHistoryIndex({})).toBeNull();
  });

  test('AppShell renders header back button when onBack is provided and reflects canGoBack', () => {
    const enabledHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AppShell
          serviceName="Webhook Hub"
          version="0.1.0"
          navItems={[{ id: 'overview', label: '总览', icon: null }]}
          activeNavId="overview"
          onSelectNav={() => {}}
          onBack={() => {}}
          canGoBack
        >
          <div />
        </AppShell>
      </MgUiProvider>,
    );
    const enabledTag = enabledHtml.match(/<button[^>]*aria-label="返回上一步"[^>]*>/)?.[0] ?? '';
    expect(enabledTag).toContain('aria-label="返回上一步"');
    expect(enabledTag).not.toMatch(/\sdisabled=""/);
    expect(enabledHtml).toContain('>返回</span>');

    const disabledHtml = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <AppShell
          serviceName="Webhook Hub"
          version="0.1.0"
          navItems={[{ id: 'overview', label: 'Overview', icon: null }]}
          activeNavId="overview"
          onSelectNav={() => {}}
          onBack={() => {}}
          canGoBack={false}
        >
          <div />
        </AppShell>
      </MgUiProvider>,
    );
    const disabledTag = disabledHtml.match(/<button[^>]*aria-label="Go back"[^>]*>/)?.[0] ?? '';
    expect(disabledTag).toContain('aria-label="Go back"');
    expect(disabledTag).toMatch(/\sdisabled=""/);
    expect(disabledHtml).toContain('>Back</span>');
  });

  test('useSectionRoute falls back to the default section during server rendering', () => {
    function Probe() {
      const { section, canGoBack } = useSectionRoute(SECTIONS, 'overview');
      return (
        <span data-active-section={section} data-can-go-back={String(canGoBack)}>
          {section}
        </span>
      );
    }
    const html = renderToStaticMarkup(<Probe />);
    expect(html).toContain('data-active-section="overview"');
    expect(html).toContain('data-can-go-back="false"');
  });
});
