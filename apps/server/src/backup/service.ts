import {
  APP_VERSION,
  GLOBAL_PROXY_SETTING_KEY,
  preserveRedactedProxyUrl,
  redactProxyCredentials,
  validateHttpProxyUrl,
} from '@mg/shared';
import {
  BACKUP_FORMAT,
  BACKUP_SECTIONS,
  BACKUP_VERSION,
  guardSettingsSchema,
  type BackupCompatibilitySkipReason,
  type BackupImportMode,
  type BackupImportResponse,
  type BackupPreviewProxySummary,
  type BackupPreviewResponse,
  type BackupPreviewSection,
  type BackupProxyOverride,
  type BackupSectionId,
  type BackupSectionImportOutcome,
  type BackupSectionWarning,
  type BackupSummaryResponse,
} from '@mg/shared/contracts';
import { z } from 'zod';
import { AUTH_MFA_SETTING_KEY } from '../auth-security';
import { CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE } from '../chat/db/schema';
import { WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE } from '../db/schema';
import {
  INGRESS_NETWORK_SETTING_KEY,
  isLoopbackBindHost,
  isWildcardBindHost,
  type IngressNetworkSettings,
  type NetworkInterfaceAddress,
} from '../network';
import { ensureBuiltInRedactionRules } from '../redaction/rules';
import type { WebhookHubRuntime } from '../runtime';
import {
  GUARD_SETTINGS_SETTING_KEY,
  SYSTEM_ONE_SETTING_KEY,
  getDefaultProxyUrl,
  getGuardSettings,
  setDefaultProxyUrl,
} from '../settings';
import {
  BackupError,
  openBackupEnvelope,
  sealBackupEnvelope,
  type EncryptedBackupEnvelope,
} from './envelope';
import {
  AI_SETTING_KEYS,
  CHAT_SYSTEM_SETTING_KEYS,
  HUB_SYSTEM_SETTING_KEYS,
  ROUTING_SETTING_KEYS,
  countSettingKeys,
  countTableRows,
  deleteSettingKeys,
  exportTableRows,
  insertTableRows,
  parseSettingArray,
  parseTableArray,
  readSettingRows,
  writeSettingRow,
} from './tables';

const networkSettingsSchema = z.object({
  mode: z.enum(['loopback', 'lan', 'all', 'custom']),
  port: z.number().int().min(1).max(65535),
  interfaceName: z.string().nullable(),
  address: z.string().nullable(),
  customBindHost: z.string().nullable(),
  externalBaseUrl: z.string().nullable(),
});

interface BackupTableSpec {
  readonly table: string;
  readonly jsonKey: string;
  readonly normalizeProxy?: boolean;
}

interface BackupSettingsSpec {
  readonly table: string;
  readonly jsonKey: string;
  readonly keys: readonly string[];
}

interface BackupSectionSpec {
  /** Listed in safe deletion order for `replace` mode (dependents before parents). */
  readonly tables?: readonly BackupTableSpec[];
  readonly settings?: readonly BackupSettingsSpec[];
  readonly proxyTouchedAlways?: boolean;
  readonly guardTouchedAlways?: boolean;
  readonly redactionTouched?: boolean;
  readonly mailAccountsTouched?: boolean;
}

