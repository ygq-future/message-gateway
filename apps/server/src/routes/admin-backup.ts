import { formatZodIssues, readJsonBody } from '@mg/shared';
import {
  backupExportRequestSchema,
  backupImportRequestSchema,
  backupPreviewRequestSchema,
} from '@mg/shared/contracts';
import type { Hono } from 'hono';
import { BackupError } from '../backup/envelope';
import { exportBackup, getBackupSummary, importBackup, previewBackup } from '../backup/service';
import type { WebhookHubRuntime } from '../runtime';

function backupFilename(nowMs: number): string {
  const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `message-gateway-backup-${stamp}.json`;
}

export function registerAdminBackupRoutes(
  app: Hono,
  runtime: WebhookHubRuntime,
  onProxyChanged?: () => void,
): void {
  app.get('/api/backup/summary', (c) => c.json(getBackupSummary(runtime)));

  app.post('/api/backup/export', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json(
        { ok: false, code: 'invalid_request', error: 'Invalid JSON request body' },
        400,
      );
    }
    const parsed = backupExportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: 'invalid_request',
          error: 'Invalid backup export request',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json(
        { ok: false, code: 'invalid_request', error: 'Invalid JSON request body' },
        400,
      );
    }
    const parsed = backupPreviewRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: 'invalid_request',
          error: 'Invalid backup preview request',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json(
        { ok: false, code: 'invalid_request', error: 'Invalid JSON request body' },
        400,
      );
    }
    const parsed = backupImportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          code: 'invalid_request',
          error: 'Invalid backup import request',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    try {
      const result = await importBackup(runtime, parsed.data.payload, {
        sections: parsed.data.sections,
        mode: parsed.data.mode,
        passphrase: parsed.data.passphrase,
        onProxyChanged,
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
