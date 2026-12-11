import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppShell, MgUiProvider, resolveSection, sectionPath, useSectionRoute } from './index';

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
          serviceId="hub"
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

  test('useSectionRoute falls back to the default section during server rendering', () => {
    function Probe() {
      const { section } = useSectionRoute(SECTIONS, 'overview');
      return <span data-active-section={section}>{section}</span>;
    }
    expect(renderToStaticMarkup(<Probe />)).toContain('data-active-section="overview"');
  });
});
