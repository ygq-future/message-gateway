import { asc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { sanitizeMailAccount } from '../accounts';
import { mailAccounts, mailboxCursors } from '../db';
import { MAIL_PROVIDER_PRESETS } from '../presets';
import type { MailCollectorRuntime } from '../runtime';
import {
  handleCreateAccount,
  handleDeleteAccount,
  handleDraftProbe,
  handlePollAccount,
  handleResetCursors,
  handleStoredProbe,
  handleUpdateAccount,
} from './account-handlers';

export function registerAdminAccountRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  app.get('/api/presets', (c) => c.json({ ok: true, presets: MAIL_PROVIDER_PRESETS }));

  app.get('/api/accounts', (c) => {
    const rows = runtime.db.db
      .select()
      .from(mailAccounts)
      .orderBy(asc(mailAccounts.createdAt), asc(mailAccounts.id))
      .all();
    c.header('Cache-Control', 'no-store');
    return c.json({
      ok: true,
      accounts: rows.map((row) => sanitizeMailAccount(row, runtime.secrets.encryptKey)),
      monitoring: runtime.scheduler.monitoring(),
    });
  });

  app.get('/api/accounts/monitoring/wait', async (c) => {
    const previous = c.req.query('since');
    if (!previous) return c.json({ ok: false, error: 'Missing monitoring snapshot' }, 400);
    const result = await runtime.scheduler.waitForMonitoringChange(previous);
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, ...result });
  });

  app.get('/api/accounts/:id', (c) => {
    const row = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, c.req.param('id')))
      .get();
    if (!row) return c.json({ ok: false, error: 'Mail account not found' }, 404);
    return c.json({ ok: true, account: sanitizeMailAccount(row, runtime.secrets.encryptKey) });
  });

  app.post('/api/accounts', (c) => handleCreateAccount(c, runtime));
  app.patch('/api/accounts/:id', (c) => handleUpdateAccount(c, runtime, c.req.param('id')));
  app.delete('/api/accounts/:id', (c) => handleDeleteAccount(c, runtime, c.req.param('id')));
  app.post('/api/accounts/probe', (c) => handleDraftProbe(c, runtime));
  app.post('/api/accounts/:id/probe', (c) => handleStoredProbe(c, runtime, c.req.param('id')));

  app.get('/api/accounts/:id/cursors', (c) => {
    const id = c.req.param('id');
    const account = runtime.db.db
      .select({ id: mailAccounts.id })
      .from(mailAccounts)
      .where(eq(mailAccounts.id, id))
      .get();
    if (!account) return c.json({ ok: false, error: 'Mail account not found' }, 404);
    const cursors = runtime.db.db
      .select()
      .from(mailboxCursors)
      .where(eq(mailboxCursors.accountId, id))
      .orderBy(asc(mailboxCursors.folder))
      .all();
    return c.json({ ok: true, cursors });
  });

  app.post('/api/accounts/:id/cursors/reset', (c) =>
    handleResetCursors(c, runtime, c.req.param('id')),
  );
  app.post('/api/accounts/:id/poll', (c) => handlePollAccount(c, runtime, c.req.param('id')));
}
