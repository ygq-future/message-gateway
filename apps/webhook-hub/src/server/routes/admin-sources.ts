import { generateRandomHex } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { WebhookHubRuntime } from '../runtime';
import { createSourceSchema, toAdminSource, updateSourceSchema } from '../sources/config';
import {
  createSource,
  deleteSource,
  findSourceById,
  listSources,
  SourceConflictError,
  SourceValidationError,
  updateSource,
} from '../sources/repository';

function formatIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

export function registerAdminSourceRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/discovery/mailboxes', async (c) => {
    const force = ['1', 'true', 'yes'].includes((c.req.query('refresh') ?? '').toLowerCase());
    const discovery = await runtime.mailSources.listMailboxes({ force });
    return c.json({ ok: true, ...discovery });
  });

  app.get('/api/sources', (c) => {
    return c.json({
      ok: true,
      sources: listSources(runtime.db).map(toAdminSource),
    });
  });

  app.post('/api/sources/generate-secret', (c) => {
    return c.json({ ok: true, secret: generateRandomHex(32) });
  });

  app.get('/api/sources/:id', (c) => {
    const source = findSourceById(runtime.db, c.req.param('id'));
    if (!source) return c.json({ ok: false, error: 'Source not found' }, 404);
    return c.json({ ok: true, source: toAdminSource(source) });
  });

  app.post('/api/sources', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createSourceSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid source payload', issues: formatIssues(parsed.error) },
        400,
      );
    }

    try {
      const source = createSource(
        runtime.db,
        parsed.data,
        runtime.secrets.encryptKey,
        runtime.now(),
      );
      return c.json({ ok: true, source: toAdminSource(source) }, 201);
    } catch (err) {
      if (err instanceof SourceConflictError) {
        return c.json({ ok: false, error: err.message }, 409);
      }
      if (err instanceof SourceValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.patch('/api/sources/:id', async (c) => {
    const id = c.req.param('id');
    const existing = findSourceById(runtime.db, id);
    if (!existing) return c.json({ ok: false, error: 'Source not found' }, 404);

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = updateSourceSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid source payload', issues: formatIssues(parsed.error) },
        400,
      );
    }

    try {
      const source = updateSource(
        runtime.db,
        id,
        parsed.data,
        runtime.secrets.encryptKey,
        runtime.now(),
      );
      if (!source) return c.json({ ok: false, error: 'Source not found' }, 404);
      return c.json({ ok: true, source: toAdminSource(source) });
    } catch (err) {
      if (err instanceof SourceValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      if (err instanceof z.ZodError) {
        return c.json(
          { ok: false, error: 'Invalid source payload', issues: formatIssues(err) },
          400,
        );
      }
      throw err;
    }
  });

  app.delete('/api/sources/:id', (c) => {
    const deleted = deleteSource(runtime.db, c.req.param('id'));
    if (!deleted) return c.json({ ok: false, error: 'Source not found' }, 404);
    return c.json({ ok: true });
  });
}
