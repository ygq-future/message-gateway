import { MAIL_ATTACHMENT_LIMITS, type MailAttachmentSummary } from '@mg/shared/contracts';
import type { ImapFlow, MessageEnvelopeObject, MessageStructureObject } from 'imapflow';
import type { RawMailMessage, SelectiveMailEnvelope } from './types';

export interface SelectedTextPart {
  readonly part: string;
  readonly type: 'text/plain' | 'text/html';
  readonly charset: string | null;
  readonly encoding: string | null;
  readonly size: number | null;
}

export interface BodyStructurePlan {
  readonly plainPart: SelectedTextPart | null;
  readonly htmlPart: SelectedTextPart | null;
  readonly attachments: readonly MailAttachmentSummary[];
  readonly attachmentCount: number;
  /** True when the message contains attachments, inline media, or other non-text MIME parts. */
  readonly hasNonTextParts: boolean;
}

function normalizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, ' ').trim();
}

function readParam(
  params: Readonly<Record<string, string>> | undefined,
  targetKey: string,
): string | null {
  if (!params) return null;
  const lowerTarget = targetKey.toLowerCase();
  for (const [key, value] of Object.entries(params)) {
    if (key.toLowerCase() === lowerTarget && typeof value === 'string') {
      const cleaned = normalizeHeaderValue(value);
      if (cleaned.length > 0) return cleaned;
    }
  }
  return null;
}

function estimateDecodedSize(size: number | undefined, encoding: string | null): number | null {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
  if (encoding?.toLowerCase() === 'base64') {
    return Math.floor(size * 0.75);
  }
  return Math.floor(size);
}

function defaultAttachmentName(contentType: string): string {
  if (contentType === 'message/rfc822') return 'message.eml';
  const subtype = contentType.split('/')[1]?.replace(/[^a-z0-9.+-]/gi, '');
  return subtype ? `attachment.${subtype}` : 'attachment';
}

/** Canonicalizes attachment metadata shared between selective `BODYSTRUCTURE` and full-source `mailparser` paths. */
export function normalizeAttachmentSummary(input: {
  filename: string | null | undefined;
  contentType: string | null | undefined;
  size: number | null | undefined;
}): MailAttachmentSummary {
  const contentType = input.contentType?.trim().toLowerCase() || 'application/octet-stream';
  const cleanedName = input.filename ? normalizeHeaderValue(input.filename) : '';
  const filename = (cleanedName || defaultAttachmentName(contentType)).slice(
    0,
    MAIL_ATTACHMENT_LIMITS.maxFilenameChars,
  );
  const size =
    typeof input.size === 'number' && Number.isFinite(input.size) && input.size >= 0
      ? Math.floor(input.size)
      : null;
  return { filename, contentType, size };
}

/**
 * Walks an IMAP `BODYSTRUCTURE` tree to pick the primary text body parts (`text/plain` and
 * `text/html`) and summarize attachments without downloading any binary payload.
 */
