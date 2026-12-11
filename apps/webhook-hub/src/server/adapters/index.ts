import { canonicalEventSchema, getByPath, type EventSender, type SourceType } from '@mg/shared';
import { z } from 'zod';
import type { GenericMapping, SourceAdapter, SourceConfig } from '../sources/config';

export class AdapterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdapterError';
  }
}

export interface NormalizedEvent {
  eventId?: string;
  idempotencyKey?: string;
  sourceType: SourceType;
  sender: EventSender;
  title: string;
  content: string;
  occurredAt: string;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface AdapterInput {
  source: SourceConfig;
  rawBody: Buffer;
  nowMs: number;
}

const androidPayloadSchema = z.object({
  from: z.string().min(1),
  text: z.string(),
  sentStamp: z.union([z.string(), z.number()]).optional(),
  receivedStamp: z.union([z.string(), z.number()]).optional(),
  sim: z.string().optional(),
});
type AndroidPayload = z.infer<typeof androidPayloadSchema>;

const EPOCH_MS_THRESHOLD = 1e12;

function parseTimestampValue(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim().length === 0) return null;

  let epochMs: number | null = null;
  if (typeof value === 'number') {
    epochMs = Math.abs(value) >= EPOCH_MS_THRESHOLD ? value : value * 1000;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      epochMs = Math.abs(numeric) >= EPOCH_MS_THRESHOLD ? numeric : numeric * 1000;
    } else {
      const parsed = Date.parse(trimmed);
      epochMs = Number.isNaN(parsed) ? null : parsed;
    }
  }

  if (epochMs === null || !Number.isFinite(epochMs)) {
    throw new AdapterError(`Invalid timestamp field "${field}"`);
  }
  return new Date(Math.round(epochMs)).toISOString();
}

function readPathString(
  root: unknown,
  path: string,
  field: string,
  required: boolean,
): string | undefined {
  const value = getByPath(root, path);
  if (value === undefined || value === null) {
    if (required)
      throw new AdapterError(`Missing required adapter field "${field}" at path "${path}"`);
    return undefined;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw new AdapterError(`Adapter field "${field}" at path "${path}" must be a scalar value`);
}

function buildSender(
  name: string | undefined,
  address: string | undefined,
  platformId: string | undefined,
): EventSender {
  return {
    ...(name ? { name } : {}),
    ...(address ? { address } : {}),
    ...(platformId ? { platformId } : {}),
  };
}

function readTags(root: unknown, path: string | undefined): string[] {
  if (!path) return [];
  const value = getByPath(root, path);
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new AdapterError(`Adapter tags at path "${path}" must be an array of strings`);
  }
  return value;
}

function readMetadata(root: unknown, path: string | undefined): Record<string, unknown> {
  if (!path) return {};
  const value = getByPath(root, path);
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new AdapterError(`Adapter metadata at path "${path}" must be an object`);
  }
  return value as Record<string, unknown>;
}

function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AdapterError('Invalid JSON payload');
  }
}

function adaptAndroid(
  payload: AndroidPayload,
  source: SourceConfig,
  nowMs: number,
): NormalizedEvent {
  const sentAt =
    payload.sentStamp !== undefined ? parseTimestampValue(payload.sentStamp, 'sentStamp') : null;
  const receivedAt =
    payload.receivedStamp !== undefined
      ? parseTimestampValue(payload.receivedStamp, 'receivedStamp')
      : null;
  const occurredAt = sentAt ?? receivedAt ?? new Date(nowMs).toISOString();

  return {
    sourceType: 'sms',
    sender: buildSender(undefined, payload.from, undefined),
    title: '',
    content: payload.text,
    occurredAt,
    tags: [],
    metadata: {
      ...(payload.receivedStamp !== undefined ? { receivedStamp: payload.receivedStamp } : {}),
      ...(payload.sim !== undefined ? { sim: payload.sim } : {}),
      preset: source.adapter.type,
    },
  };
}

