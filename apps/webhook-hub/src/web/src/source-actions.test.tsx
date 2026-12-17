import { describe, expect, it } from 'bun:test';
import { mailboxListIdentity } from './components/routing/selection';
import { nextEnabledMenuIndex, type ActionMenuEntry } from './components/source/action-menu-model';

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
});