export function inspectBodyStructure(root: MessageStructureObject): BodyStructurePlan {
  let plainPart: SelectedTextPart | null = null;
  let htmlPart: SelectedTextPart | null = null;
  const attachments: MailAttachmentSummary[] = [];
  let attachmentCount = 0;
  let hasNonTextParts = false;

  const walk = (node: MessageStructureObject): void => {
    const type = typeof node.type === 'string' ? node.type.trim().toLowerCase() : '';
    const children = node.childNodes;
    // Only descend into multipart containers; embedded `message/rfc822` nodes carry childNodes
    // for the attached email and must stay an attachment leaf instead of hijacking the outer body.
    if (type.startsWith('multipart/')) {
      if (Array.isArray(children)) {
        for (const child of children) walk(child);
      }
      return;
    }

    const disposition =
      typeof node.disposition === 'string' ? node.disposition.trim().toLowerCase() : null;
    const encoding =
      typeof node.encoding === 'string' && node.encoding.trim().length > 0
        ? normalizeHeaderValue(node.encoding)
        : null;
    const filename =
      readParam(node.dispositionParameters, 'filename') ?? readParam(node.parameters, 'name');
    const isExplicitAttachment = disposition === 'attachment';
    const isNamedNonInline = filename !== null && disposition !== 'inline';
    const isTextBodyCandidate =
      !isExplicitAttachment && !isNamedNonInline && (type === 'text/plain' || type === 'text/html');

    if (isTextBodyCandidate) {
      const partKey = typeof node.part === 'string' && node.part.length > 0 ? node.part : '1';
      const selected: SelectedTextPart = {
        part: partKey,
        type,
        charset: readParam(node.parameters, 'charset'),
        encoding,
        size:
          typeof node.size === 'number' && Number.isFinite(node.size) && node.size >= 0
            ? Math.floor(node.size)
            : null,
      };
      if (type === 'text/plain' && !plainPart) plainPart = selected;
      else if (type === 'text/html' && !htmlPart) htmlPart = selected;
      return;
    }

    hasNonTextParts = true;
    const isEmbeddedMessage = type === 'message/rfc822';
    const isNamedInlineNonImage =
      filename !== null && disposition === 'inline' && !type.startsWith('image/');
    if (isExplicitAttachment || isNamedNonInline || isNamedInlineNonImage || isEmbeddedMessage) {
      attachmentCount += 1;
      if (attachments.length < MAIL_ATTACHMENT_LIMITS.maxSummaries) {
        attachments.push(
          normalizeAttachmentSummary({
            filename,
            contentType: type,
            size: estimateDecodedSize(node.size, encoding),
          }),
        );
      }
    }
  };

  walk(root);
  return { plainPart, htmlPart, attachments, attachmentCount, hasNonTextParts };
}

function readEnvelopeParty(list: MessageEnvelopeObject['from']): {
  name: string | null;
  address: string | null;
} {
  const first = list?.[0];
  const name = first?.name?.trim() ? first.name.trim() : null;
  const address = first?.address?.trim() ? first.address.trim() : null;
  return { name, address };
}

function normalizeEnvelopeDate(raw: Date | string | undefined): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function extractSelectiveEnvelope(
  envelope: MessageEnvelopeObject | undefined,
): SelectiveMailEnvelope | undefined {
  if (!envelope) return undefined;
  const from = readEnvelopeParty(envelope.from);
  const to = readEnvelopeParty(envelope.to);
  return {
    subject: typeof envelope.subject === 'string' ? envelope.subject.trim() : null,
    fromName: from.name,
    fromAddress: from.address,
    toName: to.name,
    toAddress: to.address,
    date: normalizeEnvelopeDate(envelope.date),
    messageId:
      typeof envelope.messageId === 'string' && envelope.messageId.trim().length > 0
        ? envelope.messageId.trim()
        : null,
  };
}

