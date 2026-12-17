import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * In-memory drafts for form drawers. Drafts are scoped by a key that includes the record id
 * (or `new`), so each new/edit form restores its own unsaved values for the lifetime of the tab.
 * Nothing is persisted: logout and cross-module navigation clear the store.
 */

export type DrawerDraftAction = 'continue' | 'discard' | 'retain';

export interface DrawerDraftDialog {
  readonly allowRetain: boolean;
  readonly id: number;
}

interface PendingDialog extends DrawerDraftDialog {
  resolve: (action: DrawerDraftAction) => void;
}

interface ActiveDrawerDraft {
  readonly key: string;
  readonly isDirty: () => boolean;
  readonly retain: () => void;
  readonly discard: () => void;
  readonly token: symbol;
}

const retainedDrafts = new Map<string, unknown>();
const activeDrafts = new Map<string, ActiveDrawerDraft>();
const pendingDialogs: PendingDialog[] = [];
const draftListeners = new Set<() => void>();
const dialogListeners = new Set<() => void>();
let draftVersion = 0;
let dialogId = 0;

function emitDraftChange(): void {
  draftVersion += 1;
  for (const listener of draftListeners) listener();
}

function emitDialogChange(): void {
  for (const listener of dialogListeners) listener();
}

function cloneDraft<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/** Structural equality for plain form drafts (objects, arrays, primitives). */
export function drawerDraftsEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null) return false;
  if (typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((entry, index) => drawerDraftsEqual(entry, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(rightRecord, key) &&
      drawerDraftsEqual(leftRecord[key], rightRecord[key]),
  );
}

export function subscribeDrawerDrafts(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}

export function getDrawerDraftsVersion(): number {
  return draftVersion;
}

export function readDrawerDraft<T>(key: string): T | undefined {
  if (!retainedDrafts.has(key)) return undefined;
  return cloneDraft(retainedDrafts.get(key) as T);
}

export function retainDrawerDraft<T>(key: string, value: T): void {
  retainedDrafts.set(key, cloneDraft(value));
  emitDraftChange();
}

export function discardDrawerDraft(key: string): void {
  if (retainedDrafts.delete(key)) emitDraftChange();
}

/** Clears retained drafts and asks every open form to drop its working copy. */
export function clearDrawerDrafts(): void {
  retainedDrafts.clear();
  for (const entry of activeDrafts.values()) entry.discard();
  emitDraftChange();
}

/** True when an open form has unsaved edits or a draft is retained in memory. */
export function hasDirtyDrawerDrafts(): boolean {
  if (retainedDrafts.size > 0) return true;
  for (const entry of activeDrafts.values()) {
    if (entry.isDirty()) return true;
  }
  return false;
}

/** True only when an open drawer currently holds unsaved edits. */
export function hasActiveDirtyDrawerDrafts(): boolean {
  for (const entry of activeDrafts.values()) {
    if (entry.isDirty()) return true;
  }
  return false;
}

function retainActiveDrafts(): void {
  for (const entry of activeDrafts.values()) {
    if (entry.isDirty()) entry.retain();
  }
}

function discardActiveDirtyDrafts(): void {
  for (const entry of activeDrafts.values()) {
    if (entry.isDirty()) entry.discard();
  }
  emitDraftChange();
}

export function registerActiveDrawerDraft(entry: Omit<ActiveDrawerDraft, 'token'>): () => void {
  const token = Symbol(entry.key);
  activeDrafts.set(entry.key, { ...entry, token });
  emitDraftChange();
  return () => {
    if (activeDrafts.get(entry.key)?.token === token) activeDrafts.delete(entry.key);
    emitDraftChange();
  };
}

function fallbackDialog(): Promise<DrawerDraftAction> {
  // Never silently throw away user input and never use native confirm: without a mounted
  // drawer-draft dialog host, keep the user where they are.
  return Promise.resolve('continue');
}

/**
 * Opens the shared close/leave dialog. With no draft host mounted, falls back to
 * `window.confirm` and, failing that, keeps the user where they are.
 */
export function requestDrawerDraftResolution(
  options: { allowRetain?: boolean } = {},
): Promise<DrawerDraftAction> {
  const allowRetain = options.allowRetain ?? true;
  if (dialogListeners.size === 0) return fallbackDialog();
  const { promise, resolve } = Promise.withResolvers<DrawerDraftAction>();
  dialogId += 1;
  pendingDialogs.push({ id: dialogId, allowRetain, resolve });
  emitDialogChange();
  return promise;
}

export function subscribeDrawerDraftDialogs(listener: () => void): () => void {
  dialogListeners.add(listener);
  return () => {
    dialogListeners.delete(listener);
  };
}

export function getActiveDrawerDraftDialog(): PendingDialog | null {
  return pendingDialogs[0] ?? null;
}

export function resolveDrawerDraftDialog(action: DrawerDraftAction): void {
  const pending = pendingDialogs.shift();
  if (!pending) return;
  pending.resolve(action);
  emitDialogChange();
}

export function rejectAllDrawerDraftDialogs(): void {
  while (pendingDialogs.length > 0) {
    pendingDialogs.shift()?.resolve('continue');
  }
  emitDialogChange();
}

/**
 * Guard used before a same-SPA section change. Discard drops all drafts, retain snapshots
 * every open form so it can be restored after navigating back, continue cancels the nav.
 */
export async function resolveDrawerDraftsForNavigation(): Promise<boolean> {
  if (!hasActiveDirtyDrawerDrafts()) return true;
  const action = await requestDrawerDraftResolution({ allowRetain: true });
  if (action === 'continue') return false;
  if (action === 'discard') {
    discardActiveDirtyDrafts();
  } else {
    retainActiveDrafts();
  }
  return true;
}

/**
 * Cross-module/logout guard: there is nowhere to restore an in-memory draft after a full
 * page load, so only "continue" or "discard" are offered. Returns true when it is safe to leave.
 */
export async function confirmDiscardDrawerDrafts(): Promise<boolean> {
  if (!hasDirtyDrawerDrafts()) return true;
  const action = await requestDrawerDraftResolution({ allowRetain: false });
  if (action !== 'discard') return false;
  clearDrawerDrafts();
  return true;
}

export interface UseDrawerDraftOptions<T> {
  /** Stable per-record key, e.g. `collector:account:new` or `collector:account:<id>`. */
  key: string;
  /** Server/record value used as the clean baseline. Memoize object values. */
  baseline: T;
  /** Current form state. */
  value: T;
  /** Set false while the drawer is closed so the close guard does not see stale edits. */
  enabled?: boolean;
  equals?: (left: T, right: T) => boolean;
}

export interface DrawerDraftController<T> {
  dirty: boolean;
  /** Reads the live dirty flag synchronously (safe inside close handlers). */
  isDirty: () => boolean;
  /** Clean baseline for this key (server value unless a save just normalized it). */
  baselineValue: T;
  /** Retained draft for this key, available when the drawer (re)opens. */
  restoredValue: T | undefined;
  /** Marks the current (or supplied) value clean and drops any retained draft. */
  markSaved: (nextValue?: T) => void;
  discard: () => void;
  retain: () => void;
}

/**
 * Tracks one drawer form: dirty comparison against its baseline, per-record retention,
 * active-dirty registration for nav/unload guards, and draft restore on reopen.
 */
export function useDrawerDraft<T>({
  key,
  baseline,
  value,
  enabled = true,
  equals = drawerDraftsEqual,
}: UseDrawerDraftOptions<T>): DrawerDraftController<T> {
  const valueRef = useRef(value);
  const enabledRef = useRef(enabled);
  const dirtyRef = useRef(false);
  const forceCleanRef = useRef(false);
  const [savedBaseline, setSavedBaseline] = useState<{
    key: string;
    baseline: T;
    value: T;
  } | null>(null);
  // A saved value belongs to this open form only. Reopening starts from the record or an explicit draft.
  if (savedBaseline && (!enabled || savedBaseline.key !== key)) setSavedBaseline(null);

  const restoredValue = useMemo(
    () => (enabled ? readDrawerDraft<T>(key) : undefined),
    [enabled, key],
  );

  const effectiveBaseline =
    savedBaseline &&
    savedBaseline.key === key &&
    drawerDraftsEqual(savedBaseline.baseline, baseline)
      ? savedBaseline.value
      : baseline;
  const dirty = enabled && !equals(value, effectiveBaseline);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    dirtyRef.current = dirty;
    if (dirty) forceCleanRef.current = false;
    emitDraftChange();
  }, [dirty, key]);

  useEffect(() => {
    // A freshly opened/rekeyed drawer should not inherit the previous save bypass.
    if (enabled) forceCleanRef.current = false;
  }, [enabled, key]);

  const discard = useCallback(() => {
    discardDrawerDraft(key);
  }, [key]);

  const retain = useCallback(() => {
    retainDrawerDraft(key, valueRef.current);
  }, [key]);

  const markSaved = useCallback(
    (nextValue?: T) => {
      if (nextValue !== undefined) valueRef.current = nextValue;
      forceCleanRef.current = true;
      dirtyRef.current = false;
      setSavedBaseline({ key, baseline, value: valueRef.current });
      discardDrawerDraft(key);
    },
    [key, baseline],
  );

  const isDirty = useCallback(
    () => enabledRef.current && !forceCleanRef.current && dirtyRef.current,
    [],
  );

  useEffect(() => {
    if (!enabled) return;
    return registerActiveDrawerDraft({ key, isDirty, retain, discard });
  }, [enabled, key, isDirty, retain, discard]);

  return {
    dirty,
    isDirty,
    baselineValue: effectiveBaseline,
    restoredValue,
    markSaved,
    discard,
    retain,
  };
}

