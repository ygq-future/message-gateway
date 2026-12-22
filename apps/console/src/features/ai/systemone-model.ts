import {
  SYSTEM_ONE_DEFAULTS,
  SYSTEM_ONE_LIMITS,
  type FastPathReason,
  type SystemOneKind,
  type SystemOneProbeRequest,
  type SystemOneSettingsInput,
  type SystemOneSettingsView,
  type SystemOneTestRequest,
  type SystemOneTestState,
} from '@mg/shared/contracts';
import type { ProxyMode } from '@mg/shared';

export interface SystemOneDraft {
  enabled: boolean;
  localFastPathEnabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: string;
  instantVerifyThreshold: string;
  securityAlertThreshold: string;
  routeSecurityAlerts: boolean;
  proxyMode: ProxyMode;
  proxyUrl: string;
}

export interface SystemOneFieldErrors {
  baseUrl?: 'hub.ai.fastPath.error.baseUrl';
  model?: 'hub.ai.fastPath.error.model';
  timeoutMs?: 'hub.ai.fastPath.error.timeoutMs';
  instantVerifyThreshold?: 'hub.ai.fastPath.error.threshold';
  securityAlertThreshold?: 'hub.ai.fastPath.error.threshold';
  proxyUrl?: 'hub.ai.fastPath.error.proxyUrl';
}

export const SYSTEM_ONE_KIND_LABEL_KEYS = {
  otp_code: 'hub.ai.fastPath.kind.otp_code',
  verify_link: 'hub.ai.fastPath.kind.verify_link',
  security_alert: 'hub.ai.fastPath.kind.security_alert',
  delivery_pickup: 'hub.ai.fastPath.kind.delivery_pickup',
  marketing_or_spam: 'hub.ai.fastPath.kind.marketing_or_spam',
  order_or_invoice: 'hub.ai.fastPath.kind.order_or_invoice',
  dev_or_system: 'hub.ai.fastPath.kind.dev_or_system',
  other: 'hub.ai.fastPath.kind.other',
} as const satisfies Record<SystemOneKind, string>;

export const FAST_PATH_REASON_LABEL_KEYS = {
  trusted_otp: 'hub.ai.fastPath.reason.trusted_otp',
  systemone_instant_verify: 'hub.ai.fastPath.reason.systemone_instant_verify',
  systemone_security_alert: 'hub.ai.fastPath.reason.systemone_security_alert',
} as const satisfies Record<FastPathReason, string>;

export const SYSTEM_ONE_TEST_STATE_LABEL_KEYS = {
  untested: 'hub.ai.fastPath.testState.untested',
  passed: 'hub.ai.fastPath.testState.passed',
  failed: 'hub.ai.fastPath.testState.failed',
  stale: 'hub.ai.fastPath.testState.stale',
} as const satisfies Record<SystemOneTestState, string>;

export const SYSTEM_ONE_TEST_STATE_TONES = {
  untested: 'neutral',
  passed: 'success',
  failed: 'danger',
  stale: 'warning',
} as const satisfies Record<SystemOneTestState, 'neutral' | 'success' | 'danger' | 'warning'>;

export function isSystemOneConnectionDirty(
  draft: SystemOneDraft,
  saved: SystemOneSettingsView | null,
): boolean {
  if (!saved) return false;
  return (
    draft.baseUrl.trim() !== saved.baseUrl ||
    draft.model.trim() !== saved.model ||
    draft.apiKey.trim().length > 0 ||
    draft.proxyMode !== saved.proxyMode ||
    (draft.proxyMode === 'custom' && draft.proxyUrl.trim() !== (saved.proxyUrl ?? ''))
  );
}

export const SYSTEM_ONE_TEST_SOURCES = [
  { value: 'email', labelKey: 'hub.ai.fastPath.test.source.email' },
  { value: 'sms', labelKey: 'hub.ai.fastPath.test.source.sms' },
  { value: 'webhook', labelKey: 'hub.ai.fastPath.test.source.webhook' },
  { value: 'custom', labelKey: 'hub.ai.fastPath.test.source.custom' },
] as const satisfies ReadonlyArray<{
  value: SystemOneTestRequest['sourceType'];
  labelKey: string;
}>;

