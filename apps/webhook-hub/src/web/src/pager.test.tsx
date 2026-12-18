import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pager } from './components/Pager';
import { normalizeListOffset } from './pagination';

describe('list pagination helpers', () => {
  it('clamps an offset onto the last non-empty page', () => {
    expect(normalizeListOffset(0, 0, 100)).toBe(0);
    expect(normalizeListOffset(200, 0, 100)).toBe(0);
    expect(normalizeListOffset(200, 150, 100)).toBe(100);
    expect(normalizeListOffset(100, 150, 100)).toBe(100);
    expect(normalizeListOffset(50, 150, 100)).toBe(50);
    expect(normalizeListOffset(300, 50, 100)).toBe(0);
  });

  it('renders localized page information and navigation labels', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <Pager total={250} offset={100} pageSize={100} onOffsetChange={() => {}} />
      </MgUiProvider>,
    );
    expect(html).toContain('Page 2 of 3');
    expect(html).toContain('Previous');
    expect(html).toContain('Next');
  });
});
