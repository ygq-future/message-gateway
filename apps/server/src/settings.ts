import {
  GLOBAL_PROXY_AAD,
  decryptSecret,
  decryptStoredProxyUrl,
  encryptSecret,
  encryptStoredProxyUrl,
} from '@mg/shared';
import {
  GLOBAL_PROXY_SETTING_KEY,
  normalizeHttpProxyUrl,
  preserveRedactedProxyUrl,
  proxyModeOf,
  proxyModeSchema,
  redactProxyCredentials,
  resolveProxyPatch,
  type ProxyMode,
} from '@mg/shared/proxy';
import { eq } from 'drizzle-orm';
import {
  AUDIT_RETENTION_OPTIONS,
  DEFAULT_AUDIT_RETENTION_DAYS,
  DEFAULT_INTERNAL_MAIL_RETENTION_DAYS,
  INTERNAL_MAIL_RETENTION_DAYS_MAX,
  SYSTEM_ONE_DEFAULTS,
  defaultGuardSettings,
  guardSettingsSchema,
  isLocalSystemOneUrl,
  systemOneSettingsInputSchema,
  type GuardSettings,
  type SystemOneSettingsInput,
  type SystemOneSettingsView,
  type SystemOneTestState,
} from '@mg/shared/contracts';
import type { WebhookHubDbHandle } from './db';
import { systemSettings } from './db/schema';

export const OUTBOUND_PROXY_SETTING_KEY = GLOBAL_PROXY_SETTING_KEY;
export const AUDIT_RETENTION_SETTING_KEY = 'audit.retentionDays';
export const GUARD_SETTINGS_SETTING_KEY = 'guard.settings';
export const SYSTEM_ONE_SETTING_KEY = 'ai.systemOne';
const SYSTEM_ONE_API_KEY_AAD = 'mg:systemone:api-key:v1';
const SYSTEM_ONE_PROXY_AAD = 'mg:systemone:proxy:v1';
export const INTERNAL_MAIL_RETAIN_RAW_SETTING_KEY = 'internalMail.retainRawPayload';
export const INTERNAL_MAIL_RETENTION_DAYS_SETTING_KEY = 'internalMail.rawRetentionDays';
export interface InternalMailRetention {
  retainRawPayload: boolean;
  rawRetentionDays: number;
  sourceSpecific?: boolean;
}

export class SettingValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SettingValidationError';
  }
}

export function readSetting(handle: WebhookHubDbHandle, key: string): unknown {
  const row = handle.db.select().from(systemSettings).where(eq(systemSettings.key, key)).get();
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson);
  } catch {
    return undefined;
  }
}

export function writeSetting(
  handle: WebhookHubDbHandle,
  key: string,
  value: unknown,
  nowMs: number,
): void {
  const updatedAt = new Date(nowMs).toISOString();
  const valueJson = JSON.stringify(value);
  handle.db
    .insert(systemSettings)
    .values({ key, valueJson, updatedAt })
    .onConflictDoUpdate({ target: systemSettings.key, set: { valueJson, updatedAt } })
    .run();
}

/** Accepts only absolute http(s) proxy URLs; empty means "no proxy". */
export function normalizeProxyUrl(raw: string): string {
  const normalized = normalizeHttpProxyUrl(raw);
  if (normalized === null) {
    throw new SettingValidationError('Proxy URL must be a valid http or https URL');
  }
  return normalized;
}

/** Persisted global outbound proxy; absent, empty or unreadable rows mean a direct connection. */
export function getDefaultProxyUrl(handle: WebhookHubDbHandle, encryptKey?: string): string | null {
  const value = readSetting(handle, OUTBOUND_PROXY_SETTING_KEY);
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const decrypted = decryptStoredProxyUrl(value, encryptKey, GLOBAL_PROXY_AAD);
  if (!decrypted) return null;
  try {
    return normalizeProxyUrl(decrypted);
  } catch {
    return null;
  }
}

/** Stores the global proxy encrypted when `encryptKey` is provided; `null` or blank clears it. */
export function setDefaultProxyUrl(
  handle: WebhookHubDbHandle,
  raw: string | null,
  nowMs = Date.now(),
  encryptKey?: string,
): string | null {
  const normalized = raw === null || raw.trim().length === 0 ? null : normalizeProxyUrl(raw);
  const stored =
    normalized && encryptKey
      ? encryptStoredProxyUrl(normalized, encryptKey, GLOBAL_PROXY_AAD)
      : normalized;
  writeSetting(handle, OUTBOUND_PROXY_SETTING_KEY, stored, nowMs);
  return normalized;
}

