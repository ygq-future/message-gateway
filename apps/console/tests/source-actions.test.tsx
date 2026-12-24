import type { AdminSource, MailAccount } from '@mg/shared/contracts';
import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { mailboxListIdentity } from '../src/features/routing/selection';
import { SourceActions } from '../src/features/source/SourceActions';
import { SourcesPage } from '../src/pages/SourcesPage';
import {
  nextEnabledMenuIndex,
  type ActionMenuEntry,
} from '../src/features/source/action-menu-model';

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function renderActions({
  row,
  mailAvailable = true,
}: {
  row: { mail: MailAccount; hook: null } | { mail: null; hook: AdminSource };
  mailAvailable?: boolean;
}) {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale="en-US" defaultTheme="light">
      <div className="@container/sources">
        <SourceActions
          row={row}
          mailAvailable={mailAvailable}
          onQr={() => {}}
          onOpenShoutrrr={() => {}}
          onUpdate={() => {}}
          onPoll={async () => {}}
          onReset={() => {}}
        />
      </div>
    </MgUiProvider>,
  );
}

function buttonMarkup(html: string, label: string) {
  return (
    html.match(
      new RegExp(`<button[^>]*aria-label="${escapeRegExp(label)}"[^>]*>[\\s\\S]*?<\\/button>`),
    )?.[0] ?? ''
  );
}

function ariaLabelCount(html: string, label: string) {
  return html.split(`aria-label="${label}"`).length - 1;
}

function expectResponsiveActionButton(html: string, label: string) {
  expect(ariaLabelCount(html, label)).toBe(1);
  const button = buttonMarkup(html, label);
  expect(button).toContain(`title="${label}"`);
  expect(button).toContain(`>${label}</span>`);
  expect(button).toContain('hidden');
  expect(button).toContain('@min-[64rem]/sources:inline');
  return button;
}

