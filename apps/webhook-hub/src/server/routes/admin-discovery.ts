import type { Context, Hono } from 'hono';
import type { WebhookHubRuntime } from '../runtime';

async function parseOptionalJson(
  c: Context,
): Promise<{ ok: true; body?: unknown } | { ok: false }> {
  const raw = await c.req.text();
  if (raw.trim().length === 0) return { ok: true };
  try {
    return { ok: true, body: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

/**
 * Paired internal Mail Collector discovery & management proxy.
 * Mailboxes live in Mail Collector and are never exposed as editable external webhook sources;
 * Hub proxies management actions through the paired internal channel without storing credentials.
 */
export function registerAdminDiscoveryRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  const proxyMail = async (
    c: Context,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
  ) => {
    let body: unknown;
    if (method === 'POST' || method === 'PATCH') {
      const parsed = await parseOptionalJson(c);
      if (!parsed.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      body = parsed.body;
    }
    const res = await runtime.mailSources.forwardJson(method, path, body);
    return c.json(res.data, res.status as 200);
  };

  app.get('/api/discovery/mailboxes', async (c) => {
    const force = ['1', 'true', 'yes'].includes((c.req.query('refresh') ?? '').toLowerCase());
    const discovery = await runtime.mailSources.listMailboxes({ force });
    return c.json({ ok: true, ...discovery });
  });

  app.get('/api/mailboxes/presets', (c) => proxyMail(c, 'GET', '/internal/v1/presets'));
  app.post('/api/mailboxes/probe', (c) => proxyMail(c, 'POST', '/internal/v1/mailboxes/probe'));
  app.post('/api/mailboxes', (c) => proxyMail(c, 'POST', '/internal/v1/mailboxes'));
  app.patch('/api/mailboxes/:id', (c) =>
    proxyMail(c, 'PATCH', `/internal/v1/mailboxes/${encodeURIComponent(c.req.param('id'))}`),
  );
  app.delete('/api/mailboxes/:id', (c) =>
    proxyMail(c, 'DELETE', `/internal/v1/mailboxes/${encodeURIComponent(c.req.param('id'))}`),
  );
  app.post('/api/mailboxes/:id/probe', (c) =>
    proxyMail(c, 'POST', `/internal/v1/mailboxes/${encodeURIComponent(c.req.param('id'))}/probe`),
  );
  app.post('/api/mailboxes/:id/poll', (c) =>
    proxyMail(c, 'POST', `/internal/v1/mailboxes/${encodeURIComponent(c.req.param('id'))}/poll`),
  );
}
