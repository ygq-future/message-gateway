import type { Hono } from 'hono';
import { IngressNetworkError } from '../network';
import type { WebhookHubRuntime } from '../runtime';

/**
 * Operator-facing ingress network settings. Admin/internal ports stay untouched: this route only
 * reconfigures the isolated public webhook listener and its advertised address.
 */
function networkPayload(runtime: WebhookHubRuntime) {
  return { ...runtime.network.state(), adminPort: runtime.adminPort };
}

export function registerAdminNetworkRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/network', (c) => c.json({ ok: true, network: networkPayload(runtime) }));

  app.put('/api/network', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    try {
      await runtime.network.update(rawBody);
      return c.json({ ok: true, network: networkPayload(runtime) });
    } catch (err) {
      if (err instanceof IngressNetworkError) {
        return c.json(
          { ok: false, error: err.message, code: err.code },
          err.code === 'invalid' ? 400 : 409,
        );
      }
      throw err;
    }
  });
}
