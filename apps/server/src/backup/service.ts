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

function detectGuardWarning(
  runtime: WebhookHubRuntime,
  sectionData: unknown,
): BackupSectionWarning | undefined {
  if (!sectionData || typeof sectionData !== 'object') return undefined;
  const hubSettings = (sectionData as Record<string, unknown>).hubSettings;
  if (!Array.isArray(hubSettings)) return undefined;
  const guardEntry = hubSettings.find(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).key === GUARD_SETTINGS_SETTING_KEY,
  ) as { value?: unknown } | undefined;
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
  const sys = sections.system_settings;
  if (!sys || typeof sys !== 'object') return null;
  const hubSettings = (sys as Record<string, unknown>).hubSettings;
  if (!Array.isArray(hubSettings)) return null;
  const entry = hubSettings.find(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      (item as Record<string, unknown>).key === GLOBAL_PROXY_SETTING_KEY,
  ) as { value?: unknown } | undefined;
  if (!entry || typeof entry.value !== 'string') return null;
  const trimmed = entry.value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function countCustomProxyRows(sectionData: unknown, field: string): number {
  if (!sectionData || typeof sectionData !== 'object') return 0;
  const rows = (sectionData as Record<string, unknown>)[field];
  if (!Array.isArray(rows)) return 0;
  let count = 0;
  for (const row of rows) {
    if (
      typeof row === 'object' &&
      row !== null &&
      (row as Record<string, unknown>).proxy_mode === 'custom'
    ) {
      count += 1;
    }
  }
  return count;
}

function hasSystemOneCustomProxy(sectionData: unknown): boolean {
  if (!sectionData || typeof sectionData !== 'object') return false;
  const hubSettings = (sectionData as Record<string, unknown>).hubSettings;
  if (!Array.isArray(hubSettings)) return false;
  const entry = hubSettings.find(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      (item as Record<string, unknown>).key === SYSTEM_ONE_SETTING_KEY,
  ) as { value?: unknown } | undefined;
  if (!entry || typeof entry.value !== 'object' || entry.value === null) return false;
  return (entry.value as Record<string, unknown>).proxyMode === 'custom';
}

function summarizeBackupProxies(
  sections: Partial<Record<BackupSectionId, unknown>>,
): BackupPreviewProxySummary {
  const rawGlobal = readBackupGlobalProxyRaw(sections);
  const mailAccounts = countCustomProxyRows(sections.mail_accounts, 'mailAccounts');
  const providerAccounts = countCustomProxyRows(sections.chat_channels, 'providerAccounts');
  const aiProviders = countCustomProxyRows(sections.ai_config, 'aiProviders');
  const systemOne = hasSystemOneCustomProxy(sections.ai_config);
  return {
    globalProxyUrl: rawGlobal ? redactProxyCredentials(rawGlobal) : null,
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
  const counts: Record<BackupSectionId, number> = {
    sources:
      countTableRows(client, 'sources') + countTableRows(client, 'source_notification_states'),
    mail_accounts: countTableRows(client, 'mail_accounts'),
    chat_channels:
      countTableRows(client, 'provider_accounts') +
      countTableRows(client, 'channel_aliases') +
      countTableRows(client, 'channel_bindings'),
    routing_rules:
      countTableRows(client, 'routing_rules') +
      countSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, ROUTING_SETTING_KEYS),
    redaction_rules: countTableRows(client, 'redaction_rules'),
    ai_config:
      countTableRows(client, 'ai_providers') +
      countSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, AI_SETTING_KEYS),
    system_settings:
      countSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, HUB_SYSTEM_SETTING_KEYS) +
      countSettingKeys(client, CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE, CHAT_SYSTEM_SETTING_KEYS),
    network_ingress: countSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, [
      INGRESS_NETWORK_SETTING_KEY,
    ]),
    admin_2fa: countSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, [AUTH_MFA_SETTING_KEY]),
    history_messages:
      countTableRows(client, 'event_audits') +
      countTableRows(client, 'delivery_jobs') +
      countTableRows(client, 'push_outbox') +
      countTableRows(client, 'poll_logs') +
      countTableRows(client, 'mailbox_cursors') +
      countTableRows(client, 'quota_counters'),
    ai_failures: countTableRows(client, 'ai_failures'),
  };

  return {
    ok: true,
    appVersion: APP_VERSION,
    sections: BACKUP_SECTIONS.map((meta) => ({ ...meta, count: counts[meta.id] })),
  };
}

