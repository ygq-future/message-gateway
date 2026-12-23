import { INGRESS_LIMITS, resolveImapMaxMessageBytes } from '@mg/shared/contracts';
import { AuthenticationFailure, ImapFlow, type StatusQuery } from 'imapflow';
import { MAIL_DIAGNOSTICS_LIMITS, MAIL_IMAP_DEFAULTS } from '../defaults';
import { redactProxyCredentials } from '../proxy';
import {
  ImapConnectionError,
  type ImapConnectConfig,
  type MailboxState,
  type MailConnection,
  type MailConnectionFactory,
  type MailFolderSummary,
  type MailFailureCode,
  type RawMailMessage,
} from './types';

export const DEFAULT_IMAP_MAX_MESSAGE_BYTES = INGRESS_LIMITS.imapMaxMessageBytesDefault;

const TLS_ERROR_CODES: Record<string, true> = {
  DEPTH_ZERO_SELF_SIGNED_CERT: true,
  SELF_SIGNED_CERT_IN_CHAIN: true,
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: true,
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: true,
  CERT_HAS_EXPIRED: true,
  CERT_NOT_YET_VALID: true,
  ERR_TLS_CERT_ALTNAME_INVALID: true,
  ERR_SSL_WRONG_VERSION_NUMBER: true,
  ERR_SSL_PACKET_LENGTH_MISMATCH: true,
  ERR_SSL_TLSV1_ALERT_UNKNOWN_CA: true,
};

const AUTH_ERROR_CODES: Record<string, true> = {
  AUTHENTICATIONFAILED: true,
  AUTHORIZATIONFAILED: true,
  InvalidCredentials: true,
  LOGIN_DISABLED: true,
};

const TIMEOUT_ERROR_CODES: Record<string, true> = {
  ETIMEDOUT: true,
  ESOCKETTIMEDOUT: true,
  ETIMEOUT: true,
  CONNECT_TIMEOUT: true,
  GREETING_TIMEOUT: true,
};

const PROXY_ERROR_CODES: Record<string, true> = {
  EPROXY: true,
  ProxyError: true,
};

const AUTH_RESPONSE_PATTERNS: readonly RegExp[] = [
  /AUTHENTICATIONFAILED/i,
  /AUTHORIZATIONFAILED/i,
  /invalid credentials/i,
  /application-specific password required/i,
  /please log in via your web browser/i,
  /login is disabled/i,
  /authentication failed/i,
];

function readErrorField(err: unknown, key: string): unknown {
  if (typeof err !== 'object' || err === null) return undefined;
  try {
    return (err as Record<string, unknown>)[key];
  } catch {
    // Hostile error shapes (throwing getters/proxies) must not break diagnostics.
    return undefined;
  }
}

