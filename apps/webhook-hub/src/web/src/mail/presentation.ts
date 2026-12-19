import { drawerDraftsEqual } from '@mg/ui';
import type { TranslateFn, TranslationKey } from '@mg/ui';
import { MAIL_ACCOUNT_DEFAULTS, MAIL_ACCOUNT_LIMITS } from '@mg/shared/defaults';
import {
  CollectorApiError,
  type FirstSyncPolicy,
  type MailAccount,
  type MailAccountInput,
  type MailAccountUpdate,
  type MailProviderPreset,
  type MailProviderPresetId,
  type MailProxyMode,
  type OutboxEntry,
  type OutboxHubStatus,
  type OutboxStatus,
  type PollLogStatus,
} from './api';

export interface AccountFormState {
  name: string;
  providerPreset: MailProviderPresetId;
  emailAddress: string;
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  username: string;
  password: string;
  proxyMode: MailProxyMode;
  proxyUrl: string;
  folders: string[];
  pollIntervalSeconds: string;
  firstSyncPolicy: FirstSyncPolicy;
  latestN: string;
  bodyMaxChars: string;
  enabled: boolean;
}

export type AccountFormIssue =
  | 'required'
  | 'invalidPort'
  | 'invalidPollInterval'
  | 'invalidLatestN'
  | 'invalidBodyMaxChars'
  | 'invalidProxyUrl'
  | 'noFolders';

export function emptyAccountForm(): AccountFormState {
  return {
    name: '',
    providerPreset: MAIL_ACCOUNT_DEFAULTS.providerPreset,
    emailAddress: '',
    imapHost: '',
    imapPort: String(MAIL_ACCOUNT_DEFAULTS.imapPort),
    imapSecure: MAIL_ACCOUNT_DEFAULTS.imapSecure,
    username: '',
    password: '',
    proxyMode: MAIL_ACCOUNT_DEFAULTS.proxyMode,
    proxyUrl: '',
    folders: [...MAIL_ACCOUNT_DEFAULTS.folders],
    pollIntervalSeconds: String(MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds),
    firstSyncPolicy: MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy,
    latestN: String(MAIL_ACCOUNT_DEFAULTS.latestN),
    bodyMaxChars: String(MAIL_ACCOUNT_DEFAULTS.bodyMaxChars),
    enabled: MAIL_ACCOUNT_DEFAULTS.enabled,
  };
}

export function normalizeFormSecret(providerPreset: MailProviderPresetId, secret: string): string {
  const trimmed = secret.trim();
  return providerPreset === 'gmail' ? trimmed.replace(/\s+/g, '') : trimmed;
}

/** Consumer domains whose provider preset can be inferred without asking the user. */
const PRESET_BY_EMAIL_DOMAIN: Record<string, MailProviderPresetId> = {
  'gmail.com': 'gmail',
  'googlemail.com': 'gmail',
  'qq.com': 'qq',
  'foxmail.com': 'qq',
  '163.com': 'mail_163',
  '126.com': 'mail_163',
  'yeah.net': 'mail_163',
  'icloud.com': 'icloud',
  'me.com': 'icloud',
  'mac.com': 'icloud',
  'outlook.com': 'outlook',
  'hotmail.com': 'outlook',
  'live.com': 'outlook',
  'msn.com': 'outlook',
};

export function inferPresetFromEmail(emailAddress: string): MailProviderPresetId | null {
  const at = emailAddress.lastIndexOf('@');
  if (at < 0) return null;
  const domain = emailAddress
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return PRESET_BY_EMAIL_DOMAIN[domain] ?? null;
}

/**
 * Fills the email-derived defaults while leaving anything the user typed by hand intact.
 * A name/username still equal to the previous address (or its local part) is considered
 * derived and follows the new address; an edited value is preserved. When presets are
 * supplied, a recognized consumer domain also selects its preset unless the current
 * IMAP server was edited away from that preset's default.
 */
export function applyEmailToForm(
  form: AccountFormState,
  emailAddress: string,
  presets?: ReadonlyArray<MailProviderPreset>,
): AccountFormState {
  const previousEmail = form.emailAddress.trim();
  const previousLocal = previousEmail.includes('@')
    ? previousEmail.slice(0, previousEmail.indexOf('@'))
    : previousEmail;
  const currentName = form.name.trim();
  const currentUsername = form.username.trim();
  const nameIsDerived =
    currentName.length === 0 || currentName === previousEmail || currentName === previousLocal;
  const usernameIsDerived =
    currentUsername.length === 0 ||
    currentUsername === previousEmail ||
    currentUsername === previousLocal;
  const next: AccountFormState = {
    ...form,
    emailAddress,
    name: nameIsDerived ? emailAddress : form.name,
    username: usernameIsDerived ? emailAddress : form.username,
  };

  if (!presets) return next;
  const inferredId = inferPresetFromEmail(emailAddress);
  if (inferredId === null || inferredId === form.providerPreset) return next;
  const currentPreset = presets.find((preset) => preset.id === form.providerPreset);
  const serverIsPresetDefault = form.imapHost.trim() === (currentPreset?.host ?? '');
  if (!serverIsPresetDefault) return next;
  const inferredPreset = presets.find((preset) => preset.id === inferredId);
  return inferredPreset ? applyPresetToForm(next, inferredPreset) : next;
}