export function getAuditRetentionDays(handle: WebhookHubDbHandle): number {
  const value = readSetting(handle, AUDIT_RETENTION_SETTING_KEY);
  if (typeof value === 'number' && (AUDIT_RETENTION_OPTIONS as readonly number[]).includes(value)) {
    return value;
  }
  return DEFAULT_AUDIT_RETENTION_DAYS;
}

export function setAuditRetentionDays(
  handle: WebhookHubDbHandle,
  days: number,
  nowMs = Date.now(),
): number {
  if (!(AUDIT_RETENTION_OPTIONS as readonly number[]).includes(days)) {
    throw new SettingValidationError(
      `Audit retention must be one of ${AUDIT_RETENTION_OPTIONS.join(', ')} days`,
    );
  }
  writeSetting(handle, AUDIT_RETENTION_SETTING_KEY, days, nowMs);
  return days;
}

/**
 * Raw-payload retention for internal Mail Collector events is isolated from external source keys:
 * an external source that happens to share `sourceKey` can never change mail privacy behaviour.
 */
export function getInternalMailRetention(
  handle: WebhookHubDbHandle,
  sourceKey?: string,
): InternalMailRetention {
  const retainRawPayload = readSetting(handle, INTERNAL_MAIL_RETAIN_RAW_SETTING_KEY);
  if (retainRawPayload === undefined) {
    const policies = readSetting(handle, 'internalMail.sourceRetention');
    if (policies && typeof policies === 'object') {
      if (sourceKey === undefined)
        return {
          sourceSpecific: true,
          retainRawPayload: false,
          rawRetentionDays: DEFAULT_INTERNAL_MAIL_RETENTION_DAYS,
        };
      const days: unknown = Object.hasOwn(policies, sourceKey)
        ? Reflect.get(policies, sourceKey)
        : undefined;
      if (
        typeof days === 'number' &&
        Number.isInteger(days) &&
        days >= 1 &&
        days <= INTERNAL_MAIL_RETENTION_DAYS_MAX
      ) {
        return { retainRawPayload: true, rawRetentionDays: days };
      }
      return { retainRawPayload: false, rawRetentionDays: DEFAULT_INTERNAL_MAIL_RETENTION_DAYS };
    }
  }
  const rawRetentionDays = readSetting(handle, INTERNAL_MAIL_RETENTION_DAYS_SETTING_KEY);
  const validDays =
    typeof rawRetentionDays === 'number' &&
    Number.isInteger(rawRetentionDays) &&
    rawRetentionDays >= 1 &&
    rawRetentionDays <= INTERNAL_MAIL_RETENTION_DAYS_MAX;
  return {
    retainRawPayload: retainRawPayload !== false,
    rawRetentionDays: validDays ? rawRetentionDays : DEFAULT_INTERNAL_MAIL_RETENTION_DAYS,
  };
}

export function setInternalMailRetention(
  handle: WebhookHubDbHandle,
  retention: InternalMailRetention,
  nowMs = Date.now(),
): InternalMailRetention {
  if (
    !Number.isInteger(retention.rawRetentionDays) ||
    retention.rawRetentionDays < 1 ||
    retention.rawRetentionDays > INTERNAL_MAIL_RETENTION_DAYS_MAX
  ) {
    throw new SettingValidationError(
      `Internal mail retention must be between 1 and ${INTERNAL_MAIL_RETENTION_DAYS_MAX} days`,
    );
  }
  handle.db.transaction((tx) => {
    const updatedAt = new Date(nowMs).toISOString();
    for (const [key, value] of [
      [INTERNAL_MAIL_RETAIN_RAW_SETTING_KEY, retention.retainRawPayload],
      [INTERNAL_MAIL_RETENTION_DAYS_SETTING_KEY, retention.rawRetentionDays],
    ] as const) {
      const valueJson = JSON.stringify(value);
      tx.insert(systemSettings)
        .values({ key, valueJson, updatedAt })
        .onConflictDoUpdate({ target: systemSettings.key, set: { valueJson, updatedAt } })
        .run();
    }
    tx.delete(systemSettings).where(eq(systemSettings.key, 'internalMail.sourceRetention')).run();
  });
  return retention;
}