function readErrorText(err: unknown, key: string): string | undefined {
  const value = readErrorField(err, key);
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function sanitizeDiagnostic(value: string): string {
  return redactProxyCredentials(value.replace(/\s+/g, ' ').trim()).slice(
    0,
    MAIL_DIAGNOSTICS_LIMITS.detailMaxChars,
  );
}

function readErrorMessage(err: unknown): string {
  const rawMessage = readErrorText(err, 'message');
  const baseMessage = rawMessage ? sanitizeDiagnostic(rawMessage) : '';
  const rawResponse = readErrorText(err, 'responseText');
  if (rawResponse) {
    const detail = sanitizeDiagnostic(rawResponse);
    // ImapFlow reports a rejected LOGIN as the generic `Command failed`; the server's
    // response text is the only actionable part, so prefer it over the generic message.
    if (!baseMessage || /^command failed$/i.test(baseMessage)) return detail;
    return detail.toLowerCase() === baseMessage.toLowerCase()
      ? baseMessage
      : `${baseMessage}: ${detail}`;
  }
  return baseMessage || 'Unknown IMAP failure';
}

function isAuthFailure(err: unknown, code: string | undefined): boolean {
  if (err instanceof AuthenticationFailure) return true;
  if (readErrorField(err, 'authenticationFailed') === true) return true;
  if (code !== undefined && AUTH_ERROR_CODES[code] === true) return true;
  const diagnostic = [readErrorText(err, 'message'), readErrorText(err, 'responseText')]
    .filter((value): value is string => value !== undefined)
    .join(' ');
  return AUTH_RESPONSE_PATTERNS.some((pattern) => pattern.test(diagnostic));
}

/**
 * Classifies IMAP/TLS/network failures into a small stable code set the admin UI can translate,
 * while keeping the original message for diagnostics.
 *
 * ImapFlow reports a rejected `LOGIN` as `Error('Command failed')` with the server response in
 * `responseText` (for Gmail, `[AUTHENTICATIONFAILED] Invalid credentials` or the app-password
 * alert). Relying on `error.code` alone classified those as generic connection failures.
 * Only server/message text is copied into the diagnostic; command echoes that may contain
 * encoded credentials are deliberately ignored.
 */
export function toImapConnectionError(
  err: unknown,
  fallbackCode: MailFailureCode = 'connection_failed',
): ImapConnectionError {
  if (err instanceof ImapConnectionError) return err;

  const rawCode = readErrorField(err, 'code');
  const code = typeof rawCode === 'string' ? rawCode : undefined;
  const message = readErrorMessage(err);
  if (isAuthFailure(err, code)) {
    return new ImapConnectionError(message, 'auth_failed', { cause: err });
  }
  if (readErrorField(err, 'tlsFailed') === true || (code !== undefined && TLS_ERROR_CODES[code])) {
    return new ImapConnectionError(message, 'tls_error', { cause: err });
  }
  if (
    (code !== undefined && TIMEOUT_ERROR_CODES[code]) ||
    /timed? ?out/i.test(message) ||
    /in required time/i.test(message)
  ) {
    return new ImapConnectionError(message, 'timeout', { cause: err });
  }
  if (
    (code !== undefined && PROXY_ERROR_CODES[code]) ||
    /failed to (setup|establish) proxy/i.test(message)
  ) {
    return new ImapConnectionError(message, 'proxy_error', { cause: err });
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ECONNRESET'
  ) {
    return new ImapConnectionError(message, 'connection_failed', { cause: err });
  }
  return new ImapConnectionError(message, fallbackCode, { cause: err });
}

function normalizeUidValidity(value: bigint | number | undefined): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  return 0;
}

const STATUS_QUERY: StatusQuery = { messages: true, uidNext: true, uidValidity: true };

/**
 * Virtual hierarchy nodes such as Gmail's `[Gmail]` are listed with `\Noselect` (or
 * `\NonExistent`, which implies it). They hold no messages, so any STATUS/SELECT against
 * them is rejected by the server even though their selectable children are fine.
 */
function isSelectableMailbox(flags: ReadonlySet<string>): boolean {
  for (const flag of flags) {
    const normalized = flag.toLowerCase();
    if (normalized === '\\noselect' || normalized === '\\nonexistent') return false;
  }
  return true;
}

/** ImapFlow attaches `{ error }` instead of throwing when a per-mailbox STATUS fails. */
function readStatusError(status: unknown): unknown {
  if (typeof status !== 'object' || status === null || !('error' in status)) return undefined;
  return status.error;
}

class ImapFlowConnection implements MailConnection {
  private readonly client: ImapFlow;
  private readonly maxMessageBytes: number;
  private currentFolder: string | null = null;
  private onChange?: () => void;
  private pendingChange = false;
  private idleConfirmed = false;

  get idling(): boolean {
    return this.idleConfirmed && this.client.idling && this.client.usable && !!this.onChange;
  }

  constructor(client: ImapFlow, maxMessageBytes = DEFAULT_IMAP_MAX_MESSAGE_BYTES) {
    this.client = client;
    this.maxMessageBytes = maxMessageBytes;
    client.on('exists', ({ count, prevCount }) => {
      if (count <= prevCount) return;
      // EXISTS can arrive during the initial FETCH, before the cursor has been committed.
      if (this.onChange) this.onChange();
      else this.pendingChange = true;
    });
  }

  watch(onChange: () => void, onEnd: (error: ImapConnectionError) => void): boolean {
    const capabilities = this.client.capabilities;
    if (!capabilities.has('IDLE') && !capabilities.has('IMAP4REV2')) return false;
    this.onChange = onChange;
    // ImapFlow marks idling before the server accepts the command. Its response event omits
    // continuations, so observe the wire '+' in memory only until acknowledgement (logger off).
    this.client.on('log', ({ src, msg }) => {
      if (src === 'c' && !this.client.idling) {
        // Stop before non-IDLE commands reach the wire so FETCH bodies are never serialized.
        this.client.emitLogs = false;
      } else if (
        this.client.idling &&
        src === 's' &&
        typeof msg === 'string' &&
        msg.startsWith('+')
      ) {
        this.idleConfirmed = true;
        this.client.emitLogs = false;
      }
    });
    this.client.on('response', () => {
      // A tagged completion also ends the session during ImapFlow's internal IDLE renewal.
      this.idleConfirmed = false;
      this.client.emitLogs = !!this.onChange;
    });
    this.client.emitLogs = true;
    if (this.pendingChange) queueMicrotask(onChange);
    void this.listen().catch((error: unknown) => {
      if (this.onChange) onEnd(toImapConnectionError(error));
    });
    return true;
  }

