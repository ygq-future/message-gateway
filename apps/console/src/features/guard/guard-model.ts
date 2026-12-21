import type { BadgeTone, TranslationKey } from '@mg/ui';
import {
  defaultGuardSettings,
  GUARD_FAST_POLL_MS,
  GUARD_IDLE_POLL_MS,
} from '@mg/webhook-hub/defaults';
import {
  guardSettingsSchema,
  type GuardSettings,
  type GuardStatus,
  type GuardTestResult,
} from '@mg/webhook-hub/guard';

/** Editable text state for the Guard card; parsed back into `GuardSettings` on save. */
export interface GuardDraft {
  threshold: string;
  idleMinutes: string;
  resident: boolean;
  skipLabels?: GuardSettings['skipLabels'];
  remoteUrl: string;
}

export type GuardBusy =
  'save' | 'probe' | 'download' | 'install' | 'retry' | 'test' | 'delete' | null;

export type GuardDraftError = 'threshold' | 'idle' | 'remoteUrl';

export const EMPTY_GUARD_DRAFT: GuardDraft = {
  threshold: String(Number((defaultGuardSettings.threshold * 100).toFixed(2))),
  idleMinutes: String(Number((defaultGuardSettings.idleMs / 60_000).toFixed(5))),
  resident: false,
  remoteUrl: '',
};

/**
 * States the card renders. The server keeps a single `installed` state for weights on disk;
 * whether those weights belong to a disabled detector or an idle-on-demand session is derived
 * from the persisted switch.
 */
export type GuardDisplayState =
  'missing' | 'downloading' | 'stopped' | 'standby' | 'loading' | 'ready' | 'error';

export function guardDisplayState(status: GuardStatus): GuardDisplayState {
  if (status.state !== 'installed') return status.state;
  return status.settings.enabled ? 'standby' : 'stopped';
}

export const GUARD_STATE_LABELS = {
  missing: 'hub.redaction.guard.state.missing',
  downloading: 'hub.redaction.guard.state.downloading',
  stopped: 'hub.redaction.guard.state.stopped',
  standby: 'hub.redaction.guard.state.standby',
  loading: 'hub.redaction.guard.state.loading',
  ready: 'hub.redaction.guard.state.ready',
  error: 'hub.redaction.guard.state.error',
} as const satisfies Record<GuardDisplayState, TranslationKey>;

export const GUARD_STATE_TONES = {
  missing: 'neutral',
  downloading: 'info',
  stopped: 'neutral',
  standby: 'info',
  loading: 'warning',
  ready: 'success',
  error: 'danger',
} as const satisfies Record<GuardDisplayState, BadgeTone>;

export const GUARD_DRAFT_ERROR_KEYS = {
  threshold: 'hub.redaction.guard.validation.threshold',
  idle: 'hub.redaction.guard.validation.idle',
  remoteUrl: 'hub.redaction.guard.validation.remoteUrl',
} as const satisfies Record<GuardDraftError, TranslationKey>;

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;

export function guardDraftFromSettings(settings: GuardSettings): GuardDraft {
  return {
    threshold: String(Number((settings.threshold * 100).toFixed(2))),
    idleMinutes:
      settings.idleMs === null
        ? EMPTY_GUARD_DRAFT.idleMinutes
        : String(Number((settings.idleMs / 60_000).toFixed(5))),
    resident: settings.idleMs === null,
    ...(settings.skipLabels ? { skipLabels: settings.skipLabels } : {}),
    remoteUrl: settings.remoteUrl ?? '',
  };
}

function numericInput(raw: string): number {
  const trimmed = raw.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
}

/**
 * Builds settings through `guardSettingsSchema` so threshold/idle bounds and the nullable idle
 * policy stay defined only by the server contract. `enabled` always comes from the persisted
 * status so saving an unrelated field never flips the toggle.
 */
