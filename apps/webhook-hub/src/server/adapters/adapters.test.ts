import { describe, expect, it } from 'bun:test';
import { canonicalEventSchema } from '@mg/shared';
import { adaptInboundEvent, AdapterError } from './index';
import type { SourceAdapter, SourceConfig } from '../sources/config';

function testSource(adapter: SourceAdapter, overrides?: Partial<SourceConfig>): SourceConfig {
  return {
    id: 'source-1',
    key: 'source-1',
    name: 'Test source',
    enabled: true,
    sourceType: 'webhook',
    mode: 'pipeline',
    auth: { type: 'none' },
    secretEnc: null,
    trustedInternal: true,
    adapter,
    rateLimit: { limit: 120, windowSeconds: 60 },
    dedupWindowSeconds: 300,
    dedupHeaderName: null,
    reply: { status: 200, headers: {}, body: { ok: true }, bodyType: 'json' },
    retainRawPayload: false,
    rawRetentionDays: 7,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

const NOW_MS = 1_700_000_000_000;

describe('webhook adapters', () => {
  it('normalizes the android_income_sms_gateway_webhook preset into CanonicalEvent fields', () => {
    const source = testSource({ type: 'android_income_sms_gateway_webhook' });
    const payload = {
      from: '+8613800000000',
      text: 'Your verification code is 123456',
      sentStamp: 1_700_000_000,
      receivedStamp: 1_700_000_001,
      sim: 'SIM-1',
    };

    const normalized = adaptInboundEvent({
      source,
      rawBody: Buffer.from(JSON.stringify(payload)),
      nowMs: NOW_MS,
    });

    expect(normalized.sourceType).toBe('sms');
    expect(normalized.sender.address).toBe(payload.from);
    expect(normalized.content).toBe(payload.text);
    expect(normalized.title).toBe('');
    expect(normalized.occurredAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(normalized.metadata.sim).toBe('SIM-1');
    expect(normalized.metadata.receivedStamp).toBe(1_700_000_001);
  });

  it('rejects an invalid android timestamp instead of silently falling back', () => {
    const source = testSource({ type: 'android_income_sms_gateway_webhook' });
    expect(() =>
      adaptInboundEvent({
        source,
        rawBody: Buffer.from(JSON.stringify({ from: '10086', text: 'hi', sentStamp: 'nope' })),
        nowMs: NOW_MS,
      }),
    ).toThrow(AdapterError);
  });

  it('maps generic JSON payloads through dot paths', () => {
    const source = testSource({
      type: 'generic_json',
      mapping: {
        senderNamePath: 'user.name',
        senderAddressPath: 'user.phone',
        titlePath: 'message.subject',
        contentPath: 'message.body',
        occurredAtPath: 'meta.sentAt',
        tagsPath: 'tags',
        metadataPath: 'meta',
      },
    });

    const normalized = adaptInboundEvent({
      source,
      rawBody: Buffer.from(
        JSON.stringify({
          user: { name: 'Alice', phone: '+8613800000000' },
          message: { subject: 'Hello', body: 'World' },
          meta: { sentAt: 1_700_000_000, sim: 'SIM-2' },
          tags: ['inbound'],
        }),
      ),
      nowMs: NOW_MS,
    });

    expect(normalized.sender).toEqual({ name: 'Alice', address: '+8613800000000' });
    expect(normalized.title).toBe('Hello');
    expect(normalized.content).toBe('World');
    expect(normalized.occurredAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(normalized.tags).toEqual(['inbound']);
    expect(normalized.metadata).toEqual({ sentAt: 1_700_000_000, sim: 'SIM-2' });
  });

  it('maps generic form payloads', () => {
    const source = testSource({
      type: 'generic_form',
      mapping: { senderAddressPath: 'from', contentPath: 'text' },
    });

    const normalized = adaptInboundEvent({
      source,
      rawBody: Buffer.from('from=10086&text=hello+form'),
      nowMs: NOW_MS,
    });

    expect(normalized.sender.address).toBe('10086');
    expect(normalized.content).toBe('hello form');
    expect(normalized.occurredAt).toBe(new Date(NOW_MS).toISOString());
  });

  it('maps generic plain text payloads', () => {
    const source = testSource({
      type: 'generic_text',
      title: 'Plain text hook',
      senderName: 'System',
    });

    const normalized = adaptInboundEvent({
      source,
      rawBody: Buffer.from('line one\nline two'),
      nowMs: NOW_MS,
    });

    expect(normalized.title).toBe('Plain text hook');
    expect(normalized.sender).toEqual({ name: 'System' });
    expect(normalized.content).toBe('line one\nline two');
  });

  it('passes a mail-collector CanonicalEvent through unchanged', () => {
    const source = testSource({ type: 'mail_collector' });
    const event = canonicalEventSchema.parse({
      schemaVersion: 1,
      eventId: 'evt-mail-1',
      idempotencyKey: 'mail-1:uid-9',
      sourceType: 'email',
      sourceKey: 'mail-account-1',
      occurredAt: '2026-12-11T01:00:00.000Z',
      receivedAt: '2026-12-11T01:00:01.000Z',
      sender: { address: 'sender@example.com' },
      title: 'Subject',
      content: 'Body',
      tags: ['email'],
      metadata: { uid: 9 },
    });

    const normalized = adaptInboundEvent({
      source,
      rawBody: Buffer.from(JSON.stringify(event)),
      nowMs: NOW_MS,
    });

    expect(normalized.eventId).toBe(event.eventId);
    expect(normalized.idempotencyKey).toBe(event.idempotencyKey);
    expect(normalized.sourceType).toBe('email');
    expect(normalized.content).toBe('Body');
    expect(normalized.metadata).toEqual({ uid: 9 });
  });

  it('returns a 400-friendly error when a required mapped field is missing', () => {
    const source = testSource({
      type: 'generic_json',
      mapping: { contentPath: 'message.body' },
    });

    expect(() =>
      adaptInboundEvent({
        source,
        rawBody: Buffer.from(JSON.stringify({ message: {} })),
        nowMs: NOW_MS,
      }),
    ).toThrow(AdapterError);
  });
});
