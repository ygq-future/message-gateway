import { simpleParser, type ParsedMail } from 'mailparser';

export interface ParsedMailSummary {
  subject: string;
  text: string;
  fromName: string | null;
  fromAddress: string | null;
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

function readAddress(parsed: ParsedMail): {
  name: string | null;
  address: string | null;
} {
  const first = parsed.from?.value[0];
  return {
    name: first?.name?.trim() ? first.name.trim() : null,
    address: first?.address?.trim() ? first.address.trim() : null,
  };
}

export async function parseMailSource(source: Buffer): Promise<ParsedMailSummary> {
  const parsed = await simpleParser(source);
  const sender = readAddress(parsed);
  const text = parsed.text?.trim() ? parsed.text : parsed.html ? htmlToPlainText(parsed.html) : '';

  return {
    subject: parsed.subject?.trim() ?? '',
    text,
    fromName: sender.name,
    fromAddress: sender.address,
    date: parsed.date ?? null,
    messageId: parsed.messageId?.trim() ?? null,
    attachmentCount: parsed.attachments.length,
  };
}
