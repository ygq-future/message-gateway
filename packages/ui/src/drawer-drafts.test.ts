import { beforeEach, describe, expect, it } from 'bun:test';
import {
  clearDrawerDrafts,
  confirmDiscardDrawerDrafts,
  discardDrawerDraft,
  drawerDraftsEqual,
  focusDrawerField,
  focusFirstInvalid,
  getActiveDrawerDraftDialog,
  hasActiveDirtyDrawerDrafts,
  hasDirtyDrawerDrafts,
  readDrawerDraft,
  registerActiveDrawerDraft,
  requestDrawerDraftResolution,
  resolveDrawerDraftDialog,
  resolveDrawerDraftsForNavigation,
  retainDrawerDraft,
  subscribeDrawerDraftDialogs,
} from './components/drawer-drafts';

describe('drawer draft store', () => {
  beforeEach(() => {
    clearDrawerDrafts();
  });

  it('retains isolated per-record snapshots that restore by value', () => {
    const first = { name: 'Work', folders: ['INBOX'], enabled: true };
    retainDrawerDraft('collector:account:new', first);
    retainDrawerDraft('collector:account:acc-1', { name: 'Personal' });

    expect(readDrawerDraft<typeof first>('collector:account:new')).toEqual(first);
    expect(readDrawerDraft<{ name: string }>('collector:account:acc-1')).toEqual({
      name: 'Personal',
    });
    expect(readDrawerDraft('collector:account:missing')).toBeUndefined();
    expect(hasDirtyDrawerDrafts()).toBe(true);

    first.name = 'mutated-after-retain';
    expect(readDrawerDraft<typeof first>('collector:account:new')?.name).toBe('Work');

    discardDrawerDraft('collector:account:new');
    expect(readDrawerDraft('collector:account:new')).toBeUndefined();
    discardDrawerDraft('collector:account:acc-1');
    expect(hasDirtyDrawerDrafts()).toBe(false);
  });

  it('compares nested form drafts structurally', () => {
    expect(drawerDraftsEqual({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] })).toBe(true);
    expect(drawerDraftsEqual({ a: [1] }, { a: [1, 2] })).toBe(false);
    expect(drawerDraftsEqual({ a: undefined }, {})).toBe(false);
    expect(drawerDraftsEqual('a', 'a')).toBe(true);
    expect(drawerDraftsEqual(null, {})).toBe(false);
  });

  it('requires an explicit discard before a cross-module guard proceeds', async () => {
    retainDrawerDraft('hub:source:new', { name: 'Unsaved' });
    const unsubscribe = subscribeDrawerDraftDialogs(() => {});
    try {
      const pending = confirmDiscardDrawerDrafts();
      const dialog = getActiveDrawerDraftDialog();
      expect(dialog?.allowRetain).toBe(false);
      resolveDrawerDraftDialog('discard');
      expect(await pending).toBe(true);
      expect(hasDirtyDrawerDrafts()).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it('cancels navigation or snapshots active drafts when the user retains', async () => {
    let retainCalls = 0;
    const unsubscribe = registerActiveDrawerDraft({
      key: 'hub:routing:new',
      isDirty: () => true,
      retain: () => {
        retainCalls += 1;
      },
      discard: () => {},
    });
    const unsubscribeDialog = subscribeDrawerDraftDialogs(() => {});
    try {
      const cancelled = resolveDrawerDraftsForNavigation();
      resolveDrawerDraftDialog('continue');
      expect(await cancelled).toBe(false);
      expect(retainCalls).toBe(0);

      const retained = resolveDrawerDraftsForNavigation();
      resolveDrawerDraftDialog('retain');
      expect(await retained).toBe(true);
      expect(retainCalls).toBe(1);
    } finally {
      unsubscribeDialog();
      unsubscribe();
    }
  });

  it('focuses the first invalid control and falls back to the first editable field', () => {
    const focused: string[] = [];
    const invalid = {
      focus: () => focused.push('invalid'),
      scrollIntoView: () => {},
    };
    const fallback = {
      focus: () => focused.push('fallback'),
      scrollIntoView: () => {},
    };
    const withInvalid = {
      querySelector: (selector: string) => (selector === '[aria-invalid="true"]' ? invalid : null),
    } as unknown as HTMLElement;
    const withoutInvalid = {
      querySelector: (selector: string) => (selector.startsWith('input') ? fallback : null),
    } as unknown as HTMLElement;

    expect(focusFirstInvalid(withInvalid)).toBe(true);
    expect(focusFirstInvalid(withoutInvalid)).toBe(true);
    expect(focusFirstInvalid(null)).toBe(false);
    expect(focused).toEqual(['invalid', 'fallback']);
  });

  it('focuses a named validation control without scanning unrelated fields', () => {
    const focused: string[] = [];
    const named = {
      focus: () => focused.push('named'),
      scrollIntoView: () => {},
    };
    const container = {
      querySelector: (selector: string) => (selector === '[id="source-secret"]' ? named : null),
    } as unknown as HTMLElement;

    expect(focusDrawerField(container, 'source-secret')).toBe(true);
    expect(focusDrawerField(container, 'source-name')).toBe(false);
    expect(focused).toEqual(['named']);
  });

  it('scopes navigation discard to active dirty drafts and keeps unrelated retained drafts', async () => {
    retainDrawerDraft('collector:account:other', { name: 'Other record draft' });
    let discarded = false;
    const unsubscribe = registerActiveDrawerDraft({
      key: 'collector:account:active',
      isDirty: () => true,
      retain: () => {},
      discard: () => {
        discarded = true;
        discardDrawerDraft('collector:account:active');
      },
    });
    const unsubscribeDialog = subscribeDrawerDraftDialogs(() => {});
    try {
      const pending = resolveDrawerDraftsForNavigation();
      resolveDrawerDraftDialog('discard');
      expect(await pending).toBe(true);
      expect(discarded).toBe(true);
      expect(readDrawerDraft('collector:account:other')).toEqual({
        name: 'Other record draft',
      });
    } finally {
      unsubscribeDialog();
      unsubscribe();
    }
  });

  it('stays put instead of using native confirm when no dialog host is mounted', async () => {
    retainDrawerDraft('hub:source:new', { name: 'Unsaved' });
    expect(await requestDrawerDraftResolution()).toBe('continue');
    expect(await confirmDiscardDrawerDrafts()).toBe(false);
    expect(readDrawerDraft('hub:source:new')).toEqual({ name: 'Unsaved' });
  });

  it('tracks active dirty drafts and clears them on logout', async () => {
    let retained = '';
    let discarded = false;
    const unsubscribe = registerActiveDrawerDraft({
      key: 'gateway:provider-account:new',
      isDirty: () => true,
      retain: () => {
        retained = 'snapshot';
      },
      discard: () => {
        discarded = true;
      },
    });

    expect(hasActiveDirtyDrawerDrafts()).toBe(true);
    expect(hasDirtyDrawerDrafts()).toBe(true);

    const unsubscribeDialog = subscribeDrawerDraftDialogs(() => {});
    try {
      const pending = resolveDrawerDraftsForNavigation();
      resolveDrawerDraftDialog('retain');
      expect(await pending).toBe(true);
      expect(retained).toBe('snapshot');
    } finally {
      unsubscribeDialog();
    }

    clearDrawerDrafts();
    expect(discarded).toBe(true);
    unsubscribe();
    expect(hasActiveDirtyDrawerDrafts()).toBe(false);
  });
});
