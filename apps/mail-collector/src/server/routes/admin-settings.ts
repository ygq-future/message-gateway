import { z } from 'zod';
import type { Hono } from 'hono';
import { getStoredGlobalMailProxyUrl, mailProxyUrlSchema, setGlobalMailProxyUrl } from '../proxy';
import type { MailCollectorRuntime } from '../runtime';
import { formatIssues, readJsonBody } from './http';

const settingsPatchSchema = z.object({
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
});

function readSettings(runtime: MailCollectorRuntime) {
  return {
    proxyUrl: getStoredGlobalMailProxyUrl(runtime.db),
  };
}

export function registerAdminSettingsRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  app.get('/api/settings', (c) => c.json({ ok: true, settings: readSettings(runtime) }));

  app.patch('/api/settings', async (c) => {
    const raw = await readJsonBody(c);
    if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = settingsPatchSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid settings payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    if (parsed.data.proxyUrl !== undefined) {
      setGlobalMailProxyUrl(runtime.db, parsed.data.proxyUrl, runtime.now());
      runtime.scheduler.refresh();
    }
    return c.json({ ok: true, settings: readSettings(runtime) });
  });
}
