import { createHealthPayload } from '@mg/shared';
import { Hono } from 'hono';
import { registerAdminAccountRoutes } from './routes/admin-accounts';
import { registerAdminOperationRoutes } from './routes/admin-operations';
import type { MailCollectorRuntime } from './runtime';

/**
 * Route group for the mail module (without `/api` prefix). Mounted natively under `/api/mail`
 * on the single hub admin app so requests skip cloning and forwarding.
 */
export function createMailCollectorRoutes(runtime: MailCollectorRuntime): Hono {
  const app = new Hono();

  app.get('/health', (c) => c.json(createHealthPayload('mail-collector')));

  registerAdminAccountRoutes(app, runtime);
  registerAdminOperationRoutes(app, runtime);

  return app;
}

/**
 * Standalone management app exposing mail routes under `/api/*` for focused module tests.
 */
export function createMailCollectorApp(runtime: MailCollectorRuntime): Hono {
  const app = new Hono();
  app.route('/api', createMailCollectorRoutes(runtime));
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