export function accountToForm(account: MailAccount): AccountFormState {
  return {
    name: account.name,
    providerPreset: account.providerPreset,
    emailAddress: account.emailAddress,
    imapHost: account.imapHost,
    imapPort: String(account.imapPort),
    imapSecure: account.imapSecure,
    username: account.username,
    password: '',
    proxyMode: account.proxyMode,
    proxyUrl: account.proxyUrl ?? '',
    folders: [...account.folders],
    pollIntervalSeconds: String(account.pollIntervalSeconds),
    firstSyncPolicy: account.firstSyncPolicy,
    latestN: String(account.latestN),
    bodyMaxChars: String(account.bodyMaxChars),
    enabled: account.enabled,
  };
}

/** Fills IMAP connection defaults from a provider preset while keeping the rest of the draft. */
export function applyPresetToForm(
  form: AccountFormState,
  preset: MailProviderPreset,
): AccountFormState {
  return {
    ...form,
    providerPreset: preset.id,
    imapHost: preset.host,
    imapPort: String(preset.port),
    imapSecure: preset.secure,
  };
}

function parseInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) ? value : null;
}

/** Same HTTP/HTTPS contract the server enforces for global and account proxy URLs. */
export function isValidProxyUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Hides userinfo so a proxy hint never exposes credentials embedded in the URL. */
export function redactProxyUrlCredentials(value: string): string {
  return value.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1***@');
}

export function validateAccountForm(
  form: AccountFormState,
  options: { requirePassword: boolean },
): AccountFormIssue | null {
  if (
    form.emailAddress.trim().length === 0 ||
    form.imapHost.trim().length === 0 ||
    (options.requirePassword &&
      normalizeFormSecret(form.providerPreset, form.password).length === 0)
  ) {
    return 'required';
  }
  const port = parseInteger(form.imapPort);
  if (
    port === null ||
    port < MAIL_ACCOUNT_LIMITS.imapPortMin ||
    port > MAIL_ACCOUNT_LIMITS.imapPortMax
  ) {
    return 'invalidPort';
  }
  const interval = parseInteger(form.pollIntervalSeconds);
  if (
    interval === null ||
    interval < MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMin ||
    interval > MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMax
  ) {
    return 'invalidPollInterval';
  }
  if (form.firstSyncPolicy === 'latest_n') {
    const latestN = parseInteger(form.latestN);
    if (
      latestN === null ||
      latestN < MAIL_ACCOUNT_LIMITS.latestNMin ||
      latestN > MAIL_ACCOUNT_LIMITS.latestNMax
    ) {
      return 'invalidLatestN';
    }
  }
  const bodyMaxChars = parseInteger(form.bodyMaxChars);
  if (
    bodyMaxChars === null ||
    bodyMaxChars < MAIL_ACCOUNT_LIMITS.bodyMaxCharsMin ||
    bodyMaxChars > MAIL_ACCOUNT_LIMITS.bodyMaxCharsMax
  ) {
    return 'invalidBodyMaxChars';
  }
  if (form.proxyMode === 'custom' && !isValidProxyUrl(form.proxyUrl)) return 'invalidProxyUrl';
  if (form.folders.length === 0) return 'noFolders';
  return null;
}

function numericFields(form: AccountFormState) {
  return {
    imapPort: parseInteger(form.imapPort) ?? MAIL_ACCOUNT_DEFAULTS.imapPort,
    pollIntervalSeconds:
      parseInteger(form.pollIntervalSeconds) ?? MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds,
    latestN: parseInteger(form.latestN) ?? MAIL_ACCOUNT_DEFAULTS.latestN,
    bodyMaxChars: parseInteger(form.bodyMaxChars) ?? MAIL_ACCOUNT_DEFAULTS.bodyMaxChars,
  };
}

