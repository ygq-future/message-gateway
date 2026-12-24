import { z } from 'zod';
import { PROXY_URL_MAX_LENGTH } from '../proxy';

export const BACKUP_FORMAT = 'message-gateway-backup' as const;
export const BACKUP_VERSION = 1 as const;

export const BACKUP_SECTION_IDS = [
  'sources',
  'mail_accounts',
  'chat_channels',
  'routing_rules',
  'redaction_rules',
  'ai_config',
  'system_settings',
  'network_ingress',
  'admin_2fa',
  'history_messages',
  'ai_failures',
] as const;

export type BackupSectionId = (typeof BACKUP_SECTION_IDS)[number];

export const backupSectionIdSchema = z.enum(BACKUP_SECTION_IDS);

export type BackupSectionGroup =
  'ingress' | 'delivery' | 'pipeline' | 'system' | 'host' | 'security' | 'history';

export interface BackupSectionMeta {
  id: BackupSectionId;
  group: BackupSectionGroup;
  defaultExport: boolean;
  containsSecrets: boolean;
  dependsOnHost: boolean;
}

export const BACKUP_SECTIONS: readonly BackupSectionMeta[] = [
  {
    id: 'sources',
    group: 'ingress',
    defaultExport: true,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'mail_accounts',
    group: 'ingress',
    defaultExport: true,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'chat_channels',
    group: 'delivery',
    defaultExport: true,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'routing_rules',
    group: 'pipeline',
    defaultExport: true,
    containsSecrets: false,
    dependsOnHost: false,
  },
  {
    id: 'redaction_rules',
    group: 'pipeline',
    defaultExport: true,
    containsSecrets: false,
    dependsOnHost: false,
  },
  {
    id: 'ai_config',
    group: 'pipeline',
    defaultExport: true,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'system_settings',
    group: 'system',
    defaultExport: true,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'network_ingress',
    group: 'host',
    defaultExport: true,
    containsSecrets: false,
    dependsOnHost: true,
  },
  {
    id: 'admin_2fa',
    group: 'security',
    defaultExport: false,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'history_messages',
    group: 'history',
    defaultExport: false,
    containsSecrets: true,
    dependsOnHost: false,
  },
  {
    id: 'ai_failures',
    group: 'history',
    defaultExport: false,
    containsSecrets: true,
    dependsOnHost: false,
  },
] as const;

export const DEFAULT_EXPORT_SECTION_IDS: readonly BackupSectionId[] = BACKUP_SECTIONS.filter(
  (section) => section.defaultExport,
).map((section) => section.id);

export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;

export function getBackupPassphraseChecks(value: string) {
  return {
    length: value.length >= MIN_BACKUP_PASSPHRASE_LENGTH,
    upper: /[A-Z]/.test(value),
    lower: /[a-z]/.test(value),
    digit: /\d/.test(value),
    symbol: /[^A-Za-z0-9\s]/.test(value),
  };
}

export function isStrongBackupPassphrase(value: string): boolean {
  const checks = getBackupPassphraseChecks(value);
  return checks.length && checks.upper && checks.lower && checks.digit && checks.symbol;
}

export const backupImportModeSchema = z.enum(['merge', 'replace']);
export type BackupImportMode = z.infer<typeof backupImportModeSchema>;

export const backupPassphraseSchema = z
  .string()
  .max(512)
  .transform((value) => (value.length > 0 ? value : undefined))
  .optional();

export const backupRequiredPassphraseSchema = z
  .string()
  .min(MIN_BACKUP_PASSPHRASE_LENGTH)
  .max(512)
  .refine(
    isStrongBackupPassphrase,
    'Backup passphrase must include uppercase, lowercase, digit, and special character',
  );

export const backupExportRequestSchema = z.object({
  sections: z
    .array(backupSectionIdSchema)
    .min(1)
    .max(BACKUP_SECTION_IDS.length)
    .refine((ids) => new Set(ids).size === ids.length, 'Duplicate backup section ID'),
  passphrase: backupRequiredPassphraseSchema,
});
export type BackupExportRequest = z.infer<typeof backupExportRequestSchema>;

export const backupPreviewRequestSchema = z.object({
  payload: z.string().min(1),
  passphrase: backupPassphraseSchema,
});
export type BackupPreviewRequest = z.infer<typeof backupPreviewRequestSchema>;

