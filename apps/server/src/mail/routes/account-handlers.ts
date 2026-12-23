import { randomUUID } from 'node:crypto';
import {
  INTERNAL_MAIL_SOURCE_KEY,
  decryptStoredProxyUrl,
  encryptStoredProxyUrl,
  formatZodIssues,
  preserveRedactedProxyUrl,
  readJsonBody,
} from '@mg/shared';
import { and, eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { z } from 'zod';
import { PROXY_UNAVAILABLE_CODE } from '@mg/shared/contracts';
import { MAIL_ACCOUNT_DEFAULTS, MAIL_ACCOUNT_LIMITS } from '@mg/shared/defaults';
import {
  createMailAccountSchema,
  encryptMailAccountSecret,
  mailAccountProxyAad,
  normalizeMailSecret,
  sanitizeMailAccount,
  updateMailAccountSchema,
} from '../accounts';
import { mailAccounts, mailboxCursors } from '../db';
import { AccountDisabledError, AccountNotFoundError } from '../imap/poller';
import { mailAccountSecretAad, probeMailbox, readAccountSecret } from '../imap/probe';
import { ImapConnectionError } from '../imap/types';
import { mailProviderPresetSchema } from '../presets';
import {
  MAIL_PROXY_MODES,
  getStoredGlobalMailProxyUrl,
  mailProxyUrlSchema,
  normalizeMailProxyUrl,
  resolveMailProxyUrl,
  type MailProxyMode,
} from '../proxy';
import type { MailCollectorRuntime } from '../runtime';

const probeSchema = z
  .object({
    providerPreset: mailProviderPresetSchema.default(MAIL_ACCOUNT_DEFAULTS.providerPreset),
    imapHost: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.imapHostMaxLength),
    imapPort: z
      .number()
      .int()
      .min(MAIL_ACCOUNT_LIMITS.imapPortMin)
      .max(MAIL_ACCOUNT_LIMITS.imapPortMax)
      .default(MAIL_ACCOUNT_DEFAULTS.imapPort),
    imapSecure: z.boolean().default(MAIL_ACCOUNT_DEFAULTS.imapSecure),
    username: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.usernameMaxLength),
    password: z.string().min(1).max(MAIL_ACCOUNT_LIMITS.passwordMaxLength),
    proxyMode: z.enum(MAIL_PROXY_MODES).default(MAIL_ACCOUNT_DEFAULTS.proxyMode),
    proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.proxyMode === 'custom' && !value.proxyUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['proxyUrl'],
        message: 'Proxy URL is required when a custom proxy is selected',
      });
    }
  });

const storedProbeSchema = z.object({
  password: z.string().max(MAIL_ACCOUNT_LIMITS.passwordMaxLength).optional(),
  proxyMode: z.enum(MAIL_PROXY_MODES).optional(),
  proxyUrl: z.union([mailProxyUrlSchema, z.literal(''), z.null()]).optional(),
});

const pollSchema = z.object({
  folder: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.folderPathMaxLength).optional(),
});

const cursorResetSchema = z.object({
  folder: z.string().trim().min(1).max(MAIL_ACCOUNT_LIMITS.folderPathMaxLength).optional(),
});

type ProxyPatchResult =
  { ok: true; proxyMode: MailProxyMode; proxyUrl: string | null } | { ok: false; error: string };