const BACKUP_SECTION_SPECS: Readonly<Record<BackupSectionId, BackupSectionSpec>> = {
  sources: {
    tables: [
      { table: 'source_notification_states', jsonKey: 'sourceNotificationStates' },
      { table: 'sources', jsonKey: 'sources' },
    ],
  },
  mail_accounts: {
    tables: [{ table: 'mail_accounts', jsonKey: 'mailAccounts', normalizeProxy: true }],
    proxyTouchedAlways: true,
    mailAccountsTouched: true,
  },
  chat_channels: {
    tables: [
      { table: 'channel_bindings', jsonKey: 'channelBindings' },
      { table: 'channel_aliases', jsonKey: 'channelAliases' },
      { table: 'provider_accounts', jsonKey: 'providerAccounts', normalizeProxy: true },
    ],
    proxyTouchedAlways: true,
  },
  routing_rules: {
    tables: [{ table: 'routing_rules', jsonKey: 'routingRules' }],
    settings: [
      {
        table: WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        jsonKey: 'hubSettings',
        keys: ROUTING_SETTING_KEYS,
      },
    ],
  },
  redaction_rules: {
    tables: [{ table: 'redaction_rules', jsonKey: 'redactionRules' }],
    redactionTouched: true,
  },
  ai_config: {
    tables: [{ table: 'ai_providers', jsonKey: 'aiProviders', normalizeProxy: true }],
    settings: [
      {
        table: WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        jsonKey: 'hubSettings',
        keys: AI_SETTING_KEYS,
      },
    ],
    proxyTouchedAlways: true,
  },
  system_settings: {
    settings: [
      {
        table: WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        jsonKey: 'hubSettings',
        keys: HUB_SYSTEM_SETTING_KEYS,
      },
      {
        table: CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE,
        jsonKey: 'chatSettings',
        keys: CHAT_SYSTEM_SETTING_KEYS,
      },
    ],
    proxyTouchedAlways: true,
    guardTouchedAlways: true,
  },
  network_ingress: {
    settings: [
      {
        table: WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        jsonKey: 'settings',
        keys: [INGRESS_NETWORK_SETTING_KEY],
      },
    ],
  },
  admin_2fa: {
    settings: [
      {
        table: WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        jsonKey: 'hubSettings',
        keys: [AUTH_MFA_SETTING_KEY],
      },
    ],
  },
  history_messages: {
    tables: [
      { table: 'event_audits', jsonKey: 'eventAudits' },
      { table: 'delivery_jobs', jsonKey: 'deliveryJobs' },
      { table: 'push_outbox', jsonKey: 'pushOutbox' },
      { table: 'poll_logs', jsonKey: 'pollLogs' },
      { table: 'mailbox_cursors', jsonKey: 'mailboxCursors' },
      { table: 'quota_counters', jsonKey: 'quotaCounters' },
    ],
  },
  ai_failures: {
    tables: [{ table: 'ai_failures', jsonKey: 'aiFailures' }],
  },
};

const IMPORT_APPLY_ORDER: readonly BackupSectionId[] = [
  'sources',
  'mail_accounts',
  'chat_channels',
  'redaction_rules',
  'ai_config',
  'routing_rules',
  'system_settings',
  'network_ingress',
  'admin_2fa',
  'history_messages',
  'ai_failures',
];

function checkNetworkCompatibility(
  settings: IngressNetworkSettings,
  interfaces: NetworkInterfaceAddress[],
):
  | { compatible: true }
  | { compatible: false; skipReason: BackupCompatibilitySkipReason; skipDetail: string } {
  if (settings.mode === 'lan') {
    const exactMatch = interfaces.find(
      (item) => item.name === settings.interfaceName && item.address === settings.address,
    );
    if (exactMatch) return { compatible: true };
    if (interfaces.some((item) => item.name === settings.interfaceName)) {
      return {
        compatible: false,
        skipReason: 'address_changed',
        skipDetail: `${settings.interfaceName ?? ''} (${settings.address ?? ''})`,
      };
    }
    return {
      compatible: false,
      skipReason: 'interface_missing',
      skipDetail: settings.interfaceName ?? settings.address ?? '',
    };
  }
  if (settings.mode === 'custom' && settings.customBindHost) {
    const host = settings.customBindHost;
    if (isLoopbackBindHost(host) || isWildcardBindHost(host)) return { compatible: true };
    if (interfaces.some((item) => item.address === host)) return { compatible: true };
    return { compatible: false, skipReason: 'custom_bind_unavailable', skipDetail: host };
  }
  return { compatible: true };
}

function countObjectItems(data: unknown): number {
  if (!data || typeof data !== 'object') return 0;
  let total = 0;
  for (const val of Object.values(data as Record<string, unknown>)) {
    if (Array.isArray(val)) total += val.length;
    else if (val && typeof val === 'object') total += 1;
  }
  return total;
}

function findHubSettingEntry(sectionData: unknown, key: string): { value?: unknown } | undefined {
  if (!sectionData || typeof sectionData !== 'object') return undefined;
  const hubSettings = (sectionData as Record<string, unknown>).hubSettings;
  if (!Array.isArray(hubSettings)) return undefined;
  return hubSettings.find(
    (item) =>
      typeof item === 'object' && item !== null && (item as Record<string, unknown>).key === key,
  ) as { value?: unknown } | undefined;
}

