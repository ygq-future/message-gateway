import { formatZodIssues } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_OFFSET,
  MAX_PAGE_SIZE,
  REDACTION_MAPPING_RETENTION_OPTIONS,
} from '../../defaults';
import {
  buildRedactionComparison,
  clearRedactionMappings,
  deleteRedactionMappings,
  deleteRedactionMappingsByFilter,
  getRedactionMappingRetentionDays,
  listRedactionMappings,
  RESTORATION_STATUSES,
  revealRedactionMapping,
  setRedactionMappingRetentionDays,
} from '../audit/redaction-mappings';
import { findEventAudit } from '../audit/store';
import { PLACEHOLDER_TYPES } from '../redaction/types';
import { PlaceholderVault } from '../redaction/placeholder-vault';
import { RegexDetector, RedactionInputTooLargeError } from '../redaction/regex-detector';
import { RedactionRuleError } from '../redaction/regex-safety';
import {
  createCustomRedactionRule,
  customRedactionRuleSchema,
  deleteRedactionRule,
  findRedactionRuleById,
  listRedactionRules,
  updateRedactionRule,
  updateRedactionRuleSchema,
} from '../redaction/rules';
import type { WebhookHubRuntime } from '../runtime';

const liveTestSchema = z.object({
  text: z.string().min(1).max(250_000),
  ruleIds: z.array(z.string().min(1).max(128)).max(200).optional(),
});

const mappingQuerySchema = z.object({
  query: z.string().trim().max(256).optional(),
  eventId: z.string().trim().min(1).max(128).optional(),
  auditId: z.string().trim().min(1).max(128).optional(),
  sourceKey: z.string().trim().min(1).max(128).optional(),
  placeholderType: z.enum(PLACEHOLDER_TYPES).optional(),
  ruleKey: z.string().trim().min(1).max(128).optional(),
  restorationStatus: z.enum(RESTORATION_STATUSES).optional(),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).max(MAX_PAGE_OFFSET).default(0),
});

const mappingDeleteSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(128)).min(1).max(200).optional(),
  filter: mappingQuerySchema.omit({ limit: true, offset: true }).optional(),
});

const mappingRetentionSchema = z.object({
  retentionDays: z.number().int(),
});