export async function exportBackup(
  runtime: WebhookHubRuntime,
  options: { sections: readonly BackupSectionId[]; passphrase: string },
): Promise<EncryptedBackupEnvelope> {
  const client = runtime.db.client;
  const encryptKey = runtime.secrets.encryptKey;
  const selected = new Set(options.sections);
  const sections: Partial<Record<BackupSectionId, unknown>> = {};

  if (selected.has('sources')) {
    sections.sources = {
      sources: exportTableRows(client, 'sources', encryptKey),
      sourceNotificationStates: exportTableRows(client, 'source_notification_states', encryptKey),
    };
  }
  if (selected.has('mail_accounts')) {
    sections.mail_accounts = { mailAccounts: exportTableRows(client, 'mail_accounts', encryptKey) };
  }
  if (selected.has('chat_channels')) {
    sections.chat_channels = {
      providerAccounts: exportTableRows(client, 'provider_accounts', encryptKey),
      channelAliases: exportTableRows(client, 'channel_aliases', encryptKey),
      channelBindings: exportTableRows(client, 'channel_bindings', encryptKey),
    };
  }
  if (selected.has('routing_rules')) {
    sections.routing_rules = {
      routingRules: exportTableRows(client, 'routing_rules', encryptKey),
      hubSettings: readSettingRows(
        client,
        WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        ROUTING_SETTING_KEYS,
        encryptKey,
      ),
    };
  }
  if (selected.has('redaction_rules')) {
    sections.redaction_rules = {
      redactionRules: exportTableRows(client, 'redaction_rules', encryptKey),
    };
  }
  if (selected.has('ai_config')) {
    sections.ai_config = {
      aiProviders: exportTableRows(client, 'ai_providers', encryptKey),
      hubSettings: readSettingRows(
        client,
        WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        AI_SETTING_KEYS,
        encryptKey,
      ),
    };
  }
  if (selected.has('system_settings')) {
    sections.system_settings = {
      hubSettings: readSettingRows(
        client,
        WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        HUB_SYSTEM_SETTING_KEYS,
        encryptKey,
      ),
      chatSettings: readSettingRows(
        client,
        CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE,
        CHAT_SYSTEM_SETTING_KEYS,
        encryptKey,
      ),
    };
  }
  if (selected.has('network_ingress')) {
    const rows = readSettingRows(
      client,
      WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
      [INGRESS_NETWORK_SETTING_KEY],
      encryptKey,
    );
    sections.network_ingress = { settings: rows[0]?.value ?? runtime.network.settings() };
  }
  if (selected.has('admin_2fa')) {
    sections.admin_2fa = {
      hubSettings: readSettingRows(
        client,
        WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
        [AUTH_MFA_SETTING_KEY],
        encryptKey,
      ),
    };
  }
  if (selected.has('history_messages')) {
    sections.history_messages = {
      eventAudits: exportTableRows(client, 'event_audits', encryptKey),
      deliveryJobs: exportTableRows(client, 'delivery_jobs', encryptKey),
      pushOutbox: exportTableRows(client, 'push_outbox', encryptKey),
      pollLogs: exportTableRows(client, 'poll_logs', encryptKey),
      mailboxCursors: exportTableRows(client, 'mailbox_cursors', encryptKey),
      quotaCounters: exportTableRows(client, 'quota_counters', encryptKey),
    };
  }
  if (selected.has('ai_failures')) {
    sections.ai_failures = { aiFailures: exportTableRows(client, 'ai_failures', encryptKey) };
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
    proxySummary: summarizeBackupProxies(sections),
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
  const normalizeCustomToGlobal = options.proxyOverride?.normalizeCustomToGlobal ?? false;

  let overrideGlobalProxy: string | null | undefined;
  if (options.proxyOverride && options.proxyOverride.globalProxyUrl !== undefined) {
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
  let normalizedCustomProxyCount = 0;

  const replaceTables = (tables: readonly string[]) => {
    if (options.mode !== 'replace') return;
    for (const table of tables) {
      client.query(`DELETE FROM "${table}"`).run();
    }
  };

  const applySection = (id: BackupSectionId): void => {
    const data = sections[id];
    if (data === undefined || typeof data !== 'object' || data === null) return;
    const record = data as Record<string, unknown>;

    switch (id) {
      case 'sources': {
        replaceTables(['source_notification_states', 'sources']);
        const n1 = insertTableRows(
          client,
          'sources',
          parseTableArray(record.sources, 'sources'),
          encryptKey,
        );
        const n2 = insertTableRows(
          client,
          'source_notification_states',
          parseTableArray(record.sourceNotificationStates, 'sourceNotificationStates'),
          encryptKey,
        );
        outcomes.push({ id, status: 'imported', importedCount: n1 + n2 });
        return;
      }
      case 'mail_accounts': {
        replaceTables(['mail_accounts']);
        const parsedRows = parseTableArray(record.mailAccounts, 'mailAccounts');
        const normalized = normalizeCustomToGlobal
          ? normalizeTableCustomProxies(parsedRows)
          : { rows: parsedRows, normalizedCount: 0 };
        normalizedCustomProxyCount += normalized.normalizedCount;
        const count = insertTableRows(client, 'mail_accounts', normalized.rows, encryptKey);
        proxyTouched = true;
        outcomes.push({ id, status: 'imported', importedCount: count });
        return;
      }
      case 'chat_channels': {
        replaceTables(['channel_bindings', 'channel_aliases', 'provider_accounts']);
        const parsedAccounts = parseTableArray(record.providerAccounts, 'providerAccounts');
        const normalized = normalizeCustomToGlobal
          ? normalizeTableCustomProxies(parsedAccounts)
          : { rows: parsedAccounts, normalizedCount: 0 };
        normalizedCustomProxyCount += normalized.normalizedCount;
        const n1 = insertTableRows(client, 'provider_accounts', normalized.rows, encryptKey);
        const n2 = insertTableRows(
          client,
          'channel_aliases',
          parseTableArray(record.channelAliases, 'channelAliases'),
          encryptKey,
        );
        const n3 = insertTableRows(
          client,
          'channel_bindings',
          parseTableArray(record.channelBindings, 'channelBindings'),
          encryptKey,
        );
        if (normalized.normalizedCount > 0) proxyTouched = true;
        outcomes.push({ id, status: 'imported', importedCount: n1 + n2 + n3 });
        return;
      }
      case 'routing_rules': {
        replaceTables(['routing_rules']);
        if (options.mode === 'replace') {
          deleteSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, ROUTING_SETTING_KEYS);
        }
        const n1 = insertTableRows(
          client,
          'routing_rules',
          parseTableArray(record.routingRules, 'routingRules'),
          encryptKey,
        );
        const settingsRows = parseSettingArray(record.hubSettings, 'routing_rules.hubSettings');
        for (const row of settingsRows) {
          writeSettingRow(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, row, encryptKey, nowIso);
        }
        outcomes.push({ id, status: 'imported', importedCount: n1 + settingsRows.length });
        return;
      }
      case 'redaction_rules': {
        replaceTables(['redaction_rules']);
        const count = insertTableRows(
          client,
          'redaction_rules',
          parseTableArray(record.redactionRules, 'redactionRules'),
          encryptKey,
        );
        redactionTouched = true;
        outcomes.push({ id, status: 'imported', importedCount: count });
        return;
      }
      case 'ai_config': {
        replaceTables(['ai_providers']);
        if (options.mode === 'replace') {
          deleteSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, AI_SETTING_KEYS);
        }
        const parsedProviders = parseTableArray(record.aiProviders, 'aiProviders');
        const normalized = normalizeCustomToGlobal
          ? normalizeTableCustomProxies(parsedProviders)
          : { rows: parsedProviders, normalizedCount: 0 };
        normalizedCustomProxyCount += normalized.normalizedCount;
        const n1 = insertTableRows(client, 'ai_providers', normalized.rows, encryptKey);
        const settingsRows = parseSettingArray(record.hubSettings, 'ai_config.hubSettings');
        for (const row of settingsRows) {
          if (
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
              WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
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
          writeSettingRow(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, row, encryptKey, nowIso);
        }
        if (normalized.normalizedCount > 0) proxyTouched = true;
        outcomes.push({ id, status: 'imported', importedCount: n1 + settingsRows.length });
        return;
      }
      case 'system_settings': {
        if (options.mode === 'replace') {
          deleteSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, HUB_SYSTEM_SETTING_KEYS);
          deleteSettingKeys(client, CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE, CHAT_SYSTEM_SETTING_KEYS);
        }
        const hubRows = parseSettingArray(record.hubSettings, 'system_settings.hubSettings');
        const chatRows = parseSettingArray(record.chatSettings, 'system_settings.chatSettings');
        let warning: BackupSectionWarning | undefined;
        for (const row of hubRows) {
          if (row.key === GLOBAL_PROXY_SETTING_KEY) {
            proxyTouched = true;
            if (overrideGlobalProxy !== undefined) continue;
          }
          if (row.key === GUARD_SETTINGS_SETTING_KEY) {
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
                WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE,
                { ...row, value: { ...parsed.data, enabled: false } },
                encryptKey,
                nowIso,
              );
              continue;
            }
          }
          writeSettingRow(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, row, encryptKey, nowIso);
        }
        for (const row of chatRows) {
          writeSettingRow(client, CHAT_GATEWAY_SYSTEM_SETTINGS_TABLE, row, encryptKey, nowIso);
        }
        outcomes.push({
          id,
          status: warning ? 'warning' : 'imported',
          importedCount: hubRows.length + chatRows.length,
          ...(warning ? { warning } : {}),
        });
        return;
      }
      case 'network_ingress': {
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
      case 'admin_2fa': {
        if (options.mode === 'replace') {
          deleteSettingKeys(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, [AUTH_MFA_SETTING_KEY]);
        }
        const hubRows = parseSettingArray(record.hubSettings, 'admin_2fa.hubSettings');
        for (const row of hubRows) {
          writeSettingRow(client, WEBHOOK_HUB_SYSTEM_SETTINGS_TABLE, row, encryptKey, nowIso);
        }
        outcomes.push({ id, status: 'imported', importedCount: hubRows.length });
        return;
      }
      case 'history_messages': {
        replaceTables([
          'event_audits',
          'delivery_jobs',
          'push_outbox',
          'poll_logs',
          'mailbox_cursors',
          'quota_counters',
        ]);
        const total =
          insertTableRows(
            client,
            'event_audits',
            parseTableArray(record.eventAudits, 'eventAudits'),
            encryptKey,
          ) +
          insertTableRows(
            client,
            'delivery_jobs',
            parseTableArray(record.deliveryJobs, 'deliveryJobs'),
            encryptKey,
          ) +
          insertTableRows(
            client,
            'push_outbox',
            parseTableArray(record.pushOutbox, 'pushOutbox'),
            encryptKey,
          ) +
          insertTableRows(
            client,
            'poll_logs',
            parseTableArray(record.pollLogs, 'pollLogs'),
            encryptKey,
          ) +
          insertTableRows(
            client,
            'mailbox_cursors',
            parseTableArray(record.mailboxCursors, 'mailboxCursors'),
            encryptKey,
          ) +
          insertTableRows(
            client,
            'quota_counters',
            parseTableArray(record.quotaCounters, 'quotaCounters'),
            encryptKey,
          );
        outcomes.push({ id, status: 'imported', importedCount: total });
        return;
      }
      case 'ai_failures': {
        replaceTables(['ai_failures']);
        const count = insertTableRows(
          client,
          'ai_failures',
          parseTableArray(record.aiFailures, 'aiFailures'),
          encryptKey,
        );
        outcomes.push({ id, status: 'imported', importedCount: count });
        return;
      }
    }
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
