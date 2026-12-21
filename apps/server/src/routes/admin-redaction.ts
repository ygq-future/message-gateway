import { readJsonBody, formatZodIssues } from '@mg/shared';
import type { Hono } from 'hono';
import { z } from 'zod';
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

export function registerAdminRedactionRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/redaction/rules', (c) => {
    return c.json({ ok: true, rules: listRedactionRules(runtime.db) });
  });

  app.post('/api/redaction/rules', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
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

    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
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
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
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
}
