import { simpleParser, type ParsedMail } from 'mailparser';
import { serveTasks } from '@mg/shared/task-worker';
import { computeMailBodyHashes } from './body-hashes';
import type { MailBodyHashes } from '@mg/shared';

export interface ParseRequest {
  source: Uint8Array;
  maxChars: number;
}

export interface TruncatedBody {
  content: string;
  truncated: boolean;
  originalLength: number;
}

export function truncateMailBody(text: string, maxChars: number): TruncatedBody {
  const normalized = text.trim();
  return {
    content: normalized.slice(0, maxChars),
    truncated: normalized.length > maxChars,
    originalLength: normalized.length,
  };
}

export interface ParsedMailSummary {
  subject: string;
  body: TruncatedBody;
  bodyHashes: MailBodyHashes;
  fromName: string | null;
  fromAddress: string | null;
  toName: string | null;
  toAddress: string | null;
  date: Date | null;
  messageId: string | null;
  attachmentCount: number;
}

const HTML_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/**
 * Minimal HTML-to-text fallback used only when a message has no plain-text part.
 * Keeps the parser dependency-free and deterministic.
 */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type AddressSource = ParsedMail['from'] | ParsedMail['to'];

function readFirstAddress(source: AddressSource): {
  name: string | null;
  address: string | null;
} {
  const firstObject = Array.isArray(source) ? source[0] : source;
  const first = firstObject?.value[0];
  return {
    name: first?.name?.trim() ? first.name.trim() : null,
    address: first?.address?.trim() ? first.address.trim() : null,
  };
}

async function parseMailSource({ source, maxChars }: ParseRequest): Promise<ParsedMailSummary> {
  const parsed = await simpleParser(
    Buffer.from(source.buffer, source.byteOffset, source.byteLength),
  );
  const sender = readFirstAddress(parsed.from);
  const recipient = readFirstAddress(parsed.to);
  const text = parsed.text?.trim() ? parsed.text : parsed.html ? htmlToPlainText(parsed.html) : '';

  return {
    subject: parsed.subject?.trim() ?? '',
    body: truncateMailBody(text, maxChars),
    bodyHashes: computeMailBodyHashes(text),
    fromName: sender.name,
    fromAddress: sender.address,
    toName: recipient.name,
    toAddress: recipient.address,
    date: parsed.date ?? null,
    messageId: parsed.messageId?.trim() ?? null,
    attachmentCount: parsed.attachments.length,
  };
}

serveTasks(parseMailSource);
