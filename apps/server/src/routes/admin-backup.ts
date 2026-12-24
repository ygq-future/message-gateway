import { parseJsonBody } from '@mg/shared';
import {
  backupExportRequestSchema,
  backupImportRequestSchema,
  backupPreviewRequestSchema,
  backupProxyTestRequestSchema,
  type BackupProxyTestResponse,
} from '@mg/shared/contracts';
import type { Hono } from 'hono';
import { BackupError } from '../backup/envelope';
import { probeHttpProxy } from '../backup/proxy-probe';
import {
  exportBackup,
  getBackupGlobalProxyUrl,
  getBackupSummary,
  importBackup,
  previewBackup,
} from '../backup/service';
import type { WebhookHubRuntime } from '../runtime';

function backupFilename(nowMs: number): string {
  const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `message-gateway-backup-${stamp}.json`;
}

export function registerAdminBackupRoutes(
  app: Hono,
  runtime: WebhookHubRuntime,
  onProxyChanged?: () => void,
  probeProxy: (proxyUrl: string) => Promise<BackupProxyTestResponse> = probeHttpProxy,
  onMailAccountsChanged?: () => void,
): void {
  app.get('/api/backup/summary', (c) => c.json(getBackupSummary(runtime)));

  app.post('/api/backup/proxy/test', async (c) => {
    const parsed = await parseJsonBody(
      c,
      backupProxyTestRequestSchema,
      'Invalid proxy test request',
      { code: 'invalid_request' },
    );
    if (!parsed.ok) return parsed.response;
    if ('useBackupGlobal' in parsed.data) {
      try {
        const backupProxyUrl = await getBackupGlobalProxyUrl(
          parsed.data.payload,
          parsed.data.passphrase,
        );
        if (!backupProxyUrl) {
          return c.json({
            ok: true,
            proxyUrl: '',
            reachable: true,
            latencyMs: 0,
          });
        }
        const result = await probeProxy(backupProxyUrl);
        return c.json(result);
      } catch (err) {
        if (err instanceof BackupError) {
          return c.json({ ok: false, code: err.code, error: err.message }, err.httpStatus);
        }
        throw err;
      }
    }
    const result = await probeProxy(parsed.data.proxyUrl);
    return c.json(result);
  });

  app.post('/api/backup/export', async (c) => {
    const parsed = await parseJsonBody(
      c,
      backupExportRequestSchema,
      'Invalid backup export request',
      { code: 'invalid_request' },
    );
    if (!parsed.ok) return parsed.response;
    try {
      const envelope = await exportBackup(runtime, parsed.data);
      const filename = backupFilename(runtime.now());
      return new Response(`${JSON.stringify(envelope, null, 2)}\n`, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="${filename}"`,
          'cache-control': 'no-store',
        },
      });
    } catch (err) {
      if (err instanceof BackupError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.httpStatus);
      }
      throw err;
    }
  });

  app.post('/api/backup/preview', async (c) => {
    const parsed = await parseJsonBody(
      c,
      backupPreviewRequestSchema,
      'Invalid backup preview request',
      { code: 'invalid_request' },
    );
    if (!parsed.ok) return parsed.response;
    try {
      const preview = await previewBackup(runtime, parsed.data.payload, parsed.data.passphrase);
      return c.json(preview);
    } catch (err) {
      if (err instanceof BackupError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.httpStatus);
      }
      throw err;
    }
  });

  app.post('/api/backup/import', async (c) => {
    const parsed = await parseJsonBody(
      c,
      backupImportRequestSchema,
      'Invalid backup import request',
      { code: 'invalid_request' },
    );
    if (!parsed.ok) return parsed.response;
    try {
      const result = await importBackup(runtime, parsed.data.payload, {
        sections: parsed.data.sections,
        mode: parsed.data.mode,
        passphrase: parsed.data.passphrase,
        proxyOverride: parsed.data.proxyOverride,
        onProxyChanged,
        onMailAccountsChanged,
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof BackupError) {
        return c.json({ ok: false, code: err.code, error: err.message }, err.httpStatus);
      }
      throw err;
    }
  });
}