export function buildCreatePayload(form: AccountFormState): MailAccountInput {
  const emailAddress = form.emailAddress.trim();
  return {
    name: form.name.trim() || emailAddress,
    providerPreset: form.providerPreset,
    emailAddress,
    imapHost: form.imapHost.trim(),
    imapSecure: form.imapSecure,
    username: form.username.trim() || emailAddress,
    password: normalizeFormSecret(form.providerPreset, form.password),
    proxyMode: form.proxyMode,
    proxyUrl: form.proxyMode === 'custom' ? form.proxyUrl.trim() : null,
    folders: [...form.folders],
    firstSyncPolicy: form.firstSyncPolicy,
    enabled: form.enabled,
    ...numericFields(form),
  };
}

export function buildUpdatePayload(form: AccountFormState): MailAccountUpdate {
  const emailAddress = form.emailAddress.trim();
  const password = normalizeFormSecret(form.providerPreset, form.password);
  return {
    name: form.name.trim() || emailAddress,
    providerPreset: form.providerPreset,
    emailAddress,
    imapHost: form.imapHost.trim(),
    imapSecure: form.imapSecure,
    username: form.username.trim() || emailAddress,
    ...(password.length > 0 ? { password: password } : {}),
    proxyMode: form.proxyMode,
    proxyUrl: form.proxyMode === 'custom' ? form.proxyUrl.trim() : null,
    folders: [...form.folders],
    firstSyncPolicy: form.firstSyncPolicy,
    enabled: form.enabled,
    ...numericFields(form),
  };
}

export function toggleFolder(
  folders: readonly string[],
  folder: string,
  checked: boolean,
): string[] {
  if (checked) {
    return folders.includes(folder) ? [...folders] : [...folders, folder];
  }
  return folders.filter((item) => item !== folder);
}

/** Failure codes whose server text is not actionable enough for operators. */
type CollectorErrorKey = 'collector.errors.timeout' | 'collector.errors.proxyError';

const IMAP_FAILURE_KEYS: Record<string, CollectorErrorKey> = {
  timeout: 'collector.errors.timeout',
  proxy_error: 'collector.errors.proxyError',
};

export function imapFailureText(t: TranslateFn, err: unknown): string {
  const code = err instanceof CollectorApiError ? err.code : undefined;
  const key = code ? IMAP_FAILURE_KEYS[code] : undefined;
  if (key) return t(key);
  return err instanceof Error ? err.message : String(err);
}

export function localizedImapError(
  t: TranslateFn,
  code: string | null | undefined,
  fallback: string | null,
): string | null {
  if (!code) return fallback;
  const key = IMAP_FAILURE_KEYS[code];
  return key ? t(key) : fallback;
}

export function providerLabel(
  presets: ReadonlyArray<MailProviderPreset>,
  id: MailProviderPresetId,
): string {
  return presets.find((preset) => preset.id === id)?.label ?? id;
}

export function pollStatusTone(
  status: PollLogStatus,
): 'success' | 'warning' | 'danger' | 'neutral' {
  switch (status) {
    case 'success':
      return 'success';
    case 'baseline':
      return 'neutral';
    case 'uidvalidity_reset':
      return 'warning';
    default:
      return 'danger';
  }
}

export function isPollLogStatus(value: string | null | undefined): value is PollLogStatus {
  return (
    value === 'success' ||
    value === 'baseline' ||
    value === 'uidvalidity_reset' ||
    value === 'error'
  );
}

export function outboxStatusTone(status: OutboxStatus): 'success' | 'warning' | 'danger' | 'info' {
  switch (status) {
    case 'delivered':
      return 'success';
    case 'failed':
      return 'danger';
    case 'processing':
      return 'info';
    default:
      return 'warning';
  }
}

export interface OutboxSelectionSummary {
  /** Selected rows that are visible on the current filtered page. */
  selectedIds: string[];
  /** Selected rows the server currently allows retrying, immediately or as a replay. */
  retryableIds: string[];
  /** Selected rows the server currently allows deleting. */
  purgeableIds: string[];
  allSelected: boolean;
  someSelected: boolean;
}

/**
 * Summarizes row selection for the current filtered page. Eligibility comes only from the
 * server-provided `retryable` / `purgeable` flags so batch counts and requests never act on
 * in-flight or otherwise ineligible rows.
 */
export function summarizeOutboxSelection(
  entries: ReadonlyArray<OutboxEntry>,
  selectedIds: ReadonlySet<string>,
): OutboxSelectionSummary {
  const selected: OutboxEntry[] = [];
  const retryableIds: string[] = [];
  const purgeableIds: string[] = [];
  for (const entry of entries) {
    if (!selectedIds.has(entry.id)) continue;
    selected.push(entry);
    if (entry.retryable) retryableIds.push(entry.id);
    if (entry.purgeable) purgeableIds.push(entry.id);
  }
  return {
    selectedIds: selected.map((entry) => entry.id),
    retryableIds,
    purgeableIds,
    allSelected: entries.length > 0 && selected.length === entries.length,
    someSelected: selected.length > 0 && selected.length < entries.length,
  };
}

