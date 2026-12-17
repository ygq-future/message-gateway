import type { Context, Hono } from 'hono';
import type { WebhookHubRuntime } from '../runtime';

interface BindingSessionLike {
  id?: unknown;
  providerAccountId?: unknown;
  providerAccountName?: unknown;
  providerType?: unknown;
  code?: unknown;
  command?: unknown;
  commandText?: unknown;
  status?: unknown;
  ttlSeconds?: unknown;
  createdAt?: unknown;
  expiresAt?: unknown;
  remainingMs?: unknown;
  remainingSeconds?: unknown;
  capturedTargetType?: unknown;
  capturedTargetId?: unknown;
  capturedTargetLabel?: unknown;
  capturedSender?: unknown;
  capturedChatKind?: unknown;
  matchedTarget?: {
    targetType?: unknown;
    targetId?: unknown;
    senderName?: unknown;
    chatKind?: unknown;
    capturedAt?: unknown;
  } | null;
  error?: unknown;
  diagnostic?: unknown;
}

function normalizeBindingSession(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const session = raw as BindingSessionLike;
  const matched = session.matchedTarget ?? null;
  const remainingMs =
    typeof session.remainingMs === 'number'
      ? session.remainingMs
      : typeof session.remainingSeconds === 'number'
        ? session.remainingSeconds * 1000
        : 0;
  const expiresAtMs =
    typeof session.expiresAt === 'number'
      ? session.expiresAt
      : typeof session.expiresAt === 'string'
        ? Date.parse(session.expiresAt)
        : 0;
  const command =
    typeof session.command === 'string'
      ? session.command
      : typeof session.commandText === 'string'
        ? session.commandText
        : '';
  const remainingSeconds =
    typeof session.remainingSeconds === 'number'
      ? session.remainingSeconds
      : Math.ceil(remainingMs / 1000);
  return {
    ...session,
    command,
    commandText: typeof session.commandText === 'string' ? session.commandText : command,
    expiresAt: expiresAtMs,
    expiresAtIso: typeof session.expiresAt === 'string' ? session.expiresAt : undefined,
    remainingMs,
    remainingSeconds,
    capturedTargetType: session.capturedTargetType ?? matched?.targetType ?? null,
    capturedTargetId: session.capturedTargetId ?? matched?.targetId ?? null,
    capturedTargetLabel: session.capturedTargetLabel ?? matched?.senderName ?? null,
    capturedSender: session.capturedSender ?? matched?.senderName ?? null,
    capturedChatKind: session.capturedChatKind ?? matched?.chatKind ?? null,
  };
}

function normalizeBindingResponse(data: Record<string, unknown>): Record<string, unknown> {
  if (!('session' in data)) return data;
  return { ...data, session: normalizeBindingSession(data.session) };
}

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

  app.post('/api/gateway/binding-sessions', async (c) => {
    const parsed = await parseOptionalJson(c);
    if (!parsed.ok) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const res = await runtime.gateway.forwardJson(
      'POST',
      '/internal/v1/binding-sessions',
      parsed.body,
    );
    return c.json(normalizeBindingResponse(res.data), res.status as 200);
  });
  app.get('/api/gateway/binding-sessions/:id', async (c) => {
    const res = await runtime.gateway.forwardJson(
      'GET',
      `/internal/v1/binding-sessions/${encodeURIComponent(c.req.param('id'))}`,
    );
    return c.json(normalizeBindingResponse(res.data), res.status as 200);
  });
  app.delete('/api/gateway/binding-sessions/:id', async (c) => {
    const res = await runtime.gateway.forwardJson(
      'DELETE',
      `/internal/v1/binding-sessions/${encodeURIComponent(c.req.param('id'))}`,
    );
    return c.json(normalizeBindingResponse(res.data), res.status as 200);
  });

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
      return c.json({ ok: false, error: res.error }, 503);
    }
    return c.json(res.overview, 200);
  });
}
