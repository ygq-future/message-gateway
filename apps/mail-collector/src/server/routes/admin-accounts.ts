import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import {
  createMailAccountSchema,
  encryptMailAccountSecret,
  sanitizeMailAccount,
  updateMailAccountSchema,
} from '../accounts';
import { mailAccounts, mailboxCursors } from '../db';
import { mailAccountSecretAad, probeMailbox, readAccountSecret } from '../imap/probe';
import { AccountDisabledError, AccountNotFoundError } from '../imap/poller';
import { ImapConnectionError } from '../imap/types';
import { MAIL_PROVIDER_PRESETS } from '../presets';
import type { MailCollectorRuntime } from '../runtime';
import { formatIssues, readJsonBody } from './http';

const probeSchema = z.object({
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535).default(993),
  imapSecure: z.boolean().default(true),
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(500),
});

const cursorResetSchema = z.object({
  folder: z.string().trim().min(1).max(255).optional(),
});

const pollSchema = z.object({
  folder: z.string().trim().min(1).max(255).optional(),
});

const storedProbeSchema = z.object({
  password: z.string().max(500).optional(),
});

export function registerAdminAccountRoutes(app: Hono, runtime: MailCollectorRuntime): void {
  app.get('/api/presets', (c) => c.json({ ok: true, presets: MAIL_PROVIDER_PRESETS }));

  app.get('/api/accounts', (c) => {
    const rows = runtime.db.db
      .select()
      .from(mailAccounts)
      .orderBy(asc(mailAccounts.createdAt), asc(mailAccounts.id))
      .all();
    return c.json({ ok: true, accounts: rows.map(sanitizeMailAccount) });
  });

  app.get('/api/accounts/:id', (c) => {
    const row = runtime.db.db
      .select()
      .from(mailAccounts)
      .where(eq(mailAccounts.id, c.req.param('id')))
      .get();
    if (!row) return c.json({ ok: false, error: 'Mail account not found' }, 404);
    return c.json({ ok: true, account: sanitizeMailAccount(row) });
  });

  app.post('/api/accounts', async (c) => {
    const raw = await readJsonBody(c);
    if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = createMailAccountSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid mail account payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const input = parsed.data;
    if (input.authType !== 'password') {
      return c.json(
        { ok: false, error: 'OAuth2 mailbox authorization is reserved for Phase 2' },
        400,
      );
    }

    const id = randomUUID();
    const nowIso = new Date(runtime.now()).toISOString();
    const secretEnc = encryptMailAccountSecret(
      input.password,
      runtime.secrets.encryptKey,
      mailAccountSecretAad(id),
    );
    const row = {
      id,
      name: input.name,
      providerPreset: input.providerPreset,
      emailAddress: input.emailAddress,
      imapHost: input.imapHost,
      imapPort: input.imapPort,
      imapSecure: input.imapSecure,
      username: input.username,
      secretEnc,
      authType: input.authType,
      oauthConfigEnc: null,
      hubSourceKey: input.hubSourceKey,
      foldersJson: JSON.stringify(input.folders),
      pollIntervalSeconds: input.pollIntervalSeconds,
      firstSyncPolicy: input.firstSyncPolicy,
      latestN: input.latestN,
      bodyMaxChars: input.bodyMaxChars,
      enabled: input.enabled,
      lastPolledAt: null,
      lastPollStatus: null,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    runtime.db.db.insert(mailAccounts).values(row).run();
    return c.json({ ok: true, account: sanitizeMailAccount(row) }, 201);
  });

  app.patch('/api/accounts/:id', async (c) => {
    const id = c.req.param('id');
    const existing = runtime.db.db.select().from(mailAccounts).where(eq(mailAccounts.id, id)).get();
    if (!existing) return c.json({ ok: false, error: 'Mail account not found' }, 404);

    const raw = await readJsonBody(c);
    if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = updateMailAccountSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid mail account update payload',
          issues: formatIssues(parsed.error),
        },
        400,
      );
    }
    const patch = parsed.data;
    if (patch.authType !== undefined && patch.authType !== 'password') {
      return c.json(
        { ok: false, error: 'OAuth2 mailbox authorization is reserved for Phase 2' },
        400,
      );
    }

    const incomingPassword = patch.password;
    const nextSecretEnc =
      incomingPassword !== undefined && incomingPassword.trim().length > 0
        ? encryptMailAccountSecret(
            incomingPassword,
            runtime.secrets.encryptKey,
            mailAccountSecretAad(existing.id),
          )
        : existing.secretEnc;

    const updated = {
      ...existing,
      name: patch.name ?? existing.name,
      providerPreset: patch.providerPreset ?? existing.providerPreset,
      emailAddress: patch.emailAddress ?? existing.emailAddress,
      imapHost: patch.imapHost ?? existing.imapHost,
      imapPort: patch.imapPort ?? existing.imapPort,
      imapSecure: patch.imapSecure ?? existing.imapSecure,
      username: patch.username ?? existing.username,
      secretEnc: nextSecretEnc,
      authType: patch.authType ?? existing.authType,
      hubSourceKey: patch.hubSourceKey ?? existing.hubSourceKey,
      foldersJson: patch.folders ? JSON.stringify(patch.folders) : existing.foldersJson,
      pollIntervalSeconds: patch.pollIntervalSeconds ?? existing.pollIntervalSeconds,
      firstSyncPolicy: patch.firstSyncPolicy ?? existing.firstSyncPolicy,
      latestN: patch.latestN ?? existing.latestN,
      bodyMaxChars: patch.bodyMaxChars ?? existing.bodyMaxChars,
      enabled: patch.enabled ?? existing.enabled,
      updatedAt: new Date(runtime.now()).toISOString(),
    };

    runtime.db.db
      .update(mailAccounts)
      .set({
        name: updated.name,
        providerPreset: updated.providerPreset,
        emailAddress: updated.emailAddress,
        imapHost: updated.imapHost,
        imapPort: updated.imapPort,
        imapSecure: updated.imapSecure,
        username: updated.username,
        secretEnc: updated.secretEnc,
        authType: updated.authType,
        hubSourceKey: updated.hubSourceKey,
        foldersJson: updated.foldersJson,
        pollIntervalSeconds: updated.pollIntervalSeconds,
        firstSyncPolicy: updated.firstSyncPolicy,
        latestN: updated.latestN,
        bodyMaxChars: updated.bodyMaxChars,
        enabled: updated.enabled,
        updatedAt: updated.updatedAt,
      })
      .where(eq(mailAccounts.id, id))
      .run();

    return c.json({ ok: true, account: sanitizeMailAccount(updated) });
  });

  app.delete('/api/accounts/:id', (c) => {
    const id = c.req.param('id');
    const deleted = runtime.db.db
      .delete(mailAccounts)
      .where(eq(mailAccounts.id, id))
      .returning({ id: mailAccounts.id })
      .all();
    if (deleted.length === 0) return c.json({ ok: false, error: 'Mail account not found' }, 404);
    return c.json({ ok: true, deletedId: id });
  });

  app.post('/api/accounts/probe', async (c) => {
    const raw = await readJsonBody(c);
    if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    const parsed = probeSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid probe payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    try {
      const result = await probeMailbox(
        runtime.imapFactory,
        {
          host: parsed.data.imapHost,
          port: parsed.data.imapPort,
          secure: parsed.data.imapSecure,
          username: parsed.data.username,
          password: parsed.data.password,
        },
        { now: runtime.now },
      );
      return c.json({ ok: true, folders: result.folders, latencyMs: result.latencyMs });
    } catch (err) {
      if (err instanceof ImapConnectionError) {
        return c.json(
          { ok: false, error: err.message, code: err.code },
          err.code === 'auth_failed' || err.code === 'unsupported_auth' ? 400 : 502,
        );
      }
      throw err;
    }
  });

  app.post('/api/accounts/:id/probe', async (c) => {
    const id = c.req.param('id');
    const account = runtime.db.db.select().from(mailAccounts).where(eq(mailAccounts.id, id)).get();
    if (!account) return c.json({ ok: false, error: 'Mail account not found' }, 404);

    const raw = await readJsonBody(c);
    const parsed = storedProbeSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid probe payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const incoming = parsed.data.password;
    const password =
      incoming !== undefined && incoming.trim().length > 0
        ? incoming
        : readAccountSecret(account.secretEnc, account.id, runtime.secrets.encryptKey);

    try {
      const result = await probeMailbox(
        runtime.imapFactory,
        {
          host: account.imapHost,
          port: account.imapPort,
          secure: account.imapSecure,
          username: account.username,
          password: password,
        },
        { now: runtime.now },
      );
      return c.json({ ok: true, folders: result.folders, latencyMs: result.latencyMs });
    } catch (err) {
      if (err instanceof ImapConnectionError) {
        return c.json(
          { ok: false, error: err.message, code: err.code },
          err.code === 'auth_failed' || err.code === 'unsupported_auth' ? 400 : 502,
        );
      }
      throw err;
    }
  });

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

  app.post('/api/accounts/:id/cursors/reset', async (c) => {
    const id = c.req.param('id');
    const account = runtime.db.db
      .select({ id: mailAccounts.id })
      .from(mailAccounts)
      .where(eq(mailAccounts.id, id))
      .get();
    if (!account) return c.json({ ok: false, error: 'Mail account not found' }, 404);

    const raw = await readJsonBody(c);
    const parsed = cursorResetSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid cursor reset payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    const folder = parsed.data.folder;
    const condition = folder
      ? and(eq(mailboxCursors.accountId, id), eq(mailboxCursors.folder, folder))
      : eq(mailboxCursors.accountId, id);
    const deleted = runtime.db.db
      .delete(mailboxCursors)
      .where(condition)
      .returning({ id: mailboxCursors.id })
      .all();
    return c.json({ ok: true, deletedCount: deleted.length });
  });

  app.post('/api/accounts/:id/poll', async (c) => {
    const id = c.req.param('id');
    const raw = await readJsonBody(c);
    const parsed = pollSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'Invalid poll payload', issues: formatIssues(parsed.error) },
        400,
      );
    }
    try {
      const result = await runtime.poller.pollAccount(
        id,
        parsed.data.folder ? { folders: [parsed.data.folder] } : undefined,
      );
      return c.json({ ok: true, result });
    } catch (err) {
      if (err instanceof AccountNotFoundError) {
        return c.json({ ok: false, error: err.message }, 404);
      }
      if (err instanceof AccountDisabledError) {
        return c.json({ ok: false, error: err.message }, 409);
      }
      if (err instanceof ImapConnectionError) {
        return c.json({ ok: false, error: err.message, code: err.code }, 502);
      }
      throw err;
    }
  });
}
