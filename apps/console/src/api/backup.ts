import type {
  BackupExportRequest,
  BackupImportMode,
  BackupImportResponse,
  BackupPreviewResponse,
  BackupProxyOverride,
  BackupProxyTestResponse,
  BackupSectionId,
  BackupSummaryResponse,
} from '@mg/shared/contracts';
import { withConsoleBasePath } from '../shared/base-path';
import { HubApiError, notifyUnauthorized, requestJson } from './http';

function parseFilename(disposition: string | null): string {
  const match = disposition?.match(/filename="([^"]+)"/i);
  return match?.[1] ?? 'message-gateway-backup.json';
}

export const backupApi = {
  getSummary: () => requestJson<BackupSummaryResponse>('/api/backup/summary'),

  exportBackup: async (request: BackupExportRequest): Promise<{ blob: Blob; filename: string }> => {
    const response = await fetch(withConsoleBasePath('/api/backup/export'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => null)) as {
        error?: string;
        code?: string;
      } | null;
      if (response.status === 401) notifyUnauthorized();
      throw new HubApiError(
        data?.error ?? `HTTP ${response.status}`,
        response.status,
        undefined,
        data?.code,
      );
    }
    return {
      blob: await response.blob(),
      filename: parseFilename(response.headers.get('content-disposition')),
    };
  },

  previewBackup: (payload: string, passphrase?: string) =>
    requestJson<BackupPreviewResponse>('/api/backup/preview', {
      method: 'POST',
      ignoreUnauthorizedCodes: ['passphrase_required', 'invalid_passphrase'],
      body: JSON.stringify({ payload, ...(passphrase ? { passphrase } : {}) }),
    }),

  testProxy: (proxyUrl: string) =>
    requestJson<BackupProxyTestResponse>('/api/backup/proxy/test', {
      method: 'POST',
      body: JSON.stringify({ proxyUrl }),
    }),

  testBackupProxy: (payload: string, passphrase?: string) =>
    requestJson<BackupProxyTestResponse>('/api/backup/proxy/test', {
      method: 'POST',
      ignoreUnauthorizedCodes: ['passphrase_required', 'invalid_passphrase'],
      body: JSON.stringify({
        useBackupGlobal: true,
        payload,
        ...(passphrase ? { passphrase } : {}),
      }),
    }),

  importBackup: (params: {
    payload: string;
    passphrase?: string;
    sections: BackupSectionId[];
    mode: BackupImportMode;
    proxyOverride?: BackupProxyOverride;
  }) =>
    requestJson<BackupImportResponse>('/api/backup/import', {
      method: 'POST',
      ignoreUnauthorizedCodes: ['passphrase_required', 'invalid_passphrase'],
      body: JSON.stringify({
        payload: params.payload,
        sections: params.sections,
        mode: params.mode,
        ...(params.passphrase ? { passphrase: params.passphrase } : {}),
        ...(params.proxyOverride ? { proxyOverride: params.proxyOverride } : {}),
      }),
    }),
};