export function guardSettingsFromDraft(
  draft: GuardDraft,
  enabled: boolean,
): { ok: true; settings: GuardSettings } | { ok: false; error: GuardDraftError } {
  const threshold = numericInput(draft.threshold) / 100;
  let idleMs: number | null = null;
  if (!draft.resident) {
    idleMs = Math.round(numericInput(draft.idleMinutes) * 60_000);
  }

  const remoteUrl = draft.remoteUrl.trim();
  const parsed = guardSettingsSchema.safeParse({
    enabled,
    threshold,
    idleMs,
    ...(draft.skipLabels ? { skipLabels: draft.skipLabels } : {}),
    ...(remoteUrl ? { remoteUrl } : {}),
  });
  if (parsed.success) return { ok: true, settings: parsed.data };

  const field = parsed.error.issues[0]?.path[0];
  if (field === 'remoteUrl') return { ok: false, error: 'remoteUrl' };
  return { ok: false, error: field === 'threshold' ? 'threshold' : 'idle' };
}

/**
 * Download/load progress polls fast; an enabled+installed local detector keeps a slow heartbeat
 * so idle release, standby wake-up and inference errors surface without a page reload.
 */
export function guardPollInterval(status: GuardStatus | null | undefined): number | null {
  if (!status) return null;
  if (status.state === 'downloading' || status.state === 'loading') return GUARD_FAST_POLL_MS;
  if (status.settings.remoteUrl) return null;
  if (status.installed && status.settings.enabled) return GUARD_IDLE_POLL_MS;
  return null;
}

export function downloadPercent(receivedBytes: number, totalBytes: number): number | null {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const percent = (receivedBytes / totalBytes) * 100;
  if (!Number.isFinite(percent)) return null;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1);
  const value = bytes / 1024 ** exponent;
  const rounded = exponent === 0 || value >= 10 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${BYTE_UNITS[exponent] ?? 'B'}`;
}

/** Retry recovers a failed load/inference on an active local or external detector. */
export function guardRetryAvailable(status: GuardStatus): boolean {
  return (
    (status.installed || Boolean(status.settings.remoteUrl)) &&
    status.settings.enabled &&
    (status.error === 'load' || status.error === 'inference')
  );
}

/** Retry feedback never claims an install or download that the retry endpoint cannot perform. */
export type GuardRetryToastKey =
  | 'hub.redaction.guard.retryStartedToast'
  | 'hub.redaction.guard.error.download'
  | 'hub.redaction.guard.error.verification'
  | 'hub.redaction.guard.error.load'
  | 'hub.redaction.guard.error.inference'
  | 'hub.redaction.guard.error.delete';

export function guardRetryToastKey(status: GuardStatus): GuardRetryToastKey {
  switch (status.error) {
    case 'download':
      return 'hub.redaction.guard.error.download';
    case 'verification':
      return 'hub.redaction.guard.error.verification';
    case 'load':
      return 'hub.redaction.guard.error.load';
    case 'inference':
      return 'hub.redaction.guard.error.inference';
    case 'delete':
      return 'hub.redaction.guard.error.delete';
    default:
      return 'hub.redaction.guard.retryStartedToast';
  }
}

export interface GuardTestState {
  value: string;
  busy: boolean;
  result: GuardTestResult | null;
  error: string | null;
}

export const INITIAL_GUARD_TEST_STATE: GuardTestState = {
  value: '',
  busy: false,
  result: null,
  error: null,
};

export type GuardTestEvent =
  | { type: 'edit'; value: string }
  | { type: 'start' }
  | { type: 'success'; text: string; result: GuardTestResult }
  | { type: 'failure'; text: string; error: string };

/**
 * Editing clears the previous output, and a response only lands while the input still matches the
 * submitted text. Closing unmounts the panel, discarding the state entirely.
 */
export function guardTestReducer(state: GuardTestState, event: GuardTestEvent): GuardTestState {
  switch (event.type) {
    case 'edit':
      return { value: event.value, busy: false, result: null, error: null };
    case 'start':
      return { ...state, busy: true, result: null, error: null };
    case 'success':
      return state.value === event.text
        ? { ...state, busy: false, result: event.result, error: null }
        : state;
    case 'failure':
      return state.value === event.text
        ? { ...state, busy: false, result: null, error: event.error }
        : state;
  }
}
