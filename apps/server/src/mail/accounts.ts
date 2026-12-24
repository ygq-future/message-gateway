import { decryptStoredProxyUrl, encryptSecret, redactProxyCredentials } from '@mg/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { MAIL_ACCOUNT_DEFAULTS, MAIL_ACCOUNT_LIMITS } from '@mg/shared/defaults';
import { mailAccounts, type MailAccountRow, type MailCollectorDbHandle } from './db';
import { MAIL_PROVIDER_PRESETS, mailProviderPresetSchema } from './presets';
import {
  MAIL_PROXY_MODES,
  mailProxyUrlSchema,
  normalizeMailProxyUrl,
  type MailProxyMode,
} from './proxy';

export function mailAccountProxyAad(accountId: string): string {
  return `mail-collector:account-proxy:${accountId}`;
}

export const MAIL_AUTH_TYPES = ['password', 'oauth2'] as const;
export type MailAuthType = (typeof MAIL_AUTH_TYPES)[number];

export const FIRST_SYNC_POLICY_VALUES = ['future_only', 'latest_n'] as const;

const folderListSchema = z
  .array(z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.folderPathMaxLength))
  .min(1)
  .max(MAIL_ACCOUNT_LIMITS.folderMaxCount);

const PRESET_HOSTS: Record<string, string> = Object.fromEntries(
  MAIL_PROVIDER_PRESETS.map((preset) => [preset.id, preset.host]),
);

const accountFields = {
  name: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.nameMaxLength).optional(),
  providerPreset: mailProviderPresetSchema.default(MAIL_ACCOUNT_DEFAULTS.providerPreset),
  emailAddress: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.emailAddressMaxLength),
  /** Optional for presets that ship an IMAP host; required for custom servers. */
  imapHost: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.imapHostMaxLength).optional(),
  imapPort: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.imapPortMin)
    .max(MAIL_ACCOUNT_LIMITS.imapPortMax)
    .default(MAIL_ACCOUNT_DEFAULTS.imapPort),
  imapSecure: z.boolean().default(MAIL_ACCOUNT_DEFAULTS.imapSecure),
  username: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.usernameMaxLength).optional(),
  folders: folderListSchema.default([...MAIL_ACCOUNT_DEFAULTS.folders]),
  pollIntervalSeconds: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMin)
    .max(MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMax)
    .default(MAIL_ACCOUNT_DEFAULTS.pollIntervalSeconds),
  firstSyncPolicy: z.enum(FIRST_SYNC_POLICY_VALUES).default(MAIL_ACCOUNT_DEFAULTS.firstSyncPolicy),
  latestN: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.latestNMin)
    .max(MAIL_ACCOUNT_LIMITS.latestNMax)
    .default(MAIL_ACCOUNT_DEFAULTS.latestN),
  bodyMaxChars: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.bodyMaxCharsMin)
    .max(MAIL_ACCOUNT_LIMITS.bodyMaxCharsMax)
    .default(MAIL_ACCOUNT_DEFAULTS.bodyMaxChars),
  enabled: z.boolean().default(MAIL_ACCOUNT_DEFAULTS.enabled),
  authType: z.enum(MAIL_AUTH_TYPES).default(MAIL_ACCOUNT_DEFAULTS.authType),
  proxyMode: z.enum(MAIL_PROXY_MODES).optional(),
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
};

/**
 * Google shows app passwords as four space-separated groups, but IMAP only accepts the
 * 16-character value. Copy/paste therefore commonly reaches us with spaces; strip all
 * whitespace for Gmail only so passwords of other providers are left untouched.
 */
export function normalizeMailSecret(providerPreset: string, password: string): string {
  const trimmed = password.trim();
  return providerPreset === 'gmail' ? trimmed.replace(/\s+/g, '') : trimmed;
}

export const createMailAccountSchema = z
  .object({
    ...accountFields,
    password: z
      .string()
      .max(MAIL_ACCOUNT_LIMITS.passwordMaxLength)
      .refine((value) => value.trim().length > 0, 'Mailbox credential is required'),
  })
  .superRefine((value, ctx) => {
    if (value.imapHost === undefined && !PRESET_HOSTS[value.providerPreset]) {
      ctx.addIssue({
        code: 'custom',
        path: ['imapHost'],
        message: 'IMAP host is required for a custom mail server',
      });
    }
    if (value.proxyMode === 'custom' && !value.proxyUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['proxyUrl'],
        message: 'Proxy URL is required when a custom proxy is selected',
      });
    }
  })
  .transform((value) => {
    const imapHost = value.imapHost ?? PRESET_HOSTS[value.providerPreset] ?? '';
    const proxyMode =
      value.proxyMode ?? (value.proxyUrl ? 'custom' : MAIL_ACCOUNT_DEFAULTS.proxyMode);
    return {
      ...value,
      name: value.name ?? value.emailAddress,
      username: value.username ?? value.emailAddress,
      imapHost,
      proxyMode,
      proxyUrl: proxyMode === 'custom' ? normalizeMailProxyUrl(value.proxyUrl ?? '') : null,
      password: normalizeMailSecret(value.providerPreset, value.password),
    };
  });

