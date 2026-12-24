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
import { requestJson, requestResponse } from './http';

function parseFilename(disposition: string | null): string {
  const match = disposition?.match(/filename="([^"]+)"/i);
  return match?.[1] ?? 'message-gateway-backup.json';
}

export const backupApi = {
  getSummary: () => requestJson<BackupSummaryResponse>('/api/backup/summary'),

  exportBackup: async (request: BackupExportRequest): Promise<{ blob: Blob; filename: string }> => {
    const response = await requestResponse('/api/backup/export', {
      method: 'POST',
      body: JSON.stringify(request),
    });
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
