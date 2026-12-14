import { decryptSecret } from '@mg/shared';
import { z } from 'zod';
import { normalizeMailSecret } from '../accounts';
import type { MailConnectionFactory, MailFolderSummary } from './types';
import { ImapConnectionError, type ImapConnectConfig } from './types';

const MAIL_ACCOUNT_SECRET_AAD_PREFIX = 'mail-account:';

export function mailAccountSecretAad(accountId: string): string {
  return `${MAIL_ACCOUNT_SECRET_AAD_PREFIX}${accountId}`;
}

export interface ProbeResult {
  folders: MailFolderSummary[];
  latencyMs: number;
}

/**
 * Verifies IMAP credentials and lists selectable folders with their current `EXISTS`/`UIDNEXT`.
 * Purely read-only: no account or cursor rows are touched.
 */
export async function probeMailbox(
  factory: MailConnectionFactory,
  input: ImapConnectConfig,
  options?: { now?: () => number },
): Promise<ProbeResult> {
  const now = options?.now ?? (() => Date.now());
  const startedAt = now();
  const connection = await factory.connect(input);
  try {
    const folders = await connection.listFolders();
    return { folders, latencyMs: Math.max(0, now() - startedAt) };
  } finally {
    await connection.close();
  }
}

const mailAccountSecretSchema = z.object({
  password: z.string().min(1),
});

export function readAccountSecret(
  secretEnc: string,
  accountId: string,
  encryptKey: string,
  providerPreset?: string,
): string {
  let raw: unknown;
  try {
    raw = JSON.parse(decryptSecret(secretEnc, encryptKey, mailAccountSecretAad(accountId)));
  } catch (err) {
    throw new ImapConnectionError('Stored mailbox credential cannot be decrypted', 'auth_failed', {
      cause: err,
    });
  }
  const parsed = mailAccountSecretSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ImapConnectionError('Stored mailbox credential is empty', 'auth_failed');
  }
  const password = providerPreset
    ? normalizeMailSecret(providerPreset, parsed.data.password)
    : parsed.data.password;
  if (password.length === 0) {
    throw new ImapConnectionError('Stored mailbox credential is empty', 'auth_failed');
  }
  return password;
}