  private async listen(): Promise<void> {
    // ImapFlow sends DONE before a command. Re-enter after FETCH or a watchdog NOOP.
    while (this.onChange && this.client.usable) {
      const result = await this.client.idle({ whenFree: true });
      this.idleConfirmed = false;
      if (result === false && this.client.usable) {
        throw new ImapConnectionError('IMAP server refused IDLE', 'protocol_error');
      }
    }
    if (this.onChange)
      throw new ImapConnectionError('IMAP listener disconnected', 'connection_failed');
  }

  async listFolders(): Promise<MailFolderSummary[]> {
    try {
      const listed = await this.client.list({ statusQuery: STATUS_QUERY });
      const folders: MailFolderSummary[] = [];
      for (const entry of listed) {
        // Gmail lists `[Gmail]` as a `\Noselect` virtual parent: querying it would fail
        // with `Unknown Mailbox: [Gmail]` and abort the whole connection. Skip it, but
        // keep its selectable children (`[Gmail]/All Mail`, `[Gmail]/Sent Mail`, ...).
        if (!isSelectableMailbox(entry.flags)) continue;
        const statusError = readStatusError(entry.status);
        if (statusError !== undefined) {
          throw toImapConnectionError(statusError, 'protocol_error');
        }
        let status = entry.status;
        if (!status) {
          // ImapFlow's per-mailbox STATUS fallback inside `list()` reports a rejected
          // command as `false`, so the server's error is not available here. A read-only
          // SELECT retries the query and surfaces the real failure when it is rejected.
          const opened = await this.openFolder(entry.path);
          status = {
            path: opened.path,
            messages: opened.exists,
            uidNext: opened.uidNext,
            uidValidity: BigInt(opened.uidValidity),
          };
        }
        folders.push({
          path: entry.path,
          name: entry.name,
          delimiter: entry.delimiter,
          specialUse: entry.specialUse ?? null,
          exists: status.messages ?? 0,
          uidNext: status.uidNext ?? 1,
          uidValidity: normalizeUidValidity(status.uidValidity),
        });
      }
      return folders;
    } catch (err) {
      throw toImapConnectionError(err, 'protocol_error');
    }
  }

  async openFolder(path: string): Promise<MailboxState> {
    try {
      this.pendingChange = false;
      const mailbox = await this.client.mailboxOpen(path, { readOnly: true });
      this.currentFolder = path;
      let uidNext = mailbox.uidNext;
      if (!Number.isSafeInteger(uidNext) || uidNext < 1) {
        if (mailbox.exists === 0) {
          uidNext = 1;
        } else {
          const last = await this.client.fetchOne('*', { uid: true });
          if (!last || !Number.isSafeInteger(last.uid) || last.uid < 1) {
            throw new Error('IMAP server did not return UIDNEXT or a valid last UID');
          }
          uidNext = last.uid + 1;
        }
      }
      return {
        path,
        exists: mailbox.exists,
        uidNext,
        uidValidity: normalizeUidValidity(mailbox.uidValidity),
      };
    } catch (err) {
      throw toImapConnectionError(err, 'protocol_error');
    }
  }