export const backupProxyOverrideSchema = z.object({
  /** Global outbound proxy URL (`http://` or `https://`). Empty/null clears the global proxy (direct). */
  globalProxyUrl: z.union([z.string().trim().max(PROXY_URL_MAX_LENGTH), z.null()]).optional(),
  /** Preserves the host's existing global proxy instead of overwriting it with the backup value. */
  keepCurrentGlobal: z.boolean().optional(),
  /** Rewrites imported `custom` proxy modes to `inherit` so all entries follow the global proxy. */
  normalizeCustomToGlobal: z.boolean().default(true),
});
export type BackupProxyOverride = z.infer<typeof backupProxyOverrideSchema>;

export const backupProxyTestRequestSchema = z.union([
  z.object({
    proxyUrl: z.string().trim().min(1).max(PROXY_URL_MAX_LENGTH),
  }),
  z.object({
    useBackupGlobal: z.literal(true),
    payload: z.string().min(1),
    passphrase: backupPassphraseSchema,
  }),
]);
export type BackupProxyTestRequest = z.infer<typeof backupProxyTestRequestSchema>;

export interface BackupProxyTestResponse {
  ok: boolean;
  proxyUrl: string;
  reachable: boolean;
  latencyMs: number;
  statusCode?: number;
  error?: string;
}

export interface BackupPreviewProxySummary {
  /** Redacted global proxy URL stored in the backup, if any. */
  globalProxyUrl: string | null;
  /** Redacted global proxy URL currently configured on this host, when present. */
  currentGlobalProxyUrl?: string;
  customCounts: {
    mailAccounts: number;
    providerAccounts: number;
    aiProviders: number;
    systemOne: boolean;
  };
  totalCustomCount: number;
}

export const backupImportRequestSchema = z.object({
  payload: z.string().min(1),
  passphrase: backupPassphraseSchema,
  sections: z
    .array(backupSectionIdSchema)
    .min(1)
    .max(BACKUP_SECTION_IDS.length)
    .refine((ids) => new Set(ids).size === ids.length, 'Duplicate backup section ID'),
  mode: backupImportModeSchema.default('merge'),
  proxyOverride: backupProxyOverrideSchema.optional(),
});
export type BackupImportRequest = z.infer<typeof backupImportRequestSchema>;

export type BackupCompatibilitySkipReason =
  'interface_missing' | 'address_changed' | 'custom_bind_unavailable';

export type BackupSectionWarning = 'guard_model_missing';

export interface BackupSectionSummaryItem {
  id: BackupSectionId;
  group: BackupSectionGroup;
  count: number;
  defaultExport: boolean;
  containsSecrets: boolean;
  dependsOnHost: boolean;
}

export interface BackupSummaryResponse {
  ok: true;
  appVersion: string;
  sections: BackupSectionSummaryItem[];
}

export interface BackupPreviewSection {
  id: BackupSectionId;
  group: BackupSectionGroup;
  count: number;
  containsSecrets: boolean;
  dependsOnHost: boolean;
  compatible: boolean;
  skipReason?: BackupCompatibilitySkipReason;
  skipDetail?: string;
  warning?: BackupSectionWarning;
}

export interface BackupPreviewResponse {
  ok: true;
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  encrypted: boolean;
  exportedAt: string;
  appVersion: string;
  sections: BackupPreviewSection[];
  proxySummary?: BackupPreviewProxySummary;
}

export interface BackupSectionImportOutcome {
  id: BackupSectionId;
  status: 'imported' | 'skipped' | 'warning';
  importedCount: number;
  skipReason?: BackupCompatibilitySkipReason;
  skipDetail?: string;
  warning?: BackupSectionWarning;
}

export interface BackupImportResponse {
  ok: true;
  mode: BackupImportMode;
  restartRequired: boolean;
  outcomes: BackupSectionImportOutcome[];
  globalProxyApplied?: boolean;
  normalizedCustomProxyCount?: number;
}

export type BackupErrorCode =
  | 'invalid_backup'
  | 'unsupported_version'
  | 'passphrase_required'
  | 'invalid_passphrase'
  | 'invalid_request'
  | 'import_failed';
