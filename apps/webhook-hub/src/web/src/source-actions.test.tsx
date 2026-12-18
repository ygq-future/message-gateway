import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminSource } from './api';
import type { MailAccount } from './mail/api';
import { mailboxListIdentity } from './components/routing/selection';
import { SourceActions } from './components/source/SourceActions';
import {
  ACTION_MENU_TIERS,
  inlineActionItems,
  inlineActionsForTier,
  nextEnabledMenuIndex,
  overflowMenuItems,
  type ActionMenuEntry,
} from './components/source/action-menu-model';

describe('Source action menus', () => {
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

  it('promotes mail actions by container tier without duplicating visible actions', () => {
    const items: ActionMenuEntry[] = [
      { id: 'edit', label: 'Edit', inlineFrom: 'sm', onSelect: () => {} },
      { type: 'separator', id: 'edit-divider' },
      { id: 'poll', label: 'Poll', inlineFrom: 'md', onSelect: () => {}, disabled: true },
      { id: 'reset-cursors', label: 'Reset', inlineFrom: 'lg', onSelect: () => {} },
      { type: 'separator', id: 'delete-divider' },
      { id: 'delete', label: 'Delete', destructive: true, onSelect: () => {} },
    ];
    const ids = (entries: ReadonlyArray<ActionMenuEntry>) =>
      entries.map((entry) => ('type' in entry ? '|' : entry.id));

    expect(inlineActionItems(items).map((entry) => entry.id)).toEqual([
      'edit',
      'poll',
      'reset-cursors',
    ]);
    expect(inlineActionsForTier(items, 'base')).toEqual([]);
    expect(inlineActionsForTier(items, 'sm').map((entry) => entry.id)).toEqual(['edit']);
    expect(inlineActionsForTier(items, 'md').map((entry) => entry.id)).toEqual(['edit', 'poll']);
    expect(inlineActionsForTier(items, 'lg').map((entry) => entry.id)).toEqual([
      'edit',
      'poll',
      'reset-cursors',
    ]);

    const expectedOverflow: Record<(typeof ACTION_MENU_TIERS)[number], string[]> = {
      base: ['edit', '|', 'poll', 'reset-cursors', '|', 'delete'],
      sm: ['poll', 'reset-cursors', '|', 'delete'],
      md: ['reset-cursors', '|', 'delete'],
      lg: ['delete'],
    };
    for (const tier of ACTION_MENU_TIERS) {
      const overflow = overflowMenuItems(items, tier);
      expect(ids(overflow)).toEqual(expectedOverflow[tier]);
      const visible = new Set(inlineActionsForTier(items, tier).map((entry) => entry.id));
      const menu = new Set(ids(overflow));
      expect([...menu].filter((id) => visible.has(id))).toEqual([]);
    }
    expect(overflowMenuItems(items, 'base').find((entry) => entry.id === 'poll')).toMatchObject({
      disabled: true,
    });
  });

  it('promotes webhook edit and copy by container tier', () => {
    const items: ActionMenuEntry[] = [
      { id: 'edit', label: 'Edit', inlineFrom: 'sm', onSelect: () => {} },
      { type: 'separator', id: 'edit-divider' },
      { id: 'copy-url', label: 'Copy URL', inlineFrom: 'md', onSelect: () => {} },
      { id: 'qr', label: 'QR', onSelect: () => {} },
      { id: 'toggle', label: 'Disable', onSelect: () => {} },
      { type: 'separator', id: 'delete-divider' },
      { id: 'delete', label: 'Delete', onSelect: () => {} },
    ];
    const ids = (entries: ReadonlyArray<ActionMenuEntry>) =>
      entries.map((entry) => ('type' in entry ? '|' : entry.id));

    expect(inlineActionsForTier(items, 'sm').map((entry) => entry.id)).toEqual(['edit']);
    expect(inlineActionsForTier(items, 'md').map((entry) => entry.id)).toEqual([
      'edit',
      'copy-url',
    ]);
    expect(inlineActionsForTier(items, 'lg').map((entry) => entry.id)).toEqual([
      'edit',
      'copy-url',
    ]);
    expect(ids(overflowMenuItems(items, 'base'))).toEqual([
      'edit',
      '|',
      'copy-url',
      'qr',
      'toggle',
      '|',
      'delete',
    ]);
    expect(ids(overflowMenuItems(items, 'sm'))).toEqual([
      'copy-url',
      'qr',
      'toggle',
      '|',
      'delete',
    ]);
    expect(ids(overflowMenuItems(items, 'md'))).toEqual(['qr', 'toggle', '|', 'delete']);
    expect(ids(overflowMenuItems(items, 'lg'))).toEqual(['qr', 'toggle', '|', 'delete']);
  });

  it('renders compact accessible actions with container tiers and disabled state', () => {
    const mail = { id: 'acc-1', name: 'Work Mail', enabled: true } as unknown as MailAccount;
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <div className="@container/sources">
          <SourceActions
            tier="lg"
            row={{ mail, hook: null }}
            readOnly
            mailAvailable={false}
            onEdit={() => {}}
            onDelete={() => {}}
            onQr={() => {}}
            onUpdate={() => {}}
            onPoll={async () => {}}
            onReset={() => {}}
          />
        </div>
      </MgUiProvider>,
    );
    const editButton = html.match(/<button[^>]*aria-label="Edit"[^>]*>/)?.[0] ?? '';
    const pollButton = html.match(/<button[^>]*aria-label="Poll now"[^>]*>/)?.[0] ?? '';
    const resetButton = html.match(/<button[^>]*aria-label="Reset sync progress"[^>]*>/)?.[0] ?? '';

    expect(html).toContain('Reset sync progress');
    expect(editButton).toContain('title="Edit"');
    expect(editButton).toContain('disabled=""');
    expect(pollButton).toContain('disabled=""');
    expect(resetButton).not.toContain('disabled=""');
  });

  it('renders webhook edit and copy inline by container tier', () => {
    const hook = {
      id: 'src-1',
      key: 'repo',
      name: 'Repo alerts',
      enabled: true,
    } as unknown as AdminSource;
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <div className="@container/sources">
          <SourceActions
            tier="md"
            row={{ mail: null, hook }}
            readOnly={false}
            mailAvailable
            onEdit={() => {}}
            onDelete={() => {}}
            onQr={() => {}}
            onUpdate={() => {}}
            onPoll={async () => {}}
            onReset={() => {}}
          />
        </div>
      </MgUiProvider>,
    );

    expect(html).not.toContain('Reset sync progress');
    expect(html).toMatch(/<button[^>]*aria-label="Edit"[^>]*title="Edit"/);
    expect(html).toMatch(/<button[^>]*aria-label="Copy URL"[^>]*title="Copy URL"/);
  });
});
