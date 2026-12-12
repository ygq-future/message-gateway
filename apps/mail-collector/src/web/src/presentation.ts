import type {
  FirstSyncPolicy,
  MailAccount,
  MailAccountInput,
  MailAccountUpdate,
  MailProviderPreset,
  MailProviderPresetId,
  OutboxStatus,
  PollLogStatus,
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
  hubSourceKey: string;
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
  | 'noFolders';

export function emptyAccountForm(): AccountFormState {
  return {
    name: '',
    providerPreset: 'custom',
    emailAddress: '',
    imapHost: '',
    imapPort: '993',
    imapSecure: true,
    username: '',
    password: '',
    hubSourceKey: 'mail-collector',
    folders: ['INBOX'],
    pollIntervalSeconds: '300',
    firstSyncPolicy: 'future_only',
    latestN: '10',
    bodyMaxChars: '8000',
    enabled: true,
  };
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
    hubSourceKey: account.hubSourceKey,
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

export function validateAccountForm(
  form: AccountFormState,
  options: { requirePassword: boolean },
): AccountFormIssue | null {
  if (
    form.name.trim().length === 0 ||
    form.emailAddress.trim().length === 0 ||
    form.imapHost.trim().length === 0 ||
    form.username.trim().length === 0 ||
    form.hubSourceKey.trim().length === 0 ||
    (options.requirePassword && form.password.trim().length === 0)
  ) {
    return 'required';
  }
  const port = parseInteger(form.imapPort);
  if (port === null || port < 1 || port > 65_535) return 'invalidPort';
  const interval = parseInteger(form.pollIntervalSeconds);
  if (interval === null || interval < 60 || interval > 86_400) return 'invalidPollInterval';
  if (form.firstSyncPolicy === 'latest_n') {
    const latestN = parseInteger(form.latestN);
    if (latestN === null || latestN < 1 || latestN > 100) return 'invalidLatestN';
  }
  const bodyMaxChars = parseInteger(form.bodyMaxChars);
  if (bodyMaxChars === null || bodyMaxChars < 500 || bodyMaxChars > 200_000) {
    return 'invalidBodyMaxChars';
  }
  if (form.folders.length === 0) return 'noFolders';
  return null;
}

function numericFields(form: AccountFormState) {
  return {
    imapPort: parseInteger(form.imapPort) ?? 993,
    pollIntervalSeconds: parseInteger(form.pollIntervalSeconds) ?? 300,
    latestN: parseInteger(form.latestN) ?? 10,
    bodyMaxChars: parseInteger(form.bodyMaxChars) ?? 8000,
  };
}

export function buildCreatePayload(form: AccountFormState): MailAccountInput {
  return {
    name: form.name.trim(),
    providerPreset: form.providerPreset,
    emailAddress: form.emailAddress.trim(),
    imapHost: form.imapHost.trim(),
    imapSecure: form.imapSecure,
    username: form.username.trim(),
    password: form.password,
    hubSourceKey: form.hubSourceKey.trim(),
    folders: [...form.folders],
    firstSyncPolicy: form.firstSyncPolicy,
    enabled: form.enabled,
    ...numericFields(form),
  };
}

export function buildUpdatePayload(form: AccountFormState): MailAccountUpdate {
  const password = form.password.trim();
  return {
    name: form.name.trim(),
    providerPreset: form.providerPreset,
    emailAddress: form.emailAddress.trim(),
    imapHost: form.imapHost.trim(),
    imapSecure: form.imapSecure,
    username: form.username.trim(),
    ...(password.length > 0 ? { password: password } : {}),
    hubSourceKey: form.hubSourceKey.trim(),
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