/**
 * Reads persisted AstrLink Guard settings field by field so a schema revision never discards a
 * valid operator choice. Older rows may carry fields that no longer exist; only supported fields
 * survive, and any invalid field falls back to its own safe default. Bounds stay defined once, by
 * the shared schema.
 */
function readGuardSettings(value: unknown): GuardSettings {
  if (typeof value !== 'object' || value === null) return { ...defaultGuardSettings };
  const record = value as Record<string, unknown>;
  const { enabled, threshold, idleMs, skipLabels, remoteUrl } = guardSettingsSchema.shape;
  const parsedEnabled = enabled.safeParse(record.enabled);
  const parsedThreshold = threshold.safeParse(record.threshold);
  const parsedIdleMs = idleMs.safeParse(record.idleMs);
  const skipped = skipLabels.safeParse(record.skipLabels);
  const parsedRemoteUrl = remoteUrl.safeParse(record.remoteUrl);
  return {
    enabled: parsedEnabled.success ? parsedEnabled.data : defaultGuardSettings.enabled,
    threshold: parsedThreshold.success ? parsedThreshold.data : defaultGuardSettings.threshold,
    idleMs: parsedIdleMs.success ? parsedIdleMs.data : defaultGuardSettings.idleMs,
    ...(skipped.success && skipped.data ? { skipLabels: skipped.data } : {}),
    ...(parsedRemoteUrl.success && parsedRemoteUrl.data ? { remoteUrl: parsedRemoteUrl.data } : {}),
  };
}

/** Persisted AstrLink Guard settings; absent or unreadable rows use the safe defaults. */
export function getGuardSettings(handle: WebhookHubDbHandle): GuardSettings {
  return readGuardSettings(readSetting(handle, GUARD_SETTINGS_SETTING_KEY));
}

/** Writes only the current schema fields; removed settings never persist. */
export function setGuardSettings(
  handle: WebhookHubDbHandle,
  settings: GuardSettings,
  nowMs = Date.now(),
): GuardSettings {
  const parsed = guardSettingsSchema.parse(settings);
  writeSetting(handle, GUARD_SETTINGS_SETTING_KEY, parsed, nowMs);
  return parsed;
}

export class SystemOneNotReadyError extends Error {
  constructor(
    message: string,
    readonly code: 'api_key_required' | 'probe_required',
  ) {
    super(message);
    this.name = 'SystemOneNotReadyError';
  }
}

export interface SystemOneRuntimeConfig {
  enabled: boolean;
  localFastPathEnabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
  instantVerifyThreshold: number;
  securityAlertThreshold: number;
  routeSecurityAlerts: boolean;
  proxyMode: ProxyMode;
  proxyUrl: string | null;
  configVersion: number;
  probeSeq: number;
  lastTestStatus: 'ok' | 'failed' | null;
  lastTestConfigVersion: number | null;
  lastTestAt: string | null;
  lastTestLatencyMs: number | null;
  lastTestModel: string | null;
  lastTestError: string | null;
  testState: SystemOneTestState;
  qualified: boolean;
}

