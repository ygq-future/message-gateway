import type { MailAttachmentSummary } from '@mg/shared/contracts';

export type { MailAttachmentSummary };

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

export interface SelectiveMailEnvelope {
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  toName: string | null;
  toAddress: string | null;
  date: Date | null;
  messageId: string | null;
}

export interface RawMailMessage {
  uid: number;
  emailId?: string | undefined;
  source: Buffer;
  internalDate: Date | null;
  size: number | null;
  /** True when the message (or its text body) exceeded the configured fetch cap. */
  oversized?: boolean;
  /** Populated when selective `ENVELOPE` + `BODYSTRUCTURE` fetch omitted full message headers. */
  envelope?: SelectiveMailEnvelope;
  /** Attachment metadata discovered from `BODYSTRUCTURE` without downloading attachment binaries. */
  attachments?: readonly MailAttachmentSummary[];
  /** Total attachment count when `attachments` was capped at `MAIL_ATTACHMENT_LIMITS.maxSummaries`. */
  attachmentCount?: number;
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