  async fetchRange(
    path: string,
    fromUidInclusive: number,
    toUidInclusive: number,
  ): Promise<RawMailMessage[]> {
    if (toUidInclusive < fromUidInclusive) return [];
    try {
      if (this.currentFolder !== path) {
        await this.openFolder(path);
      }
      const metadata = await this.client.fetchAll(
        `${fromUidInclusive}:${toUidInclusive}`,
        { uid: true, internalDate: true, size: true, emailId: true },
        { uid: true },
      );
      const result: RawMailMessage[] = [];
      const fetchUids: number[] = [];
      for (const meta of metadata) {
        if (!Number.isSafeInteger(meta.uid) || meta.uid < 1) {
          throw new Error('IMAP server returned a message without a valid UID');
        }
        if (meta.uid < fromUidInclusive || meta.uid > toUidInclusive) continue;
        const size = typeof meta.size === 'number' ? meta.size : null;
        const internalDate =
          meta.internalDate instanceof Date
            ? meta.internalDate
            : typeof meta.internalDate === 'string'
              ? new Date(meta.internalDate)
              : null;
        if (size !== null && size > this.maxMessageBytes) {
          result.push({
            uid: meta.uid,
            emailId: meta.emailId,
            source: Buffer.alloc(0),
            internalDate,
            size,
            oversized: true,
          });
          continue;
        }
        fetchUids.push(meta.uid);
      }

      if (fetchUids.length > 0) {
        const fetched = await this.client.fetchAll(
          fetchUids.join(','),
          { uid: true, source: true, internalDate: true, size: true, emailId: true },
          { uid: true },
        );
        for (const message of fetched) {
          if (!message.source) continue;
          if (!Number.isSafeInteger(message.uid) || message.uid < 1) {
            throw new Error('IMAP server returned a message without a valid UID');
          }
          if (message.uid < fromUidInclusive || message.uid > toUidInclusive) continue;
          if (message.source.byteLength > this.maxMessageBytes) {
            result.push({
              uid: message.uid,
              emailId: message.emailId,
              source: Buffer.alloc(0),
              internalDate:
                message.internalDate instanceof Date
                  ? message.internalDate
                  : typeof message.internalDate === 'string'
                    ? new Date(message.internalDate)
                    : null,
              size: message.size ?? message.source.byteLength,
              oversized: true,
            });
            continue;
          }
          result.push({
            uid: message.uid,
            emailId: message.emailId,
            source: message.source,
            internalDate:
              message.internalDate instanceof Date
                ? message.internalDate
                : typeof message.internalDate === 'string'
                  ? new Date(message.internalDate)
                  : null,
            size: message.size ?? message.source.byteLength,
          });
        }
      }
      result.sort((a, b) => a.uid - b.uid);
      return result;
    } catch (err) {
      throw toImapConnectionError(err, 'protocol_error');
    }
  }

  async close(): Promise<void> {
    this.onChange = undefined;
    if (!this.client.usable) {
      this.client.close();
      return;
    }
    try {
      await this.client.logout();
    } catch {
      this.client.close();
    }
  }
}

export interface CreateImapConnectionFactoryOptions {
  connectionTimeoutMs?: number;
  socketTimeoutMs?: number;
  maxMessageBytes?: number;
}

/**
 * Builds the production `imapflow`-backed connection factory. Tests inject a fake factory
 * implementing the same `MailConnection` seam.
 */
export function createImapConnectionFactory(
  options?: CreateImapConnectionFactoryOptions,
): MailConnectionFactory {
  const connectionTimeoutMs =
    options?.connectionTimeoutMs ?? MAIL_IMAP_DEFAULTS.connectionTimeoutMs;
  const socketTimeoutMs = options?.socketTimeoutMs ?? MAIL_IMAP_DEFAULTS.socketTimeoutMs;
  const maxMessageBytes = options?.maxMessageBytes ?? resolveImapMaxMessageBytes(Bun.env);

  return {
    async connect(config: ImapConnectConfig): Promise<MailConnection> {
      const client = new ImapFlow({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: { user: config.username, pass: config.password },
        // A configured proxy is passed through as-is; ImapFlow rejects the connection when it
        // fails instead of ever opening a direct socket.
        ...(config.proxyUrl ? { proxy: config.proxyUrl } : {}),
        // Only the scheduler owns long-lived subscriptions. Probes and manual polls are finite.
        disableAutoIdle: true,
        maxIdleTime: MAIL_IMAP_DEFAULTS.maxIdleTimeMs,
        logger: false,
        connectionTimeout: connectionTimeoutMs,
        greetingTimeout: connectionTimeoutMs,
        socketTimeout: socketTimeoutMs,
      });
      // Closing releases pending commands and IDLE waiters on asynchronous transport errors.
      client.on('error', () => client.close());
      try {
        await client.connect();
      } catch (err) {
        client.close();
        throw toImapConnectionError(err, 'connection_failed');
      }
      return new ImapFlowConnection(client, maxMessageBytes);
    },
  };
}