export function registerAdminRedactionRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/redaction/rules', (c) => {
    return c.json({ ok: true, rules: listRedactionRules(runtime.db) });
  });

  app.post('/api/redaction/rules', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = customRedactionRuleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid redaction rule payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    try {
      const created = createCustomRedactionRule(runtime.db, parsed.data, runtime.now());
      return c.json({ ok: true, rule: created }, 201);
    } catch (err) {
      if (err instanceof RedactionRuleError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.patch('/api/redaction/rules/:id', async (c) => {
    const id = c.req.param('id');
    const existing = findRedactionRuleById(runtime.db, id);
    if (!existing) return c.json({ ok: false, error: 'Redaction rule not found' }, 404);

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = updateRedactionRuleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid redaction rule payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    try {
      const updated = updateRedactionRule(runtime.db, id, parsed.data, runtime.now());
      if (!updated) return c.json({ ok: false, error: 'Redaction rule not found' }, 404);
      return c.json({ ok: true, rule: updated });
    } catch (err) {
      if (err instanceof RedactionRuleError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.delete('/api/redaction/rules/:id', (c) => {
    try {
      const deleted = deleteRedactionRule(runtime.db, c.req.param('id'));
      if (!deleted) return c.json({ ok: false, error: 'Redaction rule not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof RedactionRuleError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.post('/api/redaction/test', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const parsed = liveTestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid redaction test payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }

    const allRules = listRedactionRules(runtime.db);
    let rules = allRules.filter((rule) => rule.enabled);
    if (parsed.data.ruleIds) {
      const requested = new Set(parsed.data.ruleIds);
      rules = allRules.filter((rule) => requested.has(rule.id));
      if (rules.length !== requested.size) {
        return c.json({ ok: false, error: 'Unknown redaction rule id' }, 400);
      }
    }

    try {
      const detector = new RegexDetector(rules);
      const vault = new PlaceholderVault();
      try {
        const result = vault.protect(parsed.data.text, detector.detect(parsed.data.text));
        return c.json({
          ok: true,
          text: result.text,
          spans: result.spans,
          matchCount: result.spans.length,
        });
      } finally {
        vault.destroy();
      }
    } catch (err) {
      if (err instanceof RedactionInputTooLargeError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.get('/api/redaction/mappings/settings', (c) => {
    return c.json({
      ok: true,
      retentionDays: getRedactionMappingRetentionDays(runtime.db),
      options: REDACTION_MAPPING_RETENTION_OPTIONS,
    });
  });

  app.put('/api/redaction/mappings/settings', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = mappingRetentionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid redaction history payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    try {
      const retentionDays = setRedactionMappingRetentionDays(
        runtime.db,
        parsed.data.retentionDays,
        runtime.now(),
      );
      return c.json({
        ok: true,
        retentionDays,
        options: REDACTION_MAPPING_RETENTION_OPTIONS,
      });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  app.get('/api/redaction/mappings', (c) => {
    const parsed = mappingQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid redaction history query',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const { limit, offset, ...filter } = parsed.data;
    const { items, total } = listRedactionMappings(runtime.db, { ...filter, limit, offset });
    return c.json({ ok: true, items, total, limit, offset });
  });

  app.get('/api/redaction/mappings/:id/reveal', (c) => {
    let revealed;
    try {
      revealed = revealRedactionMapping(runtime.db, c.req.param('id'), runtime.secrets.encryptKey);
    } catch {
      return c.json({ ok: false, error: 'Redaction mapping could not be decrypted' }, 500);
    }
    if (!revealed) return c.json({ ok: false, error: 'Redaction mapping not found' }, 404);
    return c.json({ ok: true, mapping: revealed.mapping, value: revealed.value });
  });

  // Operator comparison: AI-safe input/output plus the audit's own placeholder. Plaintext is
  // never returned here; the restored variant requires the explicit reveal call.
  app.get('/api/redaction/mappings/:id/audit', (c) => {
    let revealed;
    try {
      revealed = revealRedactionMapping(runtime.db, c.req.param('id'), runtime.secrets.encryptKey);
    } catch {
      return c.json({ ok: false, error: 'Redaction mapping could not be decrypted' }, 500);
    }
    if (!revealed) return c.json({ ok: false, error: 'Redaction mapping not found' }, 404);
    const audit = revealed.mapping.auditId
      ? findEventAudit(runtime.db, revealed.mapping.auditId)
      : undefined;
    return c.json({
      ok: true,
      auditId: revealed.mapping.auditId,
      auditStatus: audit?.status ?? null,
      aiStatus: audit?.aiStatus ?? null,
      comparison: buildRedactionComparison(revealed.mapping, audit ?? null),
    });
  });

  app.delete('/api/redaction/mappings/:id', (c) => {
    const deleted = deleteRedactionMappings(runtime.db, [c.req.param('id')]);
    if (deleted === 0) return c.json({ ok: false, error: 'Redaction mapping not found' }, 404);
    return c.json({ ok: true, deleted });
  });

  // Batch delete targets explicit ids or the whole current filter, never just the visible page.
  app.post('/api/redaction/mappings/delete', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = mappingDeleteSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid redaction history delete payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    if (!parsed.data.ids && !parsed.data.filter) {
      return c.json({ ok: false, error: 'Provide ids or filter' }, 400);
    }
    const deleted = parsed.data.ids
      ? deleteRedactionMappings(runtime.db, parsed.data.ids)
      : deleteRedactionMappingsByFilter(runtime.db, parsed.data.filter ?? {});
    return c.json({ ok: true, deleted });
  });

  app.delete('/api/redaction/mappings', (c) => {
    const deleted = clearRedactionMappings(runtime.db);
    return c.json({ ok: true, deleted });
  });
}