function adaptMapping(
  adapter: Extract<SourceAdapter, { mapping: GenericMapping }>,
  root: unknown,
  source: SourceConfig,
  nowMs: number,
): NormalizedEvent {
  const mapping = adapter.mapping;
  const content = readPathString(root, mapping.contentPath, 'content', true);
  const title = mapping.titlePath
    ? (readPathString(root, mapping.titlePath, 'title', false) ?? '')
    : '';

  const occurredAtValue = mapping.occurredAtPath
    ? getByPath(root, mapping.occurredAtPath)
    : undefined;
  const occurredAt =
    parseTimestampValue(occurredAtValue, 'occurredAt') ?? new Date(nowMs).toISOString();

  return {
    sourceType: source.sourceType,
    sender: buildSender(
      mapping.senderNamePath
        ? readPathString(root, mapping.senderNamePath, 'senderName', false)
        : undefined,
      mapping.senderAddressPath
        ? readPathString(root, mapping.senderAddressPath, 'senderAddress', false)
        : undefined,
      mapping.senderPlatformIdPath
        ? readPathString(root, mapping.senderPlatformIdPath, 'senderPlatformId', false)
        : undefined,
    ),
    title,
    content: content ?? '',
    occurredAt,
    tags: readTags(root, mapping.tagsPath),
    metadata: readMetadata(root, mapping.metadataPath),
  };
}

function adaptGenericJson(input: AdapterInput, root: unknown): NormalizedEvent {
  if (input.source.adapter.type !== 'generic_json') {
    throw new AdapterError('Adapter type mismatch');
  }
  return adaptMapping(input.source.adapter, root, input.source, input.nowMs);
}

function adaptGenericForm(input: AdapterInput): NormalizedEvent {
  if (input.source.adapter.type !== 'generic_form') {
    throw new AdapterError('Adapter type mismatch');
  }
  const params = new URLSearchParams(input.rawBody.toString('utf8'));
  const root: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    if (!(key in root)) root[key] = value;
  }
  return adaptMapping(input.source.adapter, root, input.source, input.nowMs);
}

function adaptGenericText(input: AdapterInput): NormalizedEvent {
  if (input.source.adapter.type !== 'generic_text') {
    throw new AdapterError('Adapter type mismatch');
  }
  const adapter = input.source.adapter;
  const occurredAt =
    parseTimestampValue(adapter.occurredAt, 'occurredAt') ?? new Date(input.nowMs).toISOString();

  return {
    sourceType: input.source.sourceType,
    sender: buildSender(adapter.senderName, adapter.senderAddress, adapter.senderPlatformId),
    title: adapter.title ?? '',
    content: input.rawBody.toString('utf8'),
    occurredAt,
    tags: [],
    metadata: {},
  };
}

function adaptMailCollector(input: AdapterInput): NormalizedEvent {
  const parsed = canonicalEventSchema.safeParse(parseJson(input.rawBody));
  if (!parsed.success) {
    throw new AdapterError(
      `Invalid CanonicalEvent v1 payload: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
    );
  }
  const event = parsed.data;
  return {
    eventId: event.eventId,
    idempotencyKey: event.idempotencyKey,
    sourceType: event.sourceType,
    sender: event.sender,
    title: event.title,
    content: event.content,
    occurredAt: event.occurredAt,
    tags: event.tags,
    metadata: event.metadata,
  };
}

export function adaptInboundEvent(input: AdapterInput): NormalizedEvent {
  const adapter = input.source.adapter;

  switch (adapter.type) {
    case 'android_income_sms_gateway_webhook': {
      const parsed = androidPayloadSchema.safeParse(parseJson(input.rawBody));
      if (!parsed.success) {
        throw new AdapterError(
          `Invalid android_income_sms_gateway_webhook payload: ${parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`,
        );
      }
      return adaptAndroid(parsed.data, input.source, input.nowMs);
    }
    case 'mail_collector':
      return adaptMailCollector(input);
    case 'generic_json':
      return adaptGenericJson(input, parseJson(input.rawBody));
    case 'generic_form':
      return adaptGenericForm(input);
    case 'generic_text':
      return adaptGenericText(input);
  }
}