describe('Source actions', () => {
  it('leads mail rows with the address and hides a non-distinct account name', () => {
    expect(mailboxListIdentity({ name: 'Work Mail', emailAddress: 'work@example.com' })).toEqual({
      primary: 'work@example.com',
      customName: 'Work Mail',
    });
    expect(
      mailboxListIdentity({ name: ' Work@Example.com ', emailAddress: 'work@example.com' }),
    ).toEqual({ primary: 'work@example.com', customName: null });
    expect(mailboxListIdentity({ name: '   ', emailAddress: 'work@example.com' })).toEqual({
      primary: 'work@example.com',
      customName: null,
    });
  });

  it('skips separators and disabled items while wrapping keyboard focus', () => {
    const menu: ActionMenuEntry[] = [
      { id: 'a', label: 'A', onSelect: () => {} },
      { type: 'separator', id: 'sep' },
      { id: 'b', label: 'B', onSelect: () => {}, disabled: true },
      { id: 'c', label: 'C', onSelect: () => {} },
    ];
    expect(nextEnabledMenuIndex(menu, 0, 1)).toBe(3);
    expect(nextEnabledMenuIndex(menu, 3, 1)).toBe(0);
    expect(nextEnabledMenuIndex(menu, 0, -1)).toBe(3);
    expect(nextEnabledMenuIndex(menu, 3, -1)).toBe(0);
    expect(nextEnabledMenuIndex(menu, 2, 1)).toBe(3);
    expect(
      nextEnabledMenuIndex(
        [{ id: 'a', label: 'A', onSelect: () => {}, disabled: true }, { type: 'separator' }],
        0,
        1,
      ),
    ).toBe(-1);
  });

  it('renders every mailbox action inline without an overflow trigger', () => {
    const mail = { id: 'acc-1', name: 'Work Mail', enabled: true } as unknown as MailAccount;
    const html = renderActions({ row: { mail, hook: null }, mailAvailable: false });

    expect(html).not.toContain('aria-haspopup');
    expect(html).not.toContain('role="menu"');
    expect(html.toLowerCase()).not.toContain('ellipsis');
    expect(html).not.toContain('Actions for Work Mail');
    expect(html.match(/<button\b/g)).toHaveLength(2);

    const pollButton = expectResponsiveActionButton(html, 'Poll now');
    expect(pollButton).toContain('disabled=""');
    const resetButton = expectResponsiveActionButton(html, 'Reset sync progress');
    expect(resetButton).not.toContain('disabled=""');
    expect(html.indexOf('aria-label="Poll now"')).toBeLessThan(
      html.indexOf('aria-label="Reset sync progress"'),
    );
  });

  it('enables mailbox polling when the mailbox service is available', () => {
    const mail = { id: 'acc-1', name: 'Work Mail', enabled: true } as unknown as MailAccount;
    const html = renderActions({ row: { mail, hook: null }, mailAvailable: true });

    expect(buttonMarkup(html, 'Poll now')).not.toContain('disabled=""');
  });

  it('renders every webhook action inline without duplicating or hiding actions', () => {
    const hook = {
      id: 'src-1',
      key: 'repo',
      name: 'Repo alerts',
      enabled: true,
      auth: { type: 'bearer' },
      adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
    } as unknown as AdminSource;
    const html = renderActions({ row: { mail: null, hook } });

    expect(html).not.toContain('aria-haspopup');
    expect(html).not.toContain('role="menu"');
    expect(html.toLowerCase()).not.toContain('ellipsis');
    expect(html).not.toContain('Actions for Repo alerts');
    expect(html.match(/<button\b/g)).toHaveLength(3);

    expectResponsiveActionButton(html, 'Copy URL');
    expectResponsiveActionButton(html, 'QR code');
    expectResponsiveActionButton(html, 'Disable source');

    expect(html).not.toContain('Reset sync progress');
    expect(html).not.toContain('aria-label="Edit"');
    expect(html).not.toContain('aria-label="Delete"');
    expect(html.indexOf('aria-label="Copy URL"')).toBeLessThan(
      html.indexOf('aria-label="QR code"'),
    );
    expect(html.indexOf('aria-label="QR code"')).toBeLessThan(
      html.indexOf('aria-label="Disable source"'),
    );
  });

  it('shows a guided Shoutrrr URL action instead of copy URL and QR for Shoutrrr sources', () => {
    const hook = {
      id: 'src-shoutrrr',
      key: 'beszel',
      name: 'Beszel',
      enabled: true,
      auth: { type: 'bearer' },
      adapter: { type: 'generic_json', mapping: { titlePath: 'title', contentPath: 'message' } },
    } as unknown as AdminSource;
    const html = renderActions({ row: { mail: null, hook } });

    expect(html.match(/<button\b/g)).toHaveLength(2);
    expect(ariaLabelCount(html, 'Copy URL')).toBe(0);
    expect(ariaLabelCount(html, 'QR code')).toBe(0);
    const shoutrrrButton = buttonMarkup(html, 'Get Shoutrrr URL');
    expect(shoutrrrButton).toContain('Advanced settings');
    expect(shoutrrrButton).toContain('>Get Shoutrrr URL</span>');
    expectResponsiveActionButton(html, 'Disable source');
  });

  it('keeps the top add-source menu available', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <SourcesPage />
      </MgUiProvider>,
    );

    expect(html).toContain('Add source');
    expect(html).toContain('aria-haspopup="menu"');
  });

  it('labels the webhook toggle by its current enabled state', () => {
    const hook = {
      id: 'src-2',
      key: 'paused',
      name: 'Paused source',
      enabled: false,
      auth: { type: 'bearer' },
      adapter: { type: 'generic_text' },
    } as unknown as AdminSource;
    const html = renderActions({ row: { mail: null, hook } });

    expectResponsiveActionButton(html, 'Enable source');
    expect(ariaLabelCount(html, 'Disable source')).toBe(0);
    expect(html.match(/<button\b/g)).toHaveLength(3);
  });
});