export type CreateMailAccountInput = z.infer<typeof createMailAccountSchema>;

export const updateMailAccountSchema = z.object({
  name: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.nameMaxLength).optional(),
  providerPreset: mailProviderPresetSchema.optional(),
  emailAddress: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.emailAddressMaxLength).optional(),
  imapHost: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.imapHostMaxLength).optional(),
  imapPort: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.imapPortMin)
    .max(MAIL_ACCOUNT_LIMITS.imapPortMax)
    .optional(),
  imapSecure: z.boolean().optional(),
  username: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.usernameMaxLength).optional(),
  folders: folderListSchema.optional(),
  pollIntervalSeconds: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMin)
    .max(MAIL_ACCOUNT_LIMITS.pollIntervalSecondsMax)
    .optional(),
  firstSyncPolicy: z.enum(FIRST_SYNC_POLICY_VALUES).optional(),
  latestN: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.latestNMin)
    .max(MAIL_ACCOUNT_LIMITS.latestNMax)
    .optional(),
  bodyMaxChars: z
    .number()
    .int()
    .min(MAIL_ACCOUNT_LIMITS.bodyMaxCharsMin)
    .max(MAIL_ACCOUNT_LIMITS.bodyMaxCharsMax)
    .optional(),
  enabled: z.boolean().optional(),
  authType: z.enum(MAIL_AUTH_TYPES).optional(),
  proxyMode: z.enum(MAIL_PROXY_MODES).optional(),
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
  password: z.string().max(MAIL_ACCOUNT_LIMITS.passwordMaxLength).optional(),
});

export type UpdateMailAccountInput = z.infer<typeof updateMailAccountSchema>;

export function parseFoldersJson(raw: string): string[] {
  try {
    const parsed = folderListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [...MAIL_ACCOUNT_DEFAULTS.folders];
  } catch {
    return [...MAIL_ACCOUNT_DEFAULTS.folders];
  }
}

export function encryptMailAccountSecret(
  password: string,
  encryptKey: string,
  aad: string,
): string {
  return encryptSecret(JSON.stringify({ password }), encryptKey, aad);
}

export interface SanitizedMailAccount {
  id: string;
  name: string;
  providerPreset: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  username: string;
  authType: string;
  hasSecret: true;
  folders: string[];
  pollIntervalSeconds: number;
  firstSyncPolicy: string;
  latestN: number;
  bodyMaxChars: number;
  enabled: boolean;
  proxyMode: MailProxyMode;
  proxyUrl: string | null;
  lastPolledAt: string | null;
  lastPollStatus: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export function sanitizeMailAccount(
  row: MailAccountRow,
  encryptKey?: string,
): SanitizedMailAccount {
  const plainProxy = decryptStoredProxyUrl(row.proxyUrl, encryptKey, mailAccountProxyAad(row.id));
  return {
    id: row.id,
    name: row.name,
    providerPreset: row.providerPreset,
    emailAddress: row.emailAddress,
    imapHost: row.imapHost,
    imapPort: row.imapPort,
    imapSecure: row.imapSecure,
    username: row.username,
    authType: row.authType,
    hasSecret: true,
    folders: parseFoldersJson(row.foldersJson),
    pollIntervalSeconds: row.pollIntervalSeconds,
    firstSyncPolicy: row.firstSyncPolicy,
    latestN: row.latestN,
    bodyMaxChars: row.bodyMaxChars,
    enabled: row.enabled,
    proxyMode: row.proxyMode as MailProxyMode,
    proxyUrl: plainProxy ? redactProxyCredentials(plainProxy) : null,
    lastPolledAt: row.lastPolledAt,
    lastPollStatus: row.lastPollStatus,
    lastError: row.lastError,
    lastErrorCode: row.lastErrorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listMailCustomProxies(
  handle: MailCollectorDbHandle,
  encryptKey: string,
): Array<{ url: string; source: string }> {
  const rows = handle.db
    .select({
      id: mailAccounts.id,
      name: mailAccounts.name,
      proxyMode: mailAccounts.proxyMode,
      proxyUrl: mailAccounts.proxyUrl,
    })
    .from(mailAccounts)
    .where(eq(mailAccounts.enabled, true))
    .all();
  const refs: Array<{ url: string; source: string }> = [];
  for (const row of rows) {
    if (row.proxyMode !== 'custom' || !row.proxyUrl) continue;
    const plain = decryptStoredProxyUrl(row.proxyUrl, encryptKey, mailAccountProxyAad(row.id));
    if (plain) refs.push({ url: plain, source: `mail:${row.name}` });
  }
  return refs;
}