function detectGuardWarning(
  runtime: WebhookHubRuntime,
  sectionData: unknown,
): BackupSectionWarning | undefined {
  const guardEntry = findHubSettingEntry(sectionData, GUARD_SETTINGS_SETTING_KEY);
  if (!guardEntry) return undefined;
  const parsed = guardSettingsSchema.safeParse(guardEntry.value);
  if (!parsed.success) return undefined;
  if (parsed.data.enabled && !parsed.data.remoteUrl && !runtime.guard.status().installed) {
    return 'guard_model_missing';
  }
  return undefined;
}

function readBackupGlobalProxyRaw(
  sections: Partial<Record<BackupSectionId, unknown>>,
): string | null {
  const entry = findHubSettingEntry(sections.system_settings, GLOBAL_PROXY_SETTING_KEY);
  if (!entry || typeof entry.value !== 'string') return null;
  const trimmed = entry.value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function countCustomProxyRows(sectionData: unknown, field: string): number {
  if (!sectionData || typeof sectionData !== 'object') return 0;
  const rows = (sectionData as Record<string, unknown>)[field];
  if (!Array.isArray(rows)) return 0;
  return rows.filter(
    (row) =>
      typeof row === 'object' &&
      row !== null &&
      (row as Record<string, unknown>).proxy_mode === 'custom',
  ).length;
}

function hasSystemOneCustomProxy(sectionData: unknown): boolean {
  const entry = findHubSettingEntry(sectionData, SYSTEM_ONE_SETTING_KEY);
  if (!entry || typeof entry.value !== 'object' || entry.value === null) return false;
  return (entry.value as Record<string, unknown>).proxyMode === 'custom';
}

function summarizeBackupProxies(
  runtime: WebhookHubRuntime,
  sections: Partial<Record<BackupSectionId, unknown>>,
): BackupPreviewProxySummary {
  const rawGlobal = readBackupGlobalProxyRaw(sections);
  const currentGlobal = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
  const mailAccounts = countCustomProxyRows(sections.mail_accounts, 'mailAccounts');
  const providerAccounts = countCustomProxyRows(sections.chat_channels, 'providerAccounts');
  const aiProviders = countCustomProxyRows(sections.ai_config, 'aiProviders');
  const systemOne = hasSystemOneCustomProxy(sections.ai_config);
  return {
    globalProxyUrl: rawGlobal ? redactProxyCredentials(rawGlobal) : null,
    ...(currentGlobal ? { currentGlobalProxyUrl: redactProxyCredentials(currentGlobal) } : {}),
    customCounts: { mailAccounts, providerAccounts, aiProviders, systemOne },
    totalCustomCount: mailAccounts + providerAccounts + aiProviders + (systemOne ? 1 : 0),
  };
}

function normalizeTableCustomProxies(rows: Array<Record<string, unknown>>): {
  rows: Array<Record<string, unknown>>;
  normalizedCount: number;
} {
  let normalizedCount = 0;
  const next = rows.map((row) => {
    if (row.proxy_mode !== 'custom') return row;
    normalizedCount += 1;
    return { ...row, proxy_mode: 'inherit', proxy_url: null };
  });
  return { rows: next, normalizedCount };
}

export function getBackupSummary(runtime: WebhookHubRuntime): BackupSummaryResponse {
  const client = runtime.db.client;
  return {
    ok: true,
    appVersion: APP_VERSION,
    sections: BACKUP_SECTIONS.map((meta) => {
      const spec = BACKUP_SECTION_SPECS[meta.id];
      let count = 0;
      for (const tableSpec of spec.tables ?? []) {
        count += countTableRows(client, tableSpec.table);
      }
      for (const settingSpec of spec.settings ?? []) {
        count += countSettingKeys(client, settingSpec.table, settingSpec.keys);
      }
      return { ...meta, count };
    }),
  };
}

export async function exportBackup(
  runtime: WebhookHubRuntime,
  options: { sections: readonly BackupSectionId[]; passphrase: string },
): Promise<EncryptedBackupEnvelope> {
  const client = runtime.db.client;
  const encryptKey = runtime.secrets.encryptKey;
  const sections: Partial<Record<BackupSectionId, unknown>> = {};

  for (const id of options.sections) {
    const spec = BACKUP_SECTION_SPECS[id];
    if (id === 'network_ingress') {
      const rows = readSettingRows(
        client,
        WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        [INGRESS_NETWORK_SETTING_KEY],
        encryptKey,
      );
      sections.network_ingress = { settings: rows[0]?.value ?? runtime.network.settings() };
      continue;
    }
    const payload: Record<string, unknown> = {};
    for (const tableSpec of spec.tables ?? []) {
      payload[tableSpec.jsonKey] = exportTableRows(client, tableSpec.table, encryptKey);
    }
    for (const settingSpec of spec.settings ?? []) {
      payload[settingSpec.jsonKey] = readSettingRows(
        client,
        settingSpec.table,
        settingSpec.keys,
        encryptKey,
      );
    }
    sections[id] = payload;
  }

  return sealBackupEnvelope(
    { appVersion: APP_VERSION, exportedAt: new Date(runtime.now()).toISOString(), sections },
    options.passphrase,
  );
}

export async function getBackupGlobalProxyUrl(
  rawText: string,
  passphrase?: string,
): Promise<string | null> {
  const { sections } = await openBackupEnvelope(rawText, passphrase);
  return readBackupGlobalProxyRaw(sections);
}

export async function previewBackup(
  runtime: WebhookHubRuntime,
  rawText: string,
  passphrase?: string,
): Promise<BackupPreviewResponse> {
  const { envelope, sections } = await openBackupEnvelope(rawText, passphrase);
  const interfaces = runtime.network.state().interfaces;
  const previewSections: BackupPreviewSection[] = [];

  for (const meta of BACKUP_SECTIONS) {
    const payload = sections[meta.id];
    if (payload === undefined) continue;

    let compatible = true;
    let skipReason: BackupCompatibilitySkipReason | undefined;
    let skipDetail: string | undefined;
    let warning: BackupSectionWarning | undefined;

    if (meta.id === 'network_ingress' && typeof payload === 'object' && payload !== null) {
      const parsed = networkSettingsSchema.safeParse((payload as Record<string, unknown>).settings);
      if (parsed.success) {
        const check = checkNetworkCompatibility(parsed.data, interfaces);
        if (!check.compatible) {
          compatible = false;
          skipReason = check.skipReason;
          skipDetail = check.skipDetail;
        }
      } else {
        compatible = false;
        skipReason = 'interface_missing';
        skipDetail = 'invalid_network_settings';
      }
    } else if (meta.id === 'system_settings') {
      warning = detectGuardWarning(runtime, payload);
    }

    previewSections.push({
      id: meta.id,
      group: meta.group,
      count: countObjectItems(payload),
      containsSecrets: meta.containsSecrets,
      dependsOnHost: meta.dependsOnHost,
      compatible,
      ...(skipReason ? { skipReason } : {}),
      ...(skipDetail ? { skipDetail } : {}),
      ...(warning ? { warning } : {}),
    });
  }

  return {
    ok: true,
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    encrypted: envelope.encrypted,
    exportedAt: envelope.exportedAt,
    appVersion: envelope.appVersion,
    sections: previewSections,
    proxySummary: summarizeBackupProxies(runtime, sections),
  };
}

export async function importBackup(
  runtime: WebhookHubRuntime,
  rawText: string,
  options: {
    sections: readonly BackupSectionId[];
    mode: BackupImportMode;
    passphrase?: string;
    proxyOverride?: BackupProxyOverride;
    onProxyChanged?: () => void;
    onMailAccountsChanged?: () => void;
  },
): Promise<BackupImportResponse> {
  const { sections } = await openBackupEnvelope(rawText, options.passphrase);
  const client = runtime.db.client;
  const encryptKey = runtime.secrets.encryptKey;
  const nowMs = runtime.now();
  const nowIso = new Date(nowMs).toISOString();
  const interfaces = runtime.network.state().interfaces;
  const outcomes: BackupSectionImportOutcome[] = [];
  const selected = new Set(options.sections);
  const keepCurrentGlobal = options.proxyOverride?.keepCurrentGlobal ?? false;
  const normalizeCustomToGlobal = options.proxyOverride?.normalizeCustomToGlobal ?? false;

  let overrideGlobalProxy: string | null | undefined;
  if (
    !keepCurrentGlobal &&
    options.proxyOverride &&
    options.proxyOverride.globalProxyUrl !== undefined
  ) {
    const rawCandidate = options.proxyOverride.globalProxyUrl;
    if (rawCandidate === null || rawCandidate.trim().length === 0) {
      overrideGlobalProxy = null;
    } else {
      const backupGlobal = readBackupGlobalProxyRaw(sections);
      const resolved = preserveRedactedProxyUrl(rawCandidate, backupGlobal);
      if (!resolved) {
        throw new BackupError('invalid_request', 'Global proxy URL is invalid or incomplete', 400);
      }
      const checked = validateHttpProxyUrl(resolved, { label: 'Global proxy URL' });
      if (!checked.ok) {
        throw new BackupError('invalid_request', checked.error, 400);
      }
      overrideGlobalProxy = checked.url;
    }
  }

  let proxyTouched = false;
  let guardTouched = false;
  let redactionTouched = false;
  let networkTouched = false;
  let mailAccountsTouched = false;
  let normalizedCustomProxyCount = 0;

  const applySection = (id: BackupSectionId): void => {
    const data = sections[id];
    if (data === undefined || typeof data !== 'object' || data === null) return;
    const record = data as Record<string, unknown>;

    if (id === 'network_ingress') {
      const parsed = networkSettingsSchema.safeParse(record.settings);
      if (!parsed.success) {
        outcomes.push({
          id,
          status: 'skipped',
          importedCount: 0,
          skipReason: 'interface_missing',
          skipDetail: 'invalid_network_settings',
        });
        return;
      }
      const check = checkNetworkCompatibility(parsed.data, interfaces);
      if (!check.compatible) {
        outcomes.push({
          id,
          status: 'skipped',
          importedCount: 0,
          skipReason: check.skipReason,
          skipDetail: check.skipDetail,
        });
        return;
      }
      writeSettingRow(
        client,
        WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        { key: INGRESS_NETWORK_SETTING_KEY, value: parsed.data, updatedAt: nowIso },
        encryptKey,
        nowIso,
      );
      networkTouched = true;
      outcomes.push({ id, status: 'imported', importedCount: 1 });
      return;
    }

    const spec = BACKUP_SECTION_SPECS[id];
    const tableSpecs = spec.tables ?? [];
    const settingSpecs = spec.settings ?? [];

    if (options.mode === 'replace') {
      for (const tableSpec of tableSpecs) {
        client.query(`DELETE FROM "${tableSpec.table}"`).run();
      }
      for (const settingSpec of settingSpecs) {
        const keysToDelete =
          id === 'system_settings' &&
          keepCurrentGlobal &&
          settingSpec.table === WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE
            ? settingSpec.keys.filter((key) => key !== GLOBAL_PROXY_SETTING_KEY)
            : settingSpec.keys;
        deleteSettingKeys(client, settingSpec.table, keysToDelete);
      }
    }

    let importedCount = 0;
    // Insert parents before dependents (reverse of the safe delete order).
    for (let i = tableSpecs.length - 1; i >= 0; i -= 1) {
      const tableSpec = tableSpecs[i];
      if (!tableSpec) continue;
      const parsedRows = parseTableArray(record[tableSpec.jsonKey], tableSpec.jsonKey);
      let rows = parsedRows;
      if (tableSpec.normalizeProxy && normalizeCustomToGlobal) {
        const normalized = normalizeTableCustomProxies(parsedRows);
        rows = normalized.rows;
        normalizedCustomProxyCount += normalized.normalizedCount;
        if (normalized.normalizedCount > 0) proxyTouched = true;
      }
      importedCount += insertTableRows(client, tableSpec.table, rows, encryptKey);
    }

    let warning: BackupSectionWarning | undefined;
    for (const settingSpec of settingSpecs) {
      const allowedKeys = new Set(settingSpec.keys);
      const rows = parseSettingArray(
        record[settingSpec.jsonKey],
        `${id}.${settingSpec.jsonKey}`,
      ).filter((row) => allowedKeys.has(row.key));
      for (const row of rows) {
        if (settingSpec.table === WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE) {
          if (id === 'system_settings' && row.key === GLOBAL_PROXY_SETTING_KEY) {
            if (keepCurrentGlobal) continue;
            proxyTouched = true;
            if (overrideGlobalProxy !== undefined) continue;
          }
          if (id === 'system_settings' && row.key === GUARD_SETTINGS_SETTING_KEY) {
            guardTouched = true;
            const parsed = guardSettingsSchema.safeParse(row.value);
            if (
              parsed.success &&
              parsed.data.enabled &&
              !parsed.data.remoteUrl &&
              !runtime.guard.status().installed
            ) {
              warning = 'guard_model_missing';
              writeSettingRow(
                client,
                settingSpec.table,
                { ...row, value: { ...parsed.data, enabled: false } },
                encryptKey,
                nowIso,
              );
              continue;
            }
          }
          if (
            id === 'ai_config' &&
            normalizeCustomToGlobal &&
            row.key === SYSTEM_ONE_SETTING_KEY &&
            typeof row.value === 'object' &&
            row.value !== null &&
            (row.value as Record<string, unknown>).proxyMode === 'custom'
          ) {
            normalizedCustomProxyCount += 1;
            proxyTouched = true;
            writeSettingRow(
              client,
              settingSpec.table,
              {
                ...row,
                value: {
                  ...(row.value as Record<string, unknown>),
                  proxyMode: 'inherit',
                  proxyUrl: null,
                },
              },
              encryptKey,
              nowIso,
            );
            continue;
          }
        }
        writeSettingRow(client, settingSpec.table, row, encryptKey, nowIso);
      }
      importedCount += rows.length;
    }

    if (spec.proxyTouchedAlways) proxyTouched = true;
    if (spec.guardTouchedAlways) guardTouched = true;
    if (spec.redactionTouched) redactionTouched = true;
    if (spec.mailAccountsTouched) mailAccountsTouched = true;

    outcomes.push({
      id,
      status: warning ? 'warning' : 'imported',
      importedCount,
      ...(warning ? { warning } : {}),
    });
  };

  // Apply parent sections before dependents with FK checks suspended during replace sweeps.
  const tx = client.transaction(() => {
    for (const id of IMPORT_APPLY_ORDER) {
      if (selected.has(id)) applySection(id);
    }
    if (overrideGlobalProxy !== undefined) {
      setDefaultProxyUrl(runtime.db, overrideGlobalProxy, nowMs, encryptKey);
      proxyTouched = true;
    }
    // Preserve ON DELETE CASCADE semantics when parent tables are replaced without history tables.
    if (options.mode === 'replace' && !selected.has('history_messages')) {
      if (selected.has('mail_accounts')) {
        client
          .query(
            'DELETE FROM "mailbox_cursors" WHERE "account_id" NOT IN (SELECT "id" FROM "mail_accounts")',
          )
          .run();
        client
          .query(
            'DELETE FROM "poll_logs" WHERE "account_id" NOT IN (SELECT "id" FROM "mail_accounts")',
          )
          .run();
      }
      if (selected.has('chat_channels')) {
        client
          .query(
            'DELETE FROM "quota_counters" WHERE "provider_account_id" NOT IN (SELECT "id" FROM "provider_accounts")',
          )
          .run();
      }
    }
    const fkViolations = client.query('PRAGMA foreign_key_check').all() as Array<{
      table: string;
      rowid: number;
      parent: string;
    }>;
    if (fkViolations.length > 0) {
      const first = fkViolations[0];
      throw new BackupError(
        'invalid_backup',
        `Backup violates foreign key integrity (${first?.table ?? 'unknown'} -> ${first?.parent ?? 'unknown'})`,
        400,
      );
    }
  });

  client.run('PRAGMA foreign_keys = OFF');
  try {
    tx();
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError(
      'import_failed',
      err instanceof Error ? err.message : 'Failed to import backup data',
      500,
      { cause: err },
    );
  } finally {
    client.run('PRAGMA foreign_keys = ON');
  }

  if (redactionTouched) ensureBuiltInRedactionRules(runtime.db, nowMs);
  if (guardTouched) runtime.guard.configure(getGuardSettings(runtime.db));
  if (networkTouched) runtime.network.reload();
  if (mailAccountsTouched) options.onMailAccountsChanged?.();
  if (proxyTouched) options.onProxyChanged?.();

  return {
    ok: true,
    mode: options.mode,
    restartRequired: networkTouched ? runtime.network.state().restartRequired : false,
    outcomes,
    ...(overrideGlobalProxy !== undefined ? { globalProxyApplied: true } : {}),
    ...(normalizeCustomToGlobal ? { normalizedCustomProxyCount } : {}),
  };
}
