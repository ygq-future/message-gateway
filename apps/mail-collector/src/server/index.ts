import {
  createHealthPayload,
  createRequestLoggerMiddleware,
  resolveDistRoot,
  serveSpaAsset,
} from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminAccountRoutes } from './routes/admin-accounts';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import type { MailCollectorRuntime } from './runtime';

export interface CreateMailCollectorAppOptions {
  distRoot?: string;
}

/**
 * Management routes for the mail module. Authentication is owned by the single hub admin app,
 * which mounts this app under its module prefix (or tests call it directly).
 */
export function createMailCollectorApp(
  runtime: MailCollectorRuntime,
  options?: CreateMailCollectorAppOptions,
): Hono {
  const distRoot = options?.distRoot ?? resolveDistRoot('mail-collector');
  const app = new Hono();

  app.use('*', createRequestLoggerMiddleware({ logger: runtime.logger, now: runtime.now }));
  app.get('/api/health', (c) => c.json(createHealthPayload('mail-collector')));

  registerAdminAccountRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime);

  app.all('/api/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.all('/internal/*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));
  app.get('*', (c) => serveSpaAsset(c, distRoot));

  return app;
}

export * from './accounts';
export * from './db';
export * from './imap/client';
export * from './imap/parser';
export * from './imap/poller';
export * from './imap/probe';
export * from './imap/types';
export * from './outbox/worker';
export * from './presets';
export * from './proxy';
export { readOutboxEntries } from './routes/admin-operations';
export * from './routes/internal';
export * from './runtime';
export * from './settings';
