import type { Hono } from 'hono';
import { z } from 'zod';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_OFFSET, MAX_PAGE_SIZE } from '../../defaults';
import { AI_PIPELINE_STATUSES } from '../ai/pipeline';
import { findEventAudit, listEventAudits } from '../audit/store';
import { AUDIT_STATUSES } from '../audit/types';
import type { WebhookHubRuntime } from '../runtime';
import { formatZodIssues } from './validation';

const auditQuerySchema = z.object({
  sourceKey: z.string().trim().min(1).max(128).optional(),
  status: z.enum(AUDIT_STATUSES).optional(),
  aiStatus: z.enum(AI_PIPELINE_STATUSES).optional(),
  eventId: z.string().trim().min(1).max(128).optional(),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).max(MAX_PAGE_OFFSET).default(0),
});

export function registerAdminAuditRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/audits', (c) => {
    const parsed = auditQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid audit query', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    const { limit, offset, ...filter } = parsed.data;
    const { items, total } = listEventAudits(runtime.db, { ...filter, limit, offset });
    return c.json({ ok: true, items, total, limit, offset });
  });

  app.get('/api/audits/:id', (c) => {
    const audit = findEventAudit(runtime.db, c.req.param('id'));
    if (!audit) return c.json({ ok: false, error: 'Audit record not found' }, 404);
    return c.json({ ok: true, audit });
  });
}
