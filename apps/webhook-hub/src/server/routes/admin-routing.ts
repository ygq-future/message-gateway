import type { Hono } from 'hono';
import type { WebhookHubRuntime } from '../runtime';
import { getPushLocale, PushLocaleError, setPushLocale } from '../routing/locale';
import {
  createRoutingRule,
  deleteRoutingRule,
  findRoutingRuleById,
  listRoutingRules,
  reorderRoutingRules,
  RoutingValidationError,
  updateRoutingRule,
  upgradeDefaultTemplateRules,
} from '../routing/store';
import {
  routingRuleInputSchema,
  routingRuleOrderSchema,
  routingRulePatchSchema,
} from '../routing/types';
import { formatZodIssues } from './validation';

export function registerAdminRoutingRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/routing/rules', (c) => {
    return c.json({ ok: true, rules: listRoutingRules(runtime.db) });
  });

  app.post('/api/routing/rules/upgrade-defaults', (c) => {
    const { rules, upgraded } = upgradeDefaultTemplateRules(runtime.db, runtime.now());
    return c.json({ ok: true, rules, upgraded });
  });

  app.get('/api/routing/push-locale', (c) => {
    return c.json({ ok: true, pushLocale: getPushLocale(runtime.db) });
  });

  app.put('/api/routing/push-locale', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const locale =
      typeof rawBody === 'object' && rawBody !== null
        ? (rawBody as { pushLocale?: unknown }).pushLocale
        : undefined;
    try {
      return c.json({ ok: true, pushLocale: setPushLocale(runtime.db, locale, runtime.now()) });
    } catch (err) {
      if (err instanceof PushLocaleError) return c.json({ ok: false, error: err.message }, 400);
      throw err;
    }
  });

  app.get('/api/gateway/channels', async (c) => {
    const force = ['1', 'true', 'yes'].includes((c.req.query('refresh') ?? '').toLowerCase());
    const sync = await runtime.gateway.listChannels({ force });
    return c.json({ ok: true, ...sync });
  });

  app.post('/api/routing/rules', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = routingRuleInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid routing rule payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    try {
      const rule = createRoutingRule(runtime.db, parsed.data, runtime.now());
      return c.json({ ok: true, rule }, 201);
    } catch (err) {
      if (err instanceof RoutingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.put('/api/routing/rules/order', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = routingRuleOrderSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid routing rule order payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    try {
      const rules = reorderRoutingRules(runtime.db, parsed.data.ids, runtime.now());
      return c.json({ ok: true, rules });
    } catch (err) {
      if (err instanceof RoutingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.patch('/api/routing/rules/:id', async (c) => {
    const id = c.req.param('id');
    if (!findRoutingRuleById(runtime.db, id)) {
      return c.json({ ok: false, error: 'Routing rule not found' }, 404);
    }
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = routingRulePatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid routing rule payload', issues: formatZodIssues(parsed.error) },
        400,
      );
    }
    try {
      const rule = updateRoutingRule(runtime.db, id, parsed.data, runtime.now());
      if (!rule) return c.json({ ok: false, error: 'Routing rule not found' }, 404);
      return c.json({ ok: true, rule });
    } catch (err) {
      if (err instanceof RoutingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.delete('/api/routing/rules/:id', (c) => {
    if (!deleteRoutingRule(runtime.db, c.req.param('id'))) {
      return c.json({ ok: false, error: 'Routing rule not found' }, 404);
    }
    return c.json({ ok: true });
  });
}