export function toSystemOneDraft(settings: SystemOneSettingsView | null): SystemOneDraft {
  return {
    enabled: settings?.enabled ?? SYSTEM_ONE_DEFAULTS.enabled,
    localFastPathEnabled:
      settings?.localFastPathEnabled ?? SYSTEM_ONE_DEFAULTS.localFastPathEnabled,
    baseUrl: settings?.baseUrl ?? SYSTEM_ONE_DEFAULTS.baseUrl,
    model: settings?.model ?? SYSTEM_ONE_DEFAULTS.model,
    apiKey: '',
    timeoutMs: String(settings?.timeoutMs ?? SYSTEM_ONE_DEFAULTS.timeoutMs),
    instantVerifyThreshold: String(
      settings?.instantVerifyThreshold ?? SYSTEM_ONE_DEFAULTS.instantVerifyThreshold,
    ),
    securityAlertThreshold: String(
      settings?.securityAlertThreshold ?? SYSTEM_ONE_DEFAULTS.securityAlertThreshold,
    ),
    routeSecurityAlerts: settings?.routeSecurityAlerts ?? SYSTEM_ONE_DEFAULTS.routeSecurityAlerts,
    proxyMode: settings?.proxyMode ?? SYSTEM_ONE_DEFAULTS.proxyMode,
    proxyUrl: settings?.proxyUrl ?? '',
  };
}

function parseUnitThreshold(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 1) return null;
  return num;
}

function parseTimeoutMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (
    !Number.isInteger(num) ||
    num < SYSTEM_ONE_LIMITS.minTimeoutMs ||
    num > SYSTEM_ONE_LIMITS.maxTimeoutMs
  ) {
    return null;
  }
  return num;
}

export function isSystemOneDirty(
  draft: SystemOneDraft,
  saved: SystemOneSettingsView | null,
): boolean {
  if (!saved) return false;
  return (
    draft.enabled !== saved.enabled ||
    draft.localFastPathEnabled !== saved.localFastPathEnabled ||
    draft.baseUrl.trim() !== saved.baseUrl ||
    draft.model.trim() !== saved.model ||
    draft.apiKey.trim().length > 0 ||
    draft.timeoutMs.trim() !== String(saved.timeoutMs) ||
    draft.instantVerifyThreshold.trim() !== String(saved.instantVerifyThreshold) ||
    draft.securityAlertThreshold.trim() !== String(saved.securityAlertThreshold) ||
    draft.routeSecurityAlerts !== saved.routeSecurityAlerts ||
    draft.proxyMode !== saved.proxyMode ||
    (draft.proxyMode === 'custom' && draft.proxyUrl.trim() !== (saved.proxyUrl ?? ''))
  );
}

export function validateSystemOneDraft(draft: SystemOneDraft): SystemOneFieldErrors {
  const errors: SystemOneFieldErrors = {};
  const baseUrl = draft.baseUrl.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) {
    errors.baseUrl = 'hub.ai.fastPath.error.baseUrl';
  }
  if (draft.model.trim().length === 0) {
    errors.model = 'hub.ai.fastPath.error.model';
  }
  if (parseTimeoutMs(draft.timeoutMs) === null) {
    errors.timeoutMs = 'hub.ai.fastPath.error.timeoutMs';
  }
  if (parseUnitThreshold(draft.instantVerifyThreshold) === null) {
    errors.instantVerifyThreshold = 'hub.ai.fastPath.error.threshold';
  }
  if (parseUnitThreshold(draft.securityAlertThreshold) === null) {
    errors.securityAlertThreshold = 'hub.ai.fastPath.error.threshold';
  }
  if (draft.proxyMode === 'custom' && draft.proxyUrl.trim().length === 0) {
    errors.proxyUrl = 'hub.ai.fastPath.error.proxyUrl';
  }
  return errors;
}

export function toSystemOnePayload(draft: SystemOneDraft): SystemOneSettingsInput {
  const timeoutMs = parseTimeoutMs(draft.timeoutMs);
  const instantVerifyThreshold = parseUnitThreshold(draft.instantVerifyThreshold);
  const securityAlertThreshold = parseUnitThreshold(draft.securityAlertThreshold);
  const trimmedKey = draft.apiKey.trim();
  const payload: SystemOneSettingsInput = {
    enabled: draft.enabled,
    localFastPathEnabled: draft.localFastPathEnabled,
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    timeoutMs: timeoutMs ?? SYSTEM_ONE_DEFAULTS.timeoutMs,
    instantVerifyThreshold: instantVerifyThreshold ?? SYSTEM_ONE_DEFAULTS.instantVerifyThreshold,
    securityAlertThreshold: securityAlertThreshold ?? SYSTEM_ONE_DEFAULTS.securityAlertThreshold,
    routeSecurityAlerts: draft.routeSecurityAlerts,
    proxyMode: draft.proxyMode,
    proxyUrl: draft.proxyMode === 'custom' ? draft.proxyUrl.trim() : null,
  };
  if (trimmedKey.length > 0) {
    payload.apiKey = trimmedKey;
  }
  return payload;
}

export function toSystemOneProbePayload(draft: SystemOneDraft): SystemOneProbeRequest {
  const timeoutMs = parseTimeoutMs(draft.timeoutMs);
  return {
    ...(timeoutMs !== null ? { timeoutMs } : {}),
  };
}

export function formatProbability(value: number): string {
  return value.toFixed(2);
}
