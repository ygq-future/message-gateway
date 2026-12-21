import { readJsonBody, formatZodIssues } from '@mg/shared';
import type { Hono } from 'hono';
import { aiNotReadyErrorMessage, getAiReadiness } from '../ai/readiness';
import { DryRunError, dryRunRequestSchema, runDryRun } from '../dry-run/simulator';
import type { WebhookHubRuntime } from '../runtime';
import { getDefaultProxyUrl } from '../settings';

export function registerAdminDryRunRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.post('/api/dry-run', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = dryRunRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid Dry-Run payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    if (parsed.data.aiMode === 'live') {
      const readiness = getAiReadiness(runtime.db);
      if (!readiness.ready) {
        return c.json(
          {
            ok: false,
            code: 'ai_not_ready',
            reason: readiness.reason,
            error: aiNotReadyErrorMessage(readiness),
            readiness,
          },
          409,
        );
      }
      // Once the authenticated body is validated, the provider deadline governs the wait.
      const server = c.env as Pick<Bun.Server<undefined>, 'timeout'> | undefined;
      server?.timeout?.(c.req.raw, 0);
    }
    try {
      const result = await runDryRun(
        {
          db: runtime.db,
          secrets: runtime.secrets,
          now: runtime.now,
          fetchImpl: runtime.fetchImpl,
          resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
          detector: runtime.resolveAiDetector(),
        },
        parsed.data,
      );
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof DryRunError) {
        return c.json({ ok: false, error: err.message }, err.status as 400 | 404);
      }
      throw err;
    }
  });
}
