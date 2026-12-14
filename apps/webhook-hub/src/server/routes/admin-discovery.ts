import type { Hono } from 'hono';
import type { WebhookHubRuntime } from '../runtime';

/**
 * Read-only discovery of paired internal sources. Mailboxes live in Mail Collector and are never
 * exposed as editable external sources; routing only needs stable mailbox ids.
 */
export function registerAdminDiscoveryRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/discovery/mailboxes', async (c) => {
    const force = ['1', 'true', 'yes'].includes((c.req.query('refresh') ?? '').toLowerCase());
    const discovery = await runtime.mailSources.listMailboxes({ force });
    return c.json({ ok: true, ...discovery });
  });
}