/**
 * Hub filter reasons are stable codes, not prose: localize the ones an operator sees most often
 * and leave every other reason in its original form so no diagnostic detail is hidden.
 */
const HUB_REASON_KEYS = {
  ai_urgency_filtered: 'collector.logs.outbox.reason.aiUrgencyFiltered',
  ai_category_filtered: 'collector.logs.outbox.reason.aiCategoryFiltered',
  ai_should_notify_false: 'collector.logs.outbox.reason.aiShouldNotifyFalse',
  ignored_topic: 'collector.logs.outbox.reason.ignoredTopic',
  source_notifications_paused: 'collector.logs.outbox.reason.sourceNotificationsPaused',
  ai_unavailable_paused: 'collector.logs.outbox.reason.aiUnavailablePaused',
  ai_failure_fallback_drop: 'collector.logs.outbox.reason.aiFailureFallbackDrop',
  dropped_by_rule: 'collector.logs.outbox.reason.droppedByRule',
  no_routing_rule_matched: 'collector.logs.outbox.reason.noRoutingRuleMatched',
  ai_condition_filtered: 'collector.logs.outbox.reason.aiConditionFiltered',
} as const satisfies Record<string, TranslationKey>;

const HUB_REASON_LABEL_KEYS = {
  ai_urgency_filtered: 'collector.logs.outbox.hubDetail.aiUrgencyFiltered',
  ai_category_filtered: 'collector.logs.outbox.hubDetail.aiCategoryFiltered',
  ai_should_notify_false: 'collector.logs.outbox.hubDetail.aiShouldNotifyFalse',
  ignored_topic: 'collector.logs.outbox.hubDetail.ignoredTopic',
  source_notifications_paused: 'collector.logs.outbox.hubDetail.sourcePaused',
  ai_unavailable_paused: 'collector.logs.outbox.hubDetail.aiUnavailablePaused',
  ai_failure_fallback_drop: 'collector.logs.outbox.hubDetail.aiFailureFallbackDrop',
  dropped_by_rule: 'collector.logs.outbox.hubDetail.droppedByRule',
  ai_condition_filtered: 'collector.logs.outbox.hubDetail.aiConditionFiltered',
} as const satisfies Record<string, TranslationKey>;

export function hubStatusReasonText(
  t: TranslateFn,
  reason: string | null | undefined,
): string | null {
  if (!reason) return null;
  if (!Object.hasOwn(HUB_REASON_KEYS, reason)) return reason;
  return t(HUB_REASON_KEYS[reason as keyof typeof HUB_REASON_KEYS]);
}

/**
 * Badge label for the Hub receipt. A suppressed callback carries the precise filter reason, so
 * the collector row shows that distinction instead of collapsing every filter into "Ignored".
 */
export function hubStatusLabel(
  t: TranslateFn,
  status: OutboxHubStatus | null | undefined,
  reason?: string | null,
): string {
  if (status === 'suppressed' && reason && Object.hasOwn(HUB_REASON_LABEL_KEYS, reason)) {
    return t(HUB_REASON_LABEL_KEYS[reason as keyof typeof HUB_REASON_LABEL_KEYS]);
  }
  return t(`collector.logs.outbox.hub.${status ?? 'notSent'}`);
}

export function hubStatusTone(
  status: OutboxHubStatus | null | undefined,
): 'success' | 'warning' | 'neutral' | 'danger' {
  switch (status) {
    case 'dispatched':
      return 'success';
    case 'partial':
      return 'warning';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

export interface AccountFormApplied {
  key: string;
  baseline: AccountFormState;
}

/**
 * Decides whether the drawer form must be (re)initialized for the current draft key.
 * Returning null keeps live user edits; a planned result is recorded synchronously so
 * React StrictMode's double effect run cannot cancel the only initialization.
 */
export function planAccountFormInit(params: {
  applied: AccountFormApplied | null;
  draftKey: string;
  baseline: AccountFormState;
  form: AccountFormState;
  restored: AccountFormState | undefined;
  equals?: (left: AccountFormState, right: AccountFormState) => boolean;
}): { applied: AccountFormApplied; nextForm: AccountFormState } | null {
  const { applied, draftKey, baseline, form, restored, equals = drawerDraftsEqual } = params;
  if (applied?.key === draftKey) {
    if (equals(applied.baseline, baseline)) return null;
    if (!equals(form, applied.baseline)) return null;
  }
  return {
    applied: { key: draftKey, baseline },
    nextForm: restored ?? baseline,
  };
}
