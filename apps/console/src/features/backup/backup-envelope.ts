import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  type BackupImportMode,
  type BackupSectionGroup,
} from '@mg/shared/contracts';

/**
 * Returns true when merge import should preserve the host's existing working global proxy
 * instead of prompting to replace it with an unreachable backup proxy.
 */
export function shouldKeepCurrentProxyOnMerge(input: {
  mode: BackupImportMode;
  backupProxyOk: boolean | null;
  currentGlobalProxyUrl: string | null | undefined;
  currentGlobalProxyUnhealthy: boolean;
}): boolean {
  return (
    input.mode === 'merge' &&
    input.backupProxyOk === false &&
    Boolean(input.currentGlobalProxyUrl) &&
    !input.currentGlobalProxyUnhealthy
  );
}

export const GROUP_ORDER: readonly BackupSectionGroup[] = [
  'ingress',
  'delivery',
  'pipeline',
  'system',
  'host',
  'security',
  'history',
];

export function groupItems<T extends { group: BackupSectionGroup }>(
  items: readonly T[],
): Array<{ group: BackupSectionGroup; items: T[] }> {
  const map = new Map<BackupSectionGroup, T[]>();
  for (const item of items) {
    const bucket = map.get(item.group) ?? [];
    bucket.push(item);
    map.set(item.group, bucket);
  }
  return GROUP_ORDER.filter((group) => map.has(group)).map((group) => ({
    group,
    items: map.get(group) ?? [],
  }));
}

export type DetectedBackupEnvelope =
  | { kind: 'encrypted' }
  | { kind: 'plain' }
  | { kind: 'invalid' }
  | { kind: 'unsupported_version'; version: string };

/** Inspects backup JSON envelope locally so encrypted files prompt before any network request. */
export function detectBackupEnvelope(rawText: string): DetectedBackupEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { kind: 'invalid' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'invalid' };
  }
  const record = parsed as Record<string, unknown>;
  if (record.format !== BACKUP_FORMAT) return { kind: 'invalid' };
  if (record.version !== BACKUP_VERSION) {
    const version =
      typeof record.version === 'string' || typeof record.version === 'number'
        ? String(record.version)
        : 'unknown';
    return { kind: 'unsupported_version', version };
  }
  if (record.encrypted === true) {
    const validEncrypted =
      typeof record.kdf === 'object' &&
      record.kdf !== null &&
      typeof record.cipher === 'string' &&
      typeof record.iv === 'string' &&
      typeof record.tag === 'string' &&
      typeof record.ciphertext === 'string';
    return validEncrypted ? { kind: 'encrypted' } : { kind: 'invalid' };
  }
  if (record.encrypted === false && typeof record.data === 'object' && record.data !== null) {
    return { kind: 'plain' };
  }
  return { kind: 'invalid' };
}
