import { describe, expect, it } from 'bun:test';
import {
  CANONICAL_EVENT_SCHEMA_VERSION,
  canonicalEventSchema,
  channelAliasListResponseSchema,
  channelAliasSummarySchema,
  eventIngestResponseSchema,
  pushDispatchRequestSchema,
  pushDispatchResponseSchema,
} from '../index';

describe('@mg/shared HTTP contracts (Zod v4)', () => {
  describe('canonicalEventSchema', () => {
    const validEvent = {
      schemaVersion: CANONICAL_EVENT_SCHEMA_VERSION,
      eventId: 'evt_01JXYZ0001',
      idempotencyKey: 'mail:acc-1:INBOX:12345:67',
      sourceType: 'email' as const,
      sourceKey: 'qq-primary',
      occurredAt: '2026-12-10T08:15:30+08:00',
      receivedAt: '2026-12-10T00:15:32.120Z',
      sender: {
        name: 'GitHub',
        address: 'notifications@github.com',
      },
      title: 'Security alert for repository',
      content: 'Verification code is 482910.',
    };

    it('validates a complete CanonicalEvent v1 fixture and applies defaults for tags/metadata', () => {
      const parsed = canonicalEventSchema.parse(validEvent);
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.sourceType).toBe('email');
      expect(parsed.sender.address).toBe('notifications@github.com');
      expect(parsed.tags).toEqual([]);
      expect(parsed.metadata).toEqual({});
    });

    it('rejects wrong schemaVersion, unknown sourceType, and invalid ISO timestamps with clear issues', () => {
      const result = canonicalEventSchema.safeParse({
        ...validEvent,
        schemaVersion: 2,
        sourceType: 'carrier_pigeon',
        occurredAt: 'not-a-timestamp',
        eventId: '',
      });
      expect(result.success).toBe(false);
      if (result.success) return;

      const paths = result.error.issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('schemaVersion');
      expect(paths).toContain('sourceType');
      expect(paths).toContain('occurredAt');
      expect(paths).toContain('eventId');
    });

    it('validates event ingest responses for accepted and deduplicated events', () => {
      const accepted = eventIngestResponseSchema.parse({
        ok: true,
        eventId: 'evt_1',
        idempotencyKey: 'k1',
        status: 'accepted',
      });
      expect(accepted.status).toBe('accepted');

      const bad = eventIngestResponseSchema.safeParse({
        ok: true,
        eventId: 'evt_1',
        idempotencyKey: 'k1',
        status: 'dropped',
      });
      expect(bad.success).toBe(false);
    });
  });

  describe('pushDispatchRequestSchema & pushDispatchResponseSchema', () => {
    it('validates a dispatch request and populates default schemaVersion, format, urgency, and metadata', () => {
      const parsed = pushDispatchRequestSchema.parse({
        dispatchId: 'dsp_01',
        eventId: 'evt_01',
        channelAlias: 'otp_fast',
        title: 'OTP Alert',
        content: 'Your code is 123456',
      });

      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.format).toBe('markdown');
      expect(parsed.urgency).toBe('normal');
      expect(parsed.metadata).toEqual({});
    });

    it('rejects empty content, missing channelAlias, and invalid urgency/format values', () => {
      const result = pushDispatchRequestSchema.safeParse({
        dispatchId: '',
        channelAlias: '',
        content: '',
        format: 'html',
        urgency: 'urgent',
      });
      expect(result.success).toBe(false);
      if (result.success) return;

      const paths = result.error.issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('dispatchId');
      expect(paths).toContain('channelAlias');
      expect(paths).toContain('content');
      expect(paths).toContain('format');
      expect(paths).toContain('urgency');
    });

    it('validates dispatch receipts and rejects negative counts', () => {
      const ok = pushDispatchResponseSchema.parse({
        ok: true,
        dispatchId: 'dsp_01',
        channelAlias: 'important_alert',
        acceptedCount: 2,
        deliveries: [
          {
            bindingId: 'bind_qq_1',
            deliveryJobId: 'job_1',
            providerType: 'qq_official',
            status: 'queued',
          },
          {
            bindingId: 'bind_tg_1',
            deliveryJobId: 'job_2',
            providerType: 'telegram',
            status: 'deduplicated',
          },
        ],
      });
      expect(ok.deduplicatedCount).toBe(0);
      expect(ok.deliveries).toHaveLength(2);

      const bad = pushDispatchResponseSchema.safeParse({
        ok: true,
        dispatchId: 'dsp_01',
        channelAlias: 'important_alert',
        acceptedCount: -1,
        deliveries: [],
      });
      expect(bad.success).toBe(false);
    });
  });

  describe('channelAliasSummarySchema', () => {
    it('validates channel alias summaries and list envelopes', () => {
      const summary = channelAliasSummarySchema.parse({
        alias: 'important_alert',
        displayName: 'Important Alerts',
        description: 'Direct push to QQ + Telegram',
        enabled: true,
        bindingCount: 2,
        providers: ['qq_official', 'telegram'],
      });
      expect(summary.providers).toEqual(['qq_official', 'telegram']);

      const list = channelAliasListResponseSchema.parse({
        ok: true,
        channels: [summary],
      });
      expect(list.channels).toHaveLength(1);
    });

    it('rejects invalid provider types, negative binding counts, and missing display names', () => {
      const result = channelAliasSummarySchema.safeParse({
        alias: 'alerts',
        displayName: '',
        enabled: 'yes',
        bindingCount: -2,
        providers: ['slack'],
      });
      expect(result.success).toBe(false);
      if (result.success) return;

      const paths = result.error.issues.map((issue) => issue.path.join('.'));
      expect(paths).toContain('displayName');
      expect(paths).toContain('enabled');
      expect(paths).toContain('bindingCount');
      expect(paths).toContain('providers.0');
    });

    it('describes readable delivery targets and defaults them to an empty list', () => {
      const legacy = channelAliasSummarySchema.parse({
        alias: 'alerts',
        displayName: 'Alerts',
        enabled: true,
        bindingCount: 0,
      });
      expect(legacy.targets).toEqual([]);

      const summary = channelAliasSummarySchema.parse({
        alias: 'alerts',
        displayName: 'Alerts',
        enabled: true,
        bindingCount: 1,
        providers: ['telegram'],
        targets: [
          {
            targetType: 'chat',
            targetId: '-100200',
            label: null,
            providerType: 'telegram',
            accountName: 'Ops TG Bot',
          },
        ],
      });
      expect(summary.targets[0]).toEqual({
        targetType: 'chat',
        targetId: '-100200',
        label: null,
        providerType: 'telegram',
        accountName: 'Ops TG Bot',
      });

      // An unknown target kind or provider cannot enter the discovery payload.
      const invalid = channelAliasSummarySchema.safeParse({
        alias: 'alerts',
        displayName: 'Alerts',
        enabled: true,
        bindingCount: 1,
        targets: [
          { targetType: 'channel', targetId: 'x', providerType: 'slack', accountName: 'a' },
        ],
      });
      expect(invalid.success).toBe(false);
    });
  });
});
