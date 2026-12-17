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

export function registerAdminDestinationRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  const proxyWrite = async (
    c: Context,
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    opts?: { invalidateChannels?: boolean },
  ) => {
    let body: unknown;
    if (method !== 'DELETE') {
      const parsed = await parseOptionalJson(c);
      if (!parsed.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
      body = parsed.body;
    }
    const res = await runtime.gateway.forwardJson(method, path, body);
    if (opts?.invalidateChannels && res.status >= 200 && res.status < 300) {
      await runtime.gateway.listChannels({ force: true }).catch(() => undefined);
    }
    return c.json(res.data, res.status as 200);
  };

  app.get('/api/destinations', async (c) => {
    const result = await runtime.gateway.listDestinations();
    return c.json({
      ok: result.ok,
      destinations: result.destinations,
      stale: result.stale,
      ...(result.offline ? { offline: true } : {}),
      ...(result.error ? { error: result.error } : {}),
    });
  });

  app.post('/api/destinations', (c) =>
    proxyWrite(c, 'POST', '/internal/v1/destinations', { invalidateChannels: true }),
  );
  app.patch('/api/destinations/:id', (c) =>
    proxyWrite(c, 'PATCH', `/internal/v1/destinations/${encodeURIComponent(c.req.param('id'))}`, {
      invalidateChannels: true,
    }),
  );
  app.delete('/api/destinations/:id', (c) =>
    proxyWrite(c, 'DELETE', `/internal/v1/destinations/${encodeURIComponent(c.req.param('id'))}`, {
      invalidateChannels: true,
    }),
  );
  app.post('/api/destinations/:id/test', (c) =>
    proxyWrite(
      c,
      'POST',
      `/internal/v1/destinations/${encodeURIComponent(c.req.param('id'))}/test`,
    ),
  );

  app.post('/api/destination-groups', (c) =>
    proxyWrite(c, 'POST', '/internal/v1/destination-groups', { invalidateChannels: true }),
  );
  app.patch('/api/destination-groups/:id', (c) =>
    proxyWrite(
      c,
      'PATCH',
      `/internal/v1/destination-groups/${encodeURIComponent(c.req.param('id'))}`,
      { invalidateChannels: true },
    ),
  );

  app.get('/api/gateway/providers', async (c) => {
    const providerType = c.req.query('providerType');
    const path = providerType
      ? `/internal/v1/providers?providerType=${encodeURIComponent(providerType)}`
      : '/internal/v1/providers';
    const res = await runtime.gateway.forwardJson('GET', path);
    return c.json(res.data, res.status as 200);
  });
  app.post('/api/gateway/providers', (c) => proxyWrite(c, 'POST', '/internal/v1/providers'));
  app.post('/api/gateway/providers/verify', (c) =>
    proxyWrite(c, 'POST', '/internal/v1/providers/verify'),
  );

  app.post('/api/gateway/binding-sessions', (c) =>
    proxyWrite(c, 'POST', '/internal/v1/binding-sessions'),
  );
  app.get('/api/gateway/binding-sessions/:id', async (c) => {
    const res = await runtime.gateway.forwardJson(
      'GET',
      `/internal/v1/binding-sessions/${encodeURIComponent(c.req.param('id'))}`,
    );
    return c.json(res.data, res.status as 200);
  });
  app.delete('/api/gateway/binding-sessions/:id', (c) =>
    proxyWrite(
      c,
      'DELETE',
      `/internal/v1/binding-sessions/${encodeURIComponent(c.req.param('id'))}`,
    ),
  );

  app.post('/api/gateway/bindings/:id/switch-provider', (c) =>
    proxyWrite(
      c,
      'POST',
      `/internal/v1/bindings/${encodeURIComponent(c.req.param('id'))}/switch-provider`,
      { invalidateChannels: true },
    ),
  );

  app.get('/api/gateway/overview', async (c) => {
    const res = await runtime.gateway.getOverview();
    if (!res.ok) {
      return c.json({ ok: false, offline: res.offline, error: res.error }, 503);
    }
    return c.json(res.overview, 200);
  });
}