function buildPartHeaders(part: SelectedTextPart): string {
  const safeCharset = part.charset?.replace(/["\\]/g, '') ?? null;
  const contentType = safeCharset ? `${part.type}; charset="${safeCharset}"` : part.type;
  const lines = [`Content-Type: ${contentType}`];
  if (part.encoding) {
    lines.push(`Content-Transfer-Encoding: ${part.encoding}`);
  }
  return lines.join('\r\n');
}

function pickUniqueBoundary(buffers: readonly Buffer[]): string {
  let candidate = 'mg-part-boundary';
  let suffix = 0;
  while (buffers.some((buf) => buf.includes(candidate))) {
    suffix += 1;
    candidate = `mg-part-boundary-${suffix}`;
  }
  return candidate;
}

export type SelectivePartDecision =
  | { readonly kind: 'no_text' }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'fetch'; readonly parts: SelectedTextPart[] };

/** Picks text body parts that fit within `maxMessageBytes`, preferring `text/plain` when combined size exceeds the cap. */
export function selectBodyPartsForFetch(
  plan: BodyStructurePlan,
  maxMessageBytes: number,
): SelectivePartDecision {
  const candidates = [plan.plainPart, plan.htmlPart].filter(
    (part): part is SelectedTextPart => part !== null,
  );
  if (candidates.length === 0) return { kind: 'no_text' };
  const fitting = candidates.filter((part) => part.size === null || part.size <= maxMessageBytes);
  if (fitting.length === 0) return { kind: 'oversized' };
  if (fitting.length === 2) {
    const firstSize = fitting[0]!.size ?? 0;
    const secondSize = fitting[1]!.size ?? 0;
    if (firstSize + secondSize > maxMessageBytes) {
      return { kind: 'fetch', parts: [fitting[0]!] };
    }
  }
  return { kind: 'fetch', parts: fitting };
}

/**
 * Wraps selectively fetched raw MIME body parts into a minimal valid RFC 5322 message so
 * `mailparser` handles every charset (UTF-8, GB18030, ISO-2022-JP, Big5, etc.) and transfer
 * encoding (`base64`, `quoted-printable`, `8bit`) identically to full-source messages.
 */
export function synthesizeTextMimeSource(
  parts: ReadonlyArray<{ readonly part: SelectedTextPart; readonly content: Buffer }>,
): Buffer {
  if (parts.length === 0) return Buffer.alloc(0);
  if (parts.length === 1) {
    const only = parts[0]!;
    const header = Buffer.from(
      `MIME-Version: 1.0\r\n${buildPartHeaders(only.part)}\r\n\r\n`,
      'utf8',
    );
    return Buffer.concat([header, only.content]);
  }

  const boundary = pickUniqueBoundary(parts.map((entry) => entry.content));
  const chunks: Buffer[] = [
    Buffer.from(
      `MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n`,
      'utf8',
    ),
  ];
  for (const entry of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n${buildPartHeaders(entry.part)}\r\n\r\n`, 'utf8'));
    chunks.push(entry.content);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

interface SelectiveFetchRequest {
  uid: number;
  emailId?: string | undefined;
  internalDate: Date | null;
  size: number | null;
  envelope?: SelectiveMailEnvelope | undefined;
  attachments: readonly MailAttachmentSummary[];
  attachmentCount: number;
  parts: SelectedTextPart[];
}

/**
 * Fetches a UID range using `ENVELOPE` + `BODYSTRUCTURE` first so messages carrying attachments
 * or exceeding `maxMessageBytes` only download their fitting text body parts.
 */
export async function fetchRangeWithStructure(
  client: ImapFlow,
  fromUidInclusive: number,
  toUidInclusive: number,
  maxMessageBytes: number,
): Promise<RawMailMessage[]> {
  const metadata = await client.fetchAll(
    `${fromUidInclusive}:${toUidInclusive}`,
    {
      uid: true,
      internalDate: true,
      size: true,
      emailId: true,
      envelope: true,
      bodyStructure: true,
    },
    { uid: true },
  );

  const result: RawMailMessage[] = [];
  const fullSourceUids: number[] = [];
  const fullSourceMeta = new Map<
    number,
    {
      envelope?: SelectiveMailEnvelope | undefined;
      attachments?: readonly MailAttachmentSummary[];
      attachmentCount?: number;
    }
  >();
  const selectiveRequests: SelectiveFetchRequest[] = [];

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
    const envelope = extractSelectiveEnvelope(meta.envelope);
    const plan = meta.bodyStructure ? inspectBodyStructure(meta.bodyStructure) : null;

    if (plan && (plan.hasNonTextParts || (size !== null && size > maxMessageBytes))) {
      const decision = selectBodyPartsForFetch(plan, maxMessageBytes);
      if (decision.kind === 'no_text' || decision.kind === 'oversized') {
        result.push({
          uid: meta.uid,
          emailId: meta.emailId,
          source: Buffer.alloc(0),
          internalDate,
          size,
          ...(decision.kind === 'oversized' ? { oversized: true } : {}),
          ...(envelope ? { envelope } : {}),
          attachments: plan.attachments,
          attachmentCount: plan.attachmentCount,
        });
        continue;
      }
      selectiveRequests.push({
        uid: meta.uid,
        emailId: meta.emailId,
        internalDate,
        size,
        envelope,
        attachments: plan.attachments,
        attachmentCount: plan.attachmentCount,
        parts: decision.parts,
      });
      continue;
    }

    if (size !== null && size > maxMessageBytes) {
      result.push({
        uid: meta.uid,
        emailId: meta.emailId,
        source: Buffer.alloc(0),
        internalDate,
        size,
        oversized: true,
        ...(envelope ? { envelope } : {}),
      });
      continue;
    }
    fullSourceMeta.set(meta.uid, { envelope });
    fullSourceUids.push(meta.uid);
  }

  if (selectiveRequests.length > 0) {
    const grouped = new Map<string, SelectiveFetchRequest[]>();
    for (const req of selectiveRequests) {
      const key = req.parts.map((part) => part.part).join(',');
      const bucket = grouped.get(key) ?? [];
      bucket.push(req);
      grouped.set(key, bucket);
    }

    for (const [partList, group] of grouped) {
      const byUid = new Map(group.map((req) => [req.uid, req]));
      const partKeys = partList.split(',');
      const fetched = await client.fetchAll(
        group.map((req) => req.uid).join(','),
        { uid: true, bodyParts: partKeys },
        { uid: true },
      );
      const handledUids = new Set<number>();
      for (const message of fetched) {
        const req = byUid.get(message.uid);
        if (!req) continue;
        handledUids.add(req.uid);
        const receivedParts: Array<{ part: SelectedTextPart; content: Buffer }> = [];
        let totalBytes = 0;
        for (const part of req.parts) {
          const buf = message.bodyParts?.get(part.part);
          if (!buf || buf.byteLength === 0) continue;
          totalBytes += buf.byteLength;
          receivedParts.push({ part, content: buf });
        }
        if (totalBytes > maxMessageBytes) {
          result.push({
            uid: req.uid,
            emailId: req.emailId,
            source: Buffer.alloc(0),
            internalDate: req.internalDate,
            size: req.size,
            oversized: true,
            ...(req.envelope ? { envelope: req.envelope } : {}),
            attachments: req.attachments,
            attachmentCount: req.attachmentCount,
          });
          continue;
        }
        if (receivedParts.length === 0 && (req.size === null || req.size <= maxMessageBytes)) {
          fullSourceMeta.set(req.uid, {
            envelope: req.envelope,
            attachments: req.attachments,
            attachmentCount: req.attachmentCount,
          });
          fullSourceUids.push(req.uid);
          continue;
        }
        result.push({
          uid: req.uid,
          emailId: req.emailId,
          source: synthesizeTextMimeSource(receivedParts),
          internalDate: req.internalDate,
          size: req.size,
          ...(req.envelope ? { envelope: req.envelope } : {}),
          attachments: req.attachments,
          attachmentCount: req.attachmentCount,
        });
      }
      for (const req of group) {
        if (handledUids.has(req.uid)) continue;
        if (req.size === null || req.size <= maxMessageBytes) {
          fullSourceMeta.set(req.uid, {
            envelope: req.envelope,
            attachments: req.attachments,
            attachmentCount: req.attachmentCount,
          });
          fullSourceUids.push(req.uid);
        } else {
          result.push({
            uid: req.uid,
            emailId: req.emailId,
            source: Buffer.alloc(0),
            internalDate: req.internalDate,
            size: req.size,
            ...(req.envelope ? { envelope: req.envelope } : {}),
            attachments: req.attachments,
            attachmentCount: req.attachmentCount,
          });
        }
      }
    }
  }

  if (fullSourceUids.length > 0) {
    const fetched = await client.fetchAll(
      fullSourceUids.join(','),
      { uid: true, source: true, internalDate: true, size: true, emailId: true },
      { uid: true },
    );
    for (const message of fetched) {
      if (!message.source) continue;
      if (!Number.isSafeInteger(message.uid) || message.uid < 1) {
        throw new Error('IMAP server returned a message without a valid UID');
      }
      if (message.uid < fromUidInclusive || message.uid > toUidInclusive) continue;
      const savedMeta = fullSourceMeta.get(message.uid);
      const internalDate =
        message.internalDate instanceof Date
          ? message.internalDate
          : typeof message.internalDate === 'string'
            ? new Date(message.internalDate)
            : null;
      if (message.source.byteLength > maxMessageBytes) {
        result.push({
          uid: message.uid,
          emailId: message.emailId,
          source: Buffer.alloc(0),
          internalDate,
          size: message.size ?? message.source.byteLength,
          oversized: true,
          ...(savedMeta?.envelope ? { envelope: savedMeta.envelope } : {}),
          ...(savedMeta?.attachments ? { attachments: savedMeta.attachments } : {}),
          ...(savedMeta?.attachmentCount !== undefined
            ? { attachmentCount: savedMeta.attachmentCount }
            : {}),
        });
        continue;
      }
      result.push({
        uid: message.uid,
        emailId: message.emailId,
        source: message.source,
        internalDate,
        size: message.size ?? message.source.byteLength,
      });
    }
  }

  result.sort((a, b) => a.uid - b.uid);
  return result;
}
