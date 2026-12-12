export type MailFailureCode =
  | 'auth_failed'
  | 'tls_error'
  | 'connection_failed'
  | 'timeout'
  | 'protocol_error'
  | 'unsupported_auth';

export interface ImapConnectConfig {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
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
  source: Buffer;
  internalDate: Date | null;
  size: number | null;
}

export interface MailConnection {
  listFolders(): Promise<MailFolderSummary[]>;
  openFolder(path: string): Promise<MailboxState>;
  fetchRange(
    path: string,
    fromUidInclusive: number,
    toUidInclusive: number,
  ): Promise<RawMailMessage[]>;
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
