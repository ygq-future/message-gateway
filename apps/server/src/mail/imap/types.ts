export type MailFailureCode =
  | 'auth_failed'
  | 'tls_error'
  | 'connection_failed'
  | 'proxy_error'
  | 'timeout'
  | 'protocol_error'
  | 'unsupported_auth';

export interface ImapConnectConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  /** Resolved HTTP/HTTPS proxy; `null` means an explicit direct connection. */
  proxyUrl: string | null;
}

export interface MailFolderSummary {
  path: string;
  name: string;
  delimiter: string;
  specialUse: string | null;
  exists: number;
  uidNext: number;
  uidValidity: number;
}

export interface MailboxState {
  path: string;
  exists: number;
  uidNext: number;
  uidValidity: number;
}

export interface RawMailMessage {
  uid: number;
  emailId?: string | undefined;
  source: Buffer;
  internalDate: Date | null;
  size: number | null;
  /** True when the server-reported message size exceeded the configured fetch cap. */
  oversized?: boolean;
}

export interface MailConnection {
  listFolders(): Promise<MailFolderSummary[]>;
  openFolder(path: string): Promise<MailboxState>;
  fetchRange(
    path: string,
    fromUidInclusive: number,
    toUidInclusive: number,
  ): Promise<RawMailMessage[]>;
  /** True only while the server has acknowledged IDLE for the selected folder. */
  readonly idling?: boolean;
  /** Watch the selected folder until close. False means this server requires polling. */
  watch?(onChange: () => void, onEnd: (error: ImapConnectionError) => void): boolean;
  close(): Promise<void>;
}

export interface MailConnectionFactory {
  connect(config: ImapConnectConfig): Promise<MailConnection>;
}

export class ImapConnectionError extends Error {
  readonly code: MailFailureCode;

  constructor(message: string, code: MailFailureCode, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ImapConnectionError';
    this.code = code;
  }
}