function readStoredSystemOneRaw(handle: WebhookHubDbHandle): Record<string, unknown> {
  const value = readSetting(handle, SYSTEM_ONE_SETTING_KEY);
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function readPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function computeSystemOneTestState(
  configVersion: number,
  lastTestStatus: 'ok' | 'failed' | null,
  lastTestConfigVersion: number | null,
): SystemOneTestState {
  if (lastTestStatus === null || lastTestConfigVersion === null) return 'untested';
  if (lastTestConfigVersion !== configVersion) return 'stale';
  return lastTestStatus === 'ok' ? 'passed' : 'failed';
}

/**
 * Loads System One settings with optional secret decryption. Unreadable encrypted values degrade
 * to `null` rather than throwing so event routing stays fail-open.
 */
export function getSystemOneConfig(
  handle: WebhookHubDbHandle,
  encryptKey?: string,
): SystemOneRuntimeConfig {
  const record = readStoredSystemOneRaw(handle);
  const shape = systemOneSettingsInputSchema.shape;
  const enabled = shape.enabled.safeParse(record.enabled);
  const localFastPathEnabled = shape.localFastPathEnabled.safeParse(record.localFastPathEnabled);
  const baseUrl = shape.baseUrl.safeParse(record.baseUrl);
  const model = shape.model.safeParse(record.model);
  const timeoutMs = shape.timeoutMs.safeParse(record.timeoutMs);
  const instantVerifyThreshold = shape.instantVerifyThreshold.safeParse(
    record.instantVerifyThreshold,
  );
  const securityAlertThreshold = shape.securityAlertThreshold.safeParse(
    record.securityAlertThreshold,
  );
  const routeSecurityAlerts = shape.routeSecurityAlerts.safeParse(record.routeSecurityAlerts);
  const storedProxy =
    typeof record.proxyUrl === 'string' && record.proxyUrl.trim().length > 0
      ? decryptStoredProxyUrl(record.proxyUrl, encryptKey, SYSTEM_ONE_PROXY_AAD)
      : null;
  const parsedProxyMode = proxyModeSchema.safeParse(record.proxyMode);
  const proxyMode = parsedProxyMode.success
    ? parsedProxyMode.data
    : proxyModeOf({ proxyUrl: storedProxy });

  let apiKey: string | null = null;
  if (typeof record.apiKeyEnc === 'string' && record.apiKeyEnc.length > 0 && encryptKey) {
    try {
      const decrypted = decryptSecret(record.apiKeyEnc, encryptKey, SYSTEM_ONE_API_KEY_AAD);
      apiKey = decrypted.trim().length > 0 ? decrypted.trim() : null;
    } catch {
      apiKey = null;
    }
  }

  const effectiveBaseUrl =
    baseUrl.success && baseUrl.data !== undefined ? baseUrl.data : SYSTEM_ONE_DEFAULTS.baseUrl;
  const configVersion = readPositiveInt(record.configVersion, 1);
  const probeSeq = readPositiveInt(record.probeSeq, 0);
  const lastTestStatus =
    record.lastTestStatus === 'ok' || record.lastTestStatus === 'failed'
      ? record.lastTestStatus
      : null;
  const lastTestConfigVersion =
    typeof record.lastTestConfigVersion === 'number' &&
    Number.isInteger(record.lastTestConfigVersion)
      ? record.lastTestConfigVersion
      : null;
  const testState = computeSystemOneTestState(configVersion, lastTestStatus, lastTestConfigVersion);
  const hasAuthOrLocal = Boolean(apiKey) || isLocalSystemOneUrl(effectiveBaseUrl);
  const qualified = testState === 'passed' && hasAuthOrLocal;

  return {
    enabled:
      enabled.success && enabled.data !== undefined ? enabled.data : SYSTEM_ONE_DEFAULTS.enabled,
    localFastPathEnabled:
      localFastPathEnabled.success && localFastPathEnabled.data !== undefined
        ? localFastPathEnabled.data
        : SYSTEM_ONE_DEFAULTS.localFastPathEnabled,
    baseUrl: effectiveBaseUrl,
    model: model.success && model.data !== undefined ? model.data : SYSTEM_ONE_DEFAULTS.model,
    apiKey,
    timeoutMs:
      timeoutMs.success && timeoutMs.data !== undefined
        ? timeoutMs.data
        : SYSTEM_ONE_DEFAULTS.timeoutMs,
    instantVerifyThreshold:
      instantVerifyThreshold.success && instantVerifyThreshold.data !== undefined
        ? instantVerifyThreshold.data
        : SYSTEM_ONE_DEFAULTS.instantVerifyThreshold,
    securityAlertThreshold:
      securityAlertThreshold.success && securityAlertThreshold.data !== undefined
        ? securityAlertThreshold.data
        : SYSTEM_ONE_DEFAULTS.securityAlertThreshold,
    routeSecurityAlerts:
      routeSecurityAlerts.success && routeSecurityAlerts.data !== undefined
        ? routeSecurityAlerts.data
        : SYSTEM_ONE_DEFAULTS.routeSecurityAlerts,
    proxyMode,
    proxyUrl: proxyMode === 'custom' ? storedProxy : null,
    configVersion,
    probeSeq,
    lastTestStatus,
    lastTestConfigVersion,
    lastTestAt: typeof record.lastTestAt === 'string' ? record.lastTestAt : null,
    lastTestLatencyMs:
      typeof record.lastTestLatencyMs === 'number' && Number.isFinite(record.lastTestLatencyMs)
        ? record.lastTestLatencyMs
        : null,
    lastTestModel: typeof record.lastTestModel === 'string' ? record.lastTestModel : null,
    lastTestError: typeof record.lastTestError === 'string' ? record.lastTestError : null,
    testState,
    qualified,
  };
}

export function toSystemOneSettingsView(config: SystemOneRuntimeConfig): SystemOneSettingsView {
  return {
    enabled: config.enabled,
    localFastPathEnabled: config.localFastPathEnabled,
    baseUrl: config.baseUrl,
    model: config.model,
    hasApiKey: Boolean(config.apiKey),
    timeoutMs: config.timeoutMs,
    instantVerifyThreshold: config.instantVerifyThreshold,
    securityAlertThreshold: config.securityAlertThreshold,
    routeSecurityAlerts: config.routeSecurityAlerts,
    proxyMode: config.proxyMode,
    proxyUrl: config.proxyUrl ? redactProxyCredentials(config.proxyUrl) : null,
    configVersion: config.configVersion,
    testState: config.testState,
    qualified: config.qualified,
    lastTestAt: config.lastTestAt,
    lastTestLatencyMs: config.lastTestLatencyMs,
    lastTestModel: config.lastTestModel,
    lastTestError: config.lastTestError,
  };
}

/**
 * Merges and persists System One settings with encrypted API key and proxy URL.
 * Mirrors Chat AI readiness: changing connection fields bumps `configVersion` (invalidating the
 * previous probe and auto-disabling Layer 1), and enabling Layer 1 requires a passing probe for
 * the current configuration (plus an API key for non-loopback endpoints).
 */
export function setSystemOneConfig(
  handle: WebhookHubDbHandle,
  patch: SystemOneSettingsInput,
  encryptKey: string,
  nowMs = Date.now(),
): SystemOneRuntimeConfig {
  const parsed = systemOneSettingsInputSchema.parse(patch);
  const existingRaw = readStoredSystemOneRaw(handle);
  const existing = getSystemOneConfig(handle, encryptKey);

  const incomingProxy =
    parsed.proxyUrl !== undefined
      ? preserveRedactedProxyUrl(parsed.proxyUrl, existing.proxyUrl)
      : undefined;
  const resolvedProxy = resolveProxyPatch(
    { proxyMode: existing.proxyMode, proxyUrl: existing.proxyUrl },
    {
      ...(parsed.proxyMode !== undefined ? { proxyMode: parsed.proxyMode } : {}),
      ...(incomingProxy !== undefined ? { proxyUrl: incomingProxy } : {}),
    },
  );
  if (!resolvedProxy.ok) {
    throw new SettingValidationError(resolvedProxy.error);
  }

  let apiKeyEnc: string | null =
    typeof existingRaw.apiKeyEnc === 'string' && existingRaw.apiKeyEnc.length > 0
      ? existingRaw.apiKeyEnc
      : null;
  let nextApiKey = existing.apiKey;
  let apiKeyChanged = false;
  if (parsed.clearApiKey) {
    apiKeyChanged = apiKeyEnc !== null || nextApiKey !== null;
    apiKeyEnc = null;
    nextApiKey = null;
  } else if (parsed.apiKey !== undefined && parsed.apiKey.length > 0) {
    apiKeyChanged = parsed.apiKey !== existing.apiKey;
    apiKeyEnc = encryptSecret(parsed.apiKey, encryptKey, SYSTEM_ONE_API_KEY_AAD);
    nextApiKey = parsed.apiKey;
  }

  const nextBaseUrl = parsed.baseUrl ?? existing.baseUrl;
  const nextModel = parsed.model ?? existing.model;
  const connectionChanged =
    nextBaseUrl !== existing.baseUrl ||
    nextModel !== existing.model ||
    apiKeyChanged ||
    resolvedProxy.proxyMode !== existing.proxyMode ||
    resolvedProxy.proxyUrl !== existing.proxyUrl;

  const nextConfigVersion = connectionChanged ? existing.configVersion + 1 : existing.configVersion;
  const nextTestState = computeSystemOneTestState(
    nextConfigVersion,
    existing.lastTestStatus,
    existing.lastTestConfigVersion,
  );
  const nextQualified =
    nextTestState === 'passed' && (Boolean(nextApiKey) || isLocalSystemOneUrl(nextBaseUrl));

  let nextEnabled = parsed.enabled ?? (connectionChanged ? false : existing.enabled);
  if (nextEnabled) {
    if (!isLocalSystemOneUrl(nextBaseUrl) && !nextApiKey) {
      throw new SystemOneNotReadyError(
        'Remote System One endpoint requires an API Key before enabling.',
        'api_key_required',
      );
    }
    if (!nextQualified) {
      throw new SystemOneNotReadyError(
        'Run and pass the System One connectivity probe for the current configuration before enabling.',
        'probe_required',
      );
    }
  } else if (!nextQualified) {
    nextEnabled = false;
  }

  const stored = {
    enabled: nextEnabled,
    localFastPathEnabled: parsed.localFastPathEnabled ?? existing.localFastPathEnabled,
    baseUrl: nextBaseUrl,
    model: nextModel,
    apiKeyEnc,
    timeoutMs: parsed.timeoutMs ?? existing.timeoutMs,
    instantVerifyThreshold: parsed.instantVerifyThreshold ?? existing.instantVerifyThreshold,
    securityAlertThreshold: parsed.securityAlertThreshold ?? existing.securityAlertThreshold,
    routeSecurityAlerts: parsed.routeSecurityAlerts ?? existing.routeSecurityAlerts,
    proxyMode: resolvedProxy.proxyMode,
    proxyUrl: resolvedProxy.proxyUrl
      ? encryptStoredProxyUrl(resolvedProxy.proxyUrl, encryptKey, SYSTEM_ONE_PROXY_AAD)
      : null,
    configVersion: nextConfigVersion,
    probeSeq: existing.probeSeq,
    lastTestStatus: existing.lastTestStatus,
    lastTestConfigVersion: existing.lastTestConfigVersion,
    lastTestAt: existing.lastTestAt,
    lastTestLatencyMs: existing.lastTestLatencyMs,
    lastTestModel: existing.lastTestModel,
    lastTestError: existing.lastTestError,
  };
  writeSetting(handle, SYSTEM_ONE_SETTING_KEY, stored, nowMs);
  return getSystemOneConfig(handle, encryptKey);
}

export function beginSystemOneProbe(
  handle: WebhookHubDbHandle,
  nowMs = Date.now(),
): { probeSeq: number; configVersion: number } {
  const raw = readStoredSystemOneRaw(handle);
  const configVersion = readPositiveInt(raw.configVersion, 1);
  const probeSeq = readPositiveInt(raw.probeSeq, 0) + 1;
  writeSetting(handle, SYSTEM_ONE_SETTING_KEY, { ...raw, configVersion, probeSeq }, nowMs);
  return { probeSeq, configVersion };
}

export function recordSystemOneProbeResult(
  handle: WebhookHubDbHandle,
  input: {
    probeSeq: number;
    configVersion: number;
    ok: boolean;
    model?: string;
    error?: string;
    latencyMs: number;
    testedAtMs: number;
  },
): { applied: boolean } {
  const raw = readStoredSystemOneRaw(handle);
  const currentVersion = readPositiveInt(raw.configVersion, 1);
  const currentSeq = readPositiveInt(raw.probeSeq, 0);
  if (currentVersion !== input.configVersion || currentSeq !== input.probeSeq) {
    return { applied: false };
  }
  writeSetting(
    handle,
    SYSTEM_ONE_SETTING_KEY,
    {
      ...raw,
      lastTestStatus: input.ok ? 'ok' : 'failed',
      lastTestConfigVersion: input.configVersion,
      lastTestAt: new Date(input.testedAtMs).toISOString(),
      lastTestLatencyMs: Math.max(0, Math.round(input.latencyMs)),
      lastTestModel: input.ok ? (input.model ?? null) : null,
      lastTestError: input.ok ? null : (input.error ?? 'Probe failed'),
    },
    input.testedAtMs,
  );
  return { applied: true };
}