function resolveProxyPatch(
  existing: { proxyMode: string; proxyUrl: string | null },
  patch: { proxyMode?: MailProxyMode; proxyUrl?: string | null },
): ProxyPatchResult {
  let mode: MailProxyMode;
  if (patch.proxyMode !== undefined) {
    mode = patch.proxyMode;
  } else if (patch.proxyUrl !== undefined) {
    mode =
      patch.proxyUrl && patch.proxyUrl.trim().length > 0
        ? 'custom'
        : MAIL_ACCOUNT_DEFAULTS.proxyMode;
  } else {
    mode = existing.proxyMode as MailProxyMode;
  }
  if (mode !== 'custom') return { ok: true, proxyMode: mode, proxyUrl: null };
  const candidate =
    patch.proxyUrl !== undefined
      ? patch.proxyUrl
      : existing.proxyMode === 'custom'
        ? existing.proxyUrl
        : null;
  if (candidate === null || candidate.trim().length === 0) {
    return { ok: false, error: 'Proxy URL is required when a custom proxy is selected' };
  }
  try {
    return { ok: true, proxyMode: 'custom', proxyUrl: normalizeMailProxyUrl(candidate) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid proxy URL' };
  }
}

export async function handleCreateAccount(c: Context, runtime: MailCollectorRuntime) {
  const raw = await readJsonBody(c);
  if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
  const parsed = createMailAccountSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      { ok: false, error: 'Invalid mail account payload', issues: formatZodIssues(parsed.error) },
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
  if (input.proxyMode === 'custom' && input.proxyUrl && runtime.checkCustomProxy) {
    const check = await runtime.checkCustomProxy(input.proxyUrl);
    if (!check.ok) {
      return c.json(
        {
          ok: false,
          code: PROXY_UNAVAILABLE_CODE,
          error: `自定义代理不可用，无法添加：${check.error}`,
          proxyError: check.error,
        },
        400,
      );
    }
  }

  const id = randomUUID();
  const nowIso = new Date(runtime.now()).toISOString();
  const secretEnc = encryptMailAccountSecret(
    normalizeMailSecret(input.providerPreset, input.password),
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
    hubSourceKey: INTERNAL_MAIL_SOURCE_KEY,
    foldersJson: JSON.stringify(input.folders),
    pollIntervalSeconds: input.pollIntervalSeconds,
    firstSyncPolicy: input.firstSyncPolicy,
    latestN: input.latestN,
    bodyMaxChars: input.bodyMaxChars,
    enabled: input.enabled,
    proxyMode: input.proxyMode,
    proxyUrl: encryptStoredProxyUrl(
      input.proxyUrl,
      runtime.secrets.encryptKey,
      mailAccountProxyAad(id),
    ),
    lastPolledAt: null,
    lastPollStatus: null,
    lastError: null,
    lastErrorCode: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  runtime.db.db.insert(mailAccounts).values(row).run();
  runtime.scheduler.refresh(row.id);
  return c.json({ ok: true, account: sanitizeMailAccount(row, runtime.secrets.encryptKey) }, 201);
}

export async function handleUpdateAccount(c: Context, runtime: MailCollectorRuntime, id: string) {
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
        issues: formatZodIssues(parsed.error),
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
  const existingProxyPlain = decryptStoredProxyUrl(
    existing.proxyUrl,
    runtime.secrets.encryptKey,
    mailAccountProxyAad(existing.id),
  );
  const proxy = resolveProxyPatch(
    { proxyMode: existing.proxyMode, proxyUrl: existingProxyPlain },
    {
      ...patch,
      ...(patch.proxyUrl !== undefined
        ? { proxyUrl: preserveRedactedProxyUrl(patch.proxyUrl, existingProxyPlain) }
        : {}),
    },
  );
  if (!proxy.ok) return c.json({ ok: false, error: proxy.error }, 400);
  const proxyChanged =
    proxy.proxyMode !== existing.proxyMode || proxy.proxyUrl !== existingProxyPlain;
  const newlyEnabling = patch.enabled === true && !existing.enabled;
  if (
    (proxyChanged || newlyEnabling) &&
    proxy.proxyMode === 'custom' &&
    proxy.proxyUrl &&
    runtime.checkCustomProxy
  ) {
    const check = await runtime.checkCustomProxy(proxy.proxyUrl);
    if (!check.ok) {
      return c.json(
        {
          ok: false,
          code: PROXY_UNAVAILABLE_CODE,
          error: `自定义代理不可用，无法保存：${check.error}`,
          proxyError: check.error,
        },
        400,
      );
    }
  }
  const nextProviderPreset = patch.providerPreset ?? existing.providerPreset;
  const normalizedPassword =
    incomingPassword === undefined
      ? null
      : normalizeMailSecret(nextProviderPreset, incomingPassword);
  let secretChanged = false;
  let nextSecretEnc = existing.secretEnc;
  if (normalizedPassword !== null && normalizedPassword.length > 0) {
    try {
      const currentSecret = readAccountSecret(
        existing.secretEnc,
        existing.id,
        runtime.secrets.encryptKey,
      );
      secretChanged = normalizedPassword !== currentSecret;
    } catch {
      secretChanged = true;
    }
    if (secretChanged) {
      nextSecretEnc = encryptMailAccountSecret(
        normalizedPassword,
        runtime.secrets.encryptKey,
        mailAccountSecretAad(existing.id),
      );
    }
  }

  const nextName = patch.name ?? existing.name;
  const nextEmailAddress = patch.emailAddress ?? existing.emailAddress;
  const nextImapHost = patch.imapHost ?? existing.imapHost;
  const nextImapPort = patch.imapPort ?? existing.imapPort;
  const nextImapSecure = patch.imapSecure ?? existing.imapSecure;
  const nextUsername = patch.username ?? existing.username;
  const nextAuthType = patch.authType ?? existing.authType;
  const nextFoldersJson = patch.folders ? JSON.stringify(patch.folders) : existing.foldersJson;
  const nextPollIntervalSeconds = patch.pollIntervalSeconds ?? existing.pollIntervalSeconds;
  const nextFirstSyncPolicy = patch.firstSyncPolicy ?? existing.firstSyncPolicy;
  const nextLatestN = patch.latestN ?? existing.latestN;
  const nextBodyMaxChars = patch.bodyMaxChars ?? existing.bodyMaxChars;
  const nextEnabled = patch.enabled ?? existing.enabled;

  const schedulerChanged =
    nextProviderPreset !== existing.providerPreset ||
    nextEmailAddress !== existing.emailAddress ||
    nextImapHost !== existing.imapHost ||
    nextImapPort !== existing.imapPort ||
    nextImapSecure !== existing.imapSecure ||
    nextUsername !== existing.username ||
    secretChanged ||
    nextAuthType !== existing.authType ||
    nextFoldersJson !== existing.foldersJson ||
    nextPollIntervalSeconds !== existing.pollIntervalSeconds ||
    nextFirstSyncPolicy !== existing.firstSyncPolicy ||
    nextLatestN !== existing.latestN ||
    nextBodyMaxChars !== existing.bodyMaxChars ||
    nextEnabled !== existing.enabled ||
    proxyChanged;

  if (!schedulerChanged && nextName === existing.name) {
    return c.json({ ok: true, account: sanitizeMailAccount(existing, runtime.secrets.encryptKey) });
  }

  const nextProxyUrlStored = proxyChanged
    ? encryptStoredProxyUrl(
        proxy.proxyUrl,
        runtime.secrets.encryptKey,
        mailAccountProxyAad(existing.id),
      )
    : existing.proxyUrl;

  const updated = {
    ...existing,
    name: nextName,
    providerPreset: nextProviderPreset,
    emailAddress: nextEmailAddress,
    imapHost: nextImapHost,
    imapPort: nextImapPort,
    imapSecure: nextImapSecure,
    username: nextUsername,
    secretEnc: nextSecretEnc,
    authType: nextAuthType,
    foldersJson: nextFoldersJson,
    pollIntervalSeconds: nextPollIntervalSeconds,
    firstSyncPolicy: nextFirstSyncPolicy,
    latestN: nextLatestN,
    bodyMaxChars: nextBodyMaxChars,
    enabled: nextEnabled,
    proxyMode: proxy.proxyMode,
    proxyUrl: nextProxyUrlStored,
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
      foldersJson: updated.foldersJson,
      pollIntervalSeconds: updated.pollIntervalSeconds,
      firstSyncPolicy: updated.firstSyncPolicy,
      latestN: updated.latestN,
      bodyMaxChars: updated.bodyMaxChars,
      enabled: updated.enabled,
      proxyMode: updated.proxyMode,
      proxyUrl: updated.proxyUrl,
      updatedAt: updated.updatedAt,
    })
    .where(eq(mailAccounts.id, id))
    .run();

  if (schedulerChanged) {
    runtime.scheduler.refresh(id);
  }
  return c.json({ ok: true, account: sanitizeMailAccount(updated, runtime.secrets.encryptKey) });
}

export function handleDeleteAccount(c: Context, runtime: MailCollectorRuntime, id: string) {
  const deleted = runtime.db.db
    .delete(mailAccounts)
    .where(eq(mailAccounts.id, id))
    .returning({ id: mailAccounts.id })
    .all();
  if (deleted.length === 0) return c.json({ ok: false, error: 'Mail account not found' }, 404);
  runtime.scheduler.refresh(id);
  return c.json({ ok: true, deletedId: id });
}

export async function handleDraftProbe(c: Context, runtime: MailCollectorRuntime) {
  const raw = await readJsonBody(c);
  if (raw === undefined) return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
  const parsed = probeSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      { ok: false, error: 'Invalid probe payload', issues: formatZodIssues(parsed.error) },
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
        password: normalizeMailSecret(parsed.data.providerPreset, parsed.data.password),
        proxyUrl: resolveMailProxyUrl(
          parsed.data.proxyMode,
          parsed.data.proxyUrl ?? null,
          getStoredGlobalMailProxyUrl(runtime.db, runtime.secrets.encryptKey),
        ),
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
}

export async function handleStoredProbe(c: Context, runtime: MailCollectorRuntime, id: string) {
  const account = runtime.db.db.select().from(mailAccounts).where(eq(mailAccounts.id, id)).get();
  if (!account) return c.json({ ok: false, error: 'Mail account not found' }, 404);

  const raw = await readJsonBody(c);
  const parsed = storedProbeSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      { ok: false, error: 'Invalid probe payload', issues: formatZodIssues(parsed.error) },
      400,
    );
  }
  const incoming = parsed.data.password;
  const normalizedIncoming =
    incoming === undefined ? null : normalizeMailSecret(account.providerPreset, incoming);
  const password =
    normalizedIncoming !== null && normalizedIncoming.length > 0
      ? normalizedIncoming
      : readAccountSecret(
          account.secretEnc,
          account.id,
          runtime.secrets.encryptKey,
          account.providerPreset,
        );

  const proxyMode: MailProxyMode =
    parsed.data.proxyMode ??
    (parsed.data.proxyUrl !== undefined
      ? parsed.data.proxyUrl
        ? 'custom'
        : MAIL_ACCOUNT_DEFAULTS.proxyMode
      : (account.proxyMode as MailProxyMode));
  const storedProxyPlain = decryptStoredProxyUrl(
    account.proxyUrl,
    runtime.secrets.encryptKey,
    mailAccountProxyAad(account.id),
  );
  const proxyUrlInput =
    proxyMode === 'custom'
      ? parsed.data.proxyUrl !== undefined
        ? preserveRedactedProxyUrl(parsed.data.proxyUrl, storedProxyPlain)
        : storedProxyPlain
      : null;
  if (proxyMode === 'custom' && (!proxyUrlInput || proxyUrlInput.trim().length === 0)) {
    return c.json(
      { ok: false, error: 'Proxy URL is required when a custom proxy is selected' },
      400,
    );
  }

  try {
    const result = await probeMailbox(
      runtime.imapFactory,
      {
        host: account.imapHost,
        port: account.imapPort,
        secure: account.imapSecure,
        username: account.username,
        password,
        proxyUrl: resolveMailProxyUrl(
          proxyMode,
          proxyUrlInput,
          getStoredGlobalMailProxyUrl(runtime.db, runtime.secrets.encryptKey),
        ),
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
}

export async function handlePollAccount(c: Context, runtime: MailCollectorRuntime, id: string) {
  const raw = await readJsonBody(c);
  const parsed = pollSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return c.json(
      { ok: false, error: 'Invalid poll payload', issues: formatZodIssues(parsed.error) },
      400,
    );
  }
  try {
    const result = await runtime.scheduler.syncNow(id, parsed.data.folder);
    return c.json({ ok: true, result });
  } catch (err) {
    if (err instanceof AccountNotFoundError) return c.json({ ok: false, error: err.message }, 404);
    if (err instanceof AccountDisabledError) return c.json({ ok: false, error: err.message }, 409);
    if (err instanceof ImapConnectionError) {
      return c.json({ ok: false, error: err.message, code: err.code }, 502);
    }
    throw err;
  }
}

export async function handleResetCursors(c: Context, runtime: MailCollectorRuntime, id: string) {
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
      { ok: false, error: 'Invalid cursor reset payload', issues: formatZodIssues(parsed.error) },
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
  runtime.scheduler.refresh(id);
  return c.json({ ok: true, deletedCount: deleted.length });
}
