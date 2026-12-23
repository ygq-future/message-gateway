import { preserveRedactedProxyUrl, readJsonBody, redactProxyCredentials } from '@mg/shared';
import { proxyTestRequestSchema } from '@mg/shared/contracts';
import type { Hono } from 'hono';
import { probeHttpProxy } from '../backup/proxy-probe';
import { IngressNetworkError } from '../network';
import type { WebhookHubRuntime } from '../runtime';
import { getDefaultProxyUrl } from '../settings';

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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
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

  app.get('/api/network/proxy/status', (c) => {
    if (runtime.proxyMonitor) {
      return c.json({ ok: true, ...runtime.proxyMonitor.getSnapshot() });
    }
    const rawGlobal = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
    return c.json({
      ok: true,
      checkedAt: null,
      globalProxyUrl: rawGlobal ? redactProxyCredentials(rawGlobal) : null,
      entries: [],
      lastAlert: null,
    });
  });

  app.post('/api/network/proxy/test', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = proxyTestRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid proxy test payload' }, 400);
    }
    const globalProxy = getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey);
    const candidate =
      parsed.data.proxyUrl === undefined ||
      parsed.data.proxyUrl === null ||
      parsed.data.proxyUrl.length === 0
        ? globalProxy
        : (preserveRedactedProxyUrl(parsed.data.proxyUrl, globalProxy) ?? parsed.data.proxyUrl);

    if (!candidate) {
      return c.json({ ok: false, error: 'Proxy URL is empty' }, 400);
    }

    const result = runtime.proxyMonitor
      ? await runtime.proxyMonitor.checkUrl(candidate, { immediateFailure: true })
      : await probeHttpProxy(candidate);
    return c.json(result);
  });
}
