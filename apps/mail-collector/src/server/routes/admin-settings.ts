import type { Hono } from 'hono';
import { getStoredGlobalMailProxyUrl } from '../proxy';
import type { MailCollectorRuntime } from '../runtime';

/**
 * Read-only proxy view for existing mailbox editors. The global proxy is saved only through the
 * Hub settings endpoint so all modules share one source.
 */
function readSettings(runtime: MailCollectorRuntime) {
  return {
    proxyUrl: getStoredGlobalMailProxyUrl(runtime.db),
  };
}

export function registerAdminSettingsRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  app.get('/api/settings', (c) => c.json({ ok: true, settings: readSettings(runtime) }));
}