/** Close handler that prompts for continue/discard/retain and ignores repeated close attempts. */
export interface DrawerCloseGuardOptions {
  isDirty: () => boolean;
  saving?: boolean;
  /** Only the embedded form owned by this drawer participates in its close decision. */
  nestedDraftKey?: string;
  onClose: () => void;
  onDiscard?: () => void;
  onRetain?: () => void;
}

/**
 * Runs the shared close decision: saving blocks every dismissal, clean forms (including values
 * reverted to their baseline) close immediately, and dirty forms wait for continue/discard/retain.
 */
export async function runDrawerCloseGuard(options: DrawerCloseGuardOptions): Promise<void> {
  const { isDirty, saving, nestedDraftKey, onClose, onDiscard, onRetain } = options;
  if (saving) return;
  const nested = nestedDraftKey ? activeDrafts.get(nestedDraftKey) : undefined;
  const dirty = isDirty();
  const nestedDirty = nested?.isDirty();
  const action =
    dirty || nestedDirty ? await requestDrawerDraftResolution({ allowRetain: true }) : 'discard';
  if (action === 'continue') return;
  if (action === 'retain' && dirty) onRetain?.();
  else onDiscard?.();
  if (action === 'retain' && nestedDirty) nested?.retain();
  else nested?.discard();
  onClose();
}

