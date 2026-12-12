import { AuthenticationFailure, ImapFlow } from 'imapflow';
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

const DEFAULT_CONNECTION_TIMEOUT_MS = 15_000;
const DEFAULT_SOCKET_TIMEOUT_MS = 60_000;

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

function readErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  const code = err.code;
  return typeof code === 'string' ? code : undefined;
}

function readErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  return 'Unknown IMAP failure';
}

/**
 * Classifies IMAP/TLS/network failures into a small stable code set the admin UI can translate,
 * while keeping the original message for diagnostics.
 */
function toImapConnectionError(
  err: unknown,
  fallbackCode: MailFailureCode = 'connection_failed',
): ImapConnectionError {
  if (err instanceof ImapConnectionError) return err;

  const code = readErrorCode(err);
  if (
    err instanceof AuthenticationFailure ||
    (code !== undefined && AUTH_ERROR_CODES[code] === true)
  ) {
    return new ImapConnectionError(readErrorMessage(err), 'auth_failed', { cause: err });
  }
  if (code !== undefined && TLS_ERROR_CODES[code] === true) {
    return new ImapConnectionError(readErrorMessage(err), 'tls_error', { cause: err });
  }
  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    /timed? ?out/i.test(readErrorMessage(err))
  ) {
    return new ImapConnectionError(readErrorMessage(err), 'timeout', { cause: err });
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'ECONNRESET'
  ) {
    return new ImapConnectionError(readErrorMessage(err), 'connection_failed', { cause: err });
  }
  return new ImapConnectionError(readErrorMessage(err), fallbackCode, { cause: err });
}

function normalizeUidValidity(value: bigint | number | undefined): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  return 0;
}

class ImapFlowConnection implements MailConnection {
  private readonly client: ImapFlow;
  private currentFolder: string | null = null;

  constructor(client: ImapFlow) {
    this.client = client;
  }

  async listFolders(): Promise<MailFolderSummary[]> {
    try {
      const listed = await this.client.list({
        statusQuery: { messages: true, uidNext: true, uidValidity: true },
      });
      const folders: MailFolderSummary[] = [];
      for (const entry of listed) {
        let status = entry.status;
        if (!status) {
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
      const mailbox = await this.client.mailboxOpen(path, { readOnly: true });
      this.currentFolder = path;
      return {
        path,
        exists: mailbox.exists,
        uidNext: mailbox.uidNext,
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
      const messages = await this.client.fetchAll(
        `${fromUidInclusive}:${toUidInclusive}`,
        { uid: true, source: true, internalDate: true, size: true },
        { uid: true },
      );
      const result: RawMailMessage[] = [];
      for (const message of messages) {
        if (!message.source) continue;
        if (message.uid < fromUidInclusive || message.uid > toUidInclusive) continue;
        result.push({
          uid: message.uid,
          source: message.source,
          internalDate:
            message.internalDate instanceof Date
              ? message.internalDate
              : typeof message.internalDate === 'string'
                ? new Date(message.internalDate)
                : null,
          size: message.size ?? null,
        });
      }
      return result;
    } catch (err) {
      throw toImapConnectionError(err, 'protocol_error');
    }
  }

  async close(): Promise<void> {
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
}

/**
 * Builds the production `imapflow`-backed connection factory. Tests inject a fake factory
 * implementing the same `MailConnection` seam.
 */
export function createImapConnectionFactory(
  options?: CreateImapConnectionFactoryOptions,
): MailConnectionFactory {
  const connectionTimeoutMs = options?.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS;
  const socketTimeoutMs = options?.socketTimeoutMs ?? DEFAULT_SOCKET_TIMEOUT_MS;

  return {
    async connect(config: ImapConnectConfig): Promise<MailConnection> {
      const client = new ImapFlow({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: { user: config.username, pass: config.password },
        disableAutoIdle: true,
        logger: false,
        connectionTimeout: connectionTimeoutMs,
        greetingTimeout: connectionTimeoutMs,
        socketTimeout: socketTimeoutMs,
      });
      // ImapFlow rejects awaited commands on failure; this listener only prevents an
      // unhandled EventEmitter `error` from terminating the service on connection loss.
      client.on('error', () => {});
      try {
        await client.connect();
      } catch (err) {
        client.close();
        throw toImapConnectionError(err, 'connection_failed');
      }
      return new ImapFlowConnection(client);
    },
  };
}
