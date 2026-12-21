import { createHealthPayload } from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminAccountRoutes } from './routes/admin-accounts';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import { registerAdminSettingsRoutes } from './routes/admin-settings';
import type { MailCollectorRuntime } from './runtime';

/**
 * Management routes for the mail module. Authentication and request logging are owned by the
 * single hub admin app, which mounts this app under `/api/mail` (or tests call it directly).
 */
export function createMailCollectorApp(runtime: MailCollectorRuntime): Hono {
  const app = new Hono();

  app.get('/api/health', (c) => c.json(createHealthPayload('mail-collector')));

  registerAdminAccountRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);
  registerAdminSettingsRoutes(app, runtime);

  app.all('*', (c) => c.json({ ok: false, error: 'Not Found' }, 404));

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
export * from './mailbox-summaries';
export * from './runtime';
export * from './settings';