export function useDrawerCloseGuard(options: DrawerCloseGuardOptions): () => void {
  const { isDirty, saving, nestedDraftKey, onClose, onDiscard, onRetain } = options;
  const pendingRef = useRef(false);

  return useCallback(() => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    void runDrawerCloseGuard({
      isDirty,
      saving,
      nestedDraftKey,
      onClose,
      onDiscard,
      onRetain,
    }).finally(() => {
      pendingRef.current = false;
    });
  }, [isDirty, saving, nestedDraftKey, onClose, onDiscard, onRetain]);
}

/** Focuses the first invalid or editable control inside a form after validation fails. */
export function focusFirstInvalid(container: HTMLElement | null): boolean {
  if (!container) return false;
  const selectors = [
    '[aria-invalid="true"]',
    'input:not([type="hidden"]):not([disabled])',
    'textarea:not([disabled])',
    '[role="combobox"]:not([aria-disabled="true"])',
  ];
  for (const selector of selectors) {
    const target = container.querySelector<HTMLElement>(selector);
    if (!target) continue;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'center' });
    return true;
  }
  return false;
}

/** Focuses a named drawer control (validation targets only; API errors keep the scroll). */
export function focusDrawerField(container: HTMLElement | null, id: string): boolean {
  if (!container) return false;
  const target =
    container.querySelector<HTMLElement>(`[id="${id}"]`) ??
    (typeof document === 'undefined' ? null : document.getElementById(id));
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'center' });
  return true;
}
