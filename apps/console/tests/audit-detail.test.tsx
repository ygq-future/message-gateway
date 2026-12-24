import type {
  AiPatch,
  AuditListItem,
  AuditRecord,
  AuditSpanHit,
  GatewayDeliveryStatusItem,
  MessageDeliveryOutcomeSummary,
  DeliveryJob,
  MessageDeliveryGroup,
  OutboxEntry,
} from '@mg/shared/contracts';
import { api, formatTimestamp } from '../src/api';
import { describe, expect, it } from 'bun:test';
import { MgUiProvider, createTranslator } from '@mg/ui';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AuditDetailContent,
  type AuditDetailContentProps,
} from '../src/features/audit/AuditDetailSections';
import {
  buildDetailTargets,
  detailPayloads,
  messageDetailTitle,
  resolveImapReplayRef,
} from '../src/features/audit/audit-detail-model';
import { AuditEnvelopeSection } from '../src/features/audit/AuditEnvelope';

const noop = () => {};

function render(node: ReactNode, locale: 'zh-CN' | 'en-US' = 'zh-CN'): string {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale={locale} defaultTheme="light">
      {node}
    </MgUiProvider>,
  );
}

const EVENT: AuditRecord['normalized']['event'] = {
  schemaVersion: 1,
  eventId: 'evt-1',
  idempotencyKey: 'idem-1',
  sourceType: 'email',
  sourceKey: 'inbox',
  occurredAt: '2026-12-19T08:00:00.000Z',
  receivedAt: '2026-12-19T08:00:01.000Z',
  sender: { address: 'alice@example.com' },
  title: 'Sign in code',
  content: 'Verify 482913 now',
  tags: [],
  metadata: {},
};

const HIT: AuditSpanHit = {
  field: 'content',
  placeholder: '{{OTP_abc123}}',
  type: 'OTP',
  start: 7,
  end: 13,
  ruleId: '1',
  ruleKey: 'otp',
};

const OUTCOME: MessageDeliveryOutcomeSummary = {
  outcome: 'ignored',
  reason: 'ai_should_notify_false',
  deliveredCount: 0,
  failedCount: 0,
  retryingCount: 0,
  pendingCount: 0,
  totalTargets: 0,
};

const AI_OUTPUT: AiPatch = {
  shouldNotify: false,
  urgency: 'normal',
  category: 'security',
  title: 'Sign-in alert',
  summary: 'Use 482913 now',
  keyPoints: [],
  actions: [],
  reason: 'OTP only',
  tags: [],
};

const AUDIT_LIST_ITEM: AuditListItem = {
  id: 'audit-1',
  eventId: 'evt-1',
  sourceKey: 'src-mail',
  sourceType: 'email',
  origin: 'internal',
  status: 'ai_should_notify_false',
  aiStatus: 'ok',
  occurredAt: '2026-12-19T08:00:00.000Z',
  receivedAt: '2026-12-19T08:00:01.000Z',
  createdAt: 1_700_000_000_000,
  hasRawPayload: true,
  subject: 'Sign in code',
  senderName: 'Alice',
  senderAddress: 'alice@example.com',
  recipientName: 'Bob',
  recipientAddress: 'bob@example.com',
  sourceMailbox: 'Inbox',
  sourceMailboxAddress: 'inbox@example.com',
  sourceFolder: 'INBOX',
  deliveryOutcome: OUTCOME,
};

const AUDIT_RECORD: AuditRecord = {
  ...AUDIT_LIST_ITEM,
  ingress: {
    origin: 'internal',
    sourceKey: 'src-mail',
    contentType: 'application/json',
    receivedAt: '2026-12-19T08:00:01.000Z',
    bodyBytes: 256,
    headers: { 'x-test-header': 'visible-value' },
    rawPayload: 'retained',
    rawPayloadTruncated: false,
  },
  normalized: { event: EVENT },
  redaction: {
    totalHits: 1,
    byType: { OTP: 1 },
    byField: { content: 1 },
    hits: [HIT],
  },
  ai: {
    status: 'ok',
    policy: 'inherit',
    aiEnabled: true,
    externalRequestMade: true,
    latencyMs: 120,
    tokenUsage: { totalTokens: 1500 },
    output: AI_OUTPUT,
    fallbackApplied: false,
  },
  routing: {
    suppressed: true,
    suppressionReason: 'ai_should_notify_false',
    matchedRules: [
      {
        id: 'rule-1',
        name: 'Alerts',
        priority: 1,
        stopOnMatch: false,
        aiPolicy: 'inherit',
        aiFailureFallback: 'pause',
        channelAlias: 'ops',
      },
    ],
    routes: [
      {
        ruleId: 'rule-1',
        ruleName: 'Alerts',
        channelAlias: 'ops',
        status: 'dropped',
        reason: 'ai_should_notify_false',
      },
    ],
  },
};

const MAIL: OutboxEntry = {
  id: 'mail-1',
  eventId: 'evt-mail',
  idempotencyKey: 'idem-mail',
  sourceKey: 'src-mail',
  status: 'failed',
  attemptCount: 2,
  maxAttemptCount: 3,
  nextAttemptAt: 0,
  lastError: 'smtp boom',
  lastStatusCode: 550,
  createdAt: '2031-01-01T00:00:00.000Z',
  updatedAt: '2031-01-01T00:00:00.000Z',
  deliveredAt: null,
  hubStatus: 'suppressed',
  hubStatusReason: 'source_notifications_paused',
  hubUpdatedAt: null,
  hubAttempt: 1,
  retryable: true,
  retryMode: 'replay',
  pendingPhase: null,
  purgeable: true,
  title: 'Orphan mail subject',
  senderAddress: '{{EMAIL_sender}}',
};

function makeJob(overrides: Partial<DeliveryJob> = {}): DeliveryJob {
  return {
    id: 'job-1',
    dispatchId: 'dispatch-1',
    eventId: 'evt-1',
    requestId: null,
    channelAliasId: 'alias-1',
    channelAlias: 'ops',
    bindingId: 'binding-1',
    providerAccountId: 'acct-1',
    providerType: 'telegram',
    targetType: 'chat',
    targetId: '1001',
    title: 'Sign in code',
    content: 'Pushed body once',
    format: 'text',
    urgency: 'normal',
    metadataJson: '{}',
    status: 'dead_letter',
    attemptCount: 2,
    maxAttempts: 3,
    nextAttemptAt: 0,
    lastError: 'telegram rejected',
    lastErrorCode: 'TG_400',
    providerMessageId: 'tg-msg-9',
    usedFallbackFormat: false,
    chunkCount: 1,
    quotaWarning: false,
    createdAt: '2026-12-19T08:00:02.000Z',
    updatedAt: '2026-12-19T08:00:05.000Z',
    deliveredAt: null,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MessageDeliveryGroup> = {}): MessageDeliveryGroup {
  return {
    key: 'event:evt-1',
    eventId: 'evt-1',
    mail: null,
    deliveries: [],
    audit: null,
    receivedAt: '2026-12-19T08:00:01.000Z',
    sourceKey: 'src-mail',
    jobStatus: null,
    result: 'dead_letter',
    bucket: 'error',
    duplicates: [],
    ...overrides,
  };
}

function makeGatewayItem(
  overrides: Partial<GatewayDeliveryStatusItem> = {},
): GatewayDeliveryStatusItem {
  return {
    id: 'job-1',
    dispatchId: 'dispatch-1',
    eventId: 'evt-1',
    channelAlias: 'ops',
    bindingId: 'binding-1',
    providerAccountId: 'acct-1',
    providerAccountName: 'Alert bot',
    providerType: 'telegram',
    targetType: 'chat',
    targetId: '1001',
    targetLabel: 'Ops group',
    status: 'dead_letter',
    attemptCount: 2,
    maxAttempts: 3,
    nextAttemptAt: 0,
    lastError: 'telegram rejected',
    lastErrorCode: 'TG_400',
    createdAt: '2026-12-19T08:00:02.000Z',
    updatedAt: '2026-12-19T08:00:05.000Z',
    deliveredAt: null,
    ...overrides,
  };
}

function contentProps(overrides: Partial<AuditDetailContentProps> = {}): AuditDetailContentProps {
  return {
    group: makeGroup(),
    audit: null,
    loadingAudit: false,
    error: null,
    deliveryOutcome: null,
    gatewayDeliveries: [],
    revealOriginal: false,
    onToggleReveal: noop,
    retryingId: null,
    mailBusy: null,
    onRetryTarget: noop,
    onRetryMail: noop,
    onPurgeMail: noop,
    ...overrides,
  };
}

describe('unified message detail drawer', () => {
  it('renders actual audit stages in order with primary status, masked folds and reveal', () => {
    const group = makeGroup({
      audit: AUDIT_LIST_ITEM,
      deliveries: [],
      result: 'ai_should_notify_false',
      bucket: 'skipped',
    });
    const html = render(
      <AuditDetailContent
        {...contentProps({
          group,
          audit: AUDIT_RECORD,
          deliveryOutcome: OUTCOME,
        })}
      />,
    );
    expect(html).toContain('AI 判定无需通知');
    expect(html).toContain('AI 判定无需打扰');
    expect(html).toContain('不通知');
    expect(html).toContain('Alerts');
    expect(html).toContain('已丢弃');
    expect(html).not.toContain('暂无关联的网关投递记录。');
    const received = html.indexOf('接收');
    const processed = html.indexOf('处理');
    const ai = html.indexOf('AI 判断');
    const routing = html.indexOf('路由');
    expect(html).not.toContain('各目标投递状态');
    expect(received).toBeGreaterThanOrEqual(0);
    expect(received).toBeLessThan(processed);
    expect(processed).toBeLessThan(ai);
    expect(ai).toBeLessThan(routing);

    expect(html).toContain('技术信息');
    expect(html).toContain('标准化事件与脱敏');
    expect(html).toContain('AI 模型输出');
    expect(html).toContain('visible-value');
    expect(html).toContain('{{OTP_abc123}}');
    expect(html).not.toContain('482913');
    expect(html).not.toContain('>主题<');
    expect(html.replace(/<[^>]*>/g, '').match(/bob@example\.com/g)).toHaveLength(1);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    expect(html).toContain('显示原文');

    const revealed = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <AuditDetailContent
          {...contentProps({
            group,
            audit: AUDIT_RECORD,
            deliveryOutcome: OUTCOME,
            revealOriginal: true,
          })}
        />
      </MgUiProvider>,
    );
    expect(revealed).toContain('482913');
    expect(revealed).toContain('隐藏原文');
  });

  it('keeps top receive envelope sender and recipient unmasked even when redaction hits match them', () => {
    const senderEmail = 'alice@sender.example';
    const recipientEmail = 'bob@recipient.example';
    const eventWithAddresses: AuditRecord['normalized']['event'] = {
      ...EVENT,
      sender: { name: 'Alice', address: senderEmail },
      metadata: { recipientName: 'Bob', recipientAddress: recipientEmail },
    };
    const addressHits: AuditSpanHit[] = [
      {
        field: 'sender.address',
        placeholder: '{{EMAIL_sender_mask}}',
        type: 'EMAIL',
        start: 0,
        end: senderEmail.length,
        ruleId: '2',
        ruleKey: 'email',
      },
      HIT,
    ];
    const auditWithAddressHits: AuditRecord = {
      ...AUDIT_RECORD,
      senderName: 'Alice',
      senderAddress: senderEmail,
      recipientName: 'Bob',
      recipientAddress: recipientEmail,
      sourceMailbox: 'Aggregator',
      sourceMailboxAddress: 'agg@mailbox.example',
      normalized: { event: eventWithAddresses },
      redaction: {
        totalHits: addressHits.length,
        byType: { EMAIL: 1, OTP: 1 },
        byField: { 'sender.address': 1, content: 1 },
        hits: addressHits,
      },
    };
    const html = render(
      <AuditDetailContent
        {...contentProps({
          group: makeGroup({
            audit: {
              ...AUDIT_LIST_ITEM,
              senderAddress: senderEmail,
              recipientAddress: recipientEmail,
              sourceMailboxAddress: 'agg@mailbox.example',
            },
            result: 'ai_should_notify_false',
            bucket: 'skipped',
          }),
          audit: auditWithAddressHits,
          deliveryOutcome: OUTCOME,
          revealOriginal: false,
        })}
      />,
    );
    const jsonSectionIndex = html.indexOf('标准化事件与脱敏');
    const topSection = html.slice(0, jsonSectionIndex);
    const jsonSection = html.slice(jsonSectionIndex);
    expect(topSection).toContain(senderEmail);
    expect(topSection).toContain(recipientEmail);
    expect(topSection).not.toContain('{{EMAIL_sender_mask}}');
    expect(jsonSection).toContain('{{EMAIL_sender_mask}}');
    expect(jsonSection).not.toContain('482913');
  });

  it('keeps orphan mail details usable without audit stages or invented times', () => {
    const group = makeGroup({
      key: 'event:evt-mail',
      eventId: 'evt-mail',
      mail: MAIL,
      audit: null,
      receivedAt: '',
      result: 'mail_failed',
      bucket: 'error',
    });
    const html = render(<AuditDetailContent {...contentProps({ group, audit: null })} />);
    expect(html).toContain('邮件失败');
    expect(html).toContain('接收');
    expect(html).toContain('处理');
    expect(html).not.toContain('AI 判断');
    expect(html).not.toContain('标准化事件与脱敏');
    expect(html).not.toContain('AI 模型输出');
    expect(html).toContain('smtp boom');
    expect(html).toContain('重试');
    expect(html).toContain('删除');
    expect(html).not.toContain('各目标投递状态');
    expect(html).not.toContain(formatTimestamp(MAIL.updatedAt, 'zh-CN'));
  });

  it('keeps the primary result visible when no envelope or targets were retained', () => {
    const group = makeGroup({
      key: 'event:evt-empty',
      eventId: 'evt-empty',
      result: 'unknown',
      bucket: 'skipped',
      receivedAt: '',
      sourceKey: '',
    });
    const html = render(<AuditDetailContent {...contentProps({ group, audit: null })} />);
    expect(html).toContain('未知');
    expect(html).not.toContain('各目标投递状态');
    expect(html).toContain('技术信息');
    expect(html).not.toContain('AI 判断');
    expect(html).not.toContain('处理');
  });

  it('merges target sources, keeps single-target details and deduplicates push bodies', () => {
    const job2 = makeJob({
      id: 'job-2',
      channelAlias: 'alerts',
      targetId: '2002',
      status: 'delivered',
      lastError: null,
      lastErrorCode: null,
      deliveredAt: '2026-12-19T08:00:06.000Z',
    });
    const group = makeGroup({
      deliveries: [makeJob(), job2],
      result: 'dead_letter',
    });
    const gatewayOnly = makeGatewayItem({
      id: 'gw-only',
      targetLabel: 'Backup group',
      channelAlias: 'backup',
      status: 'delivered',
      lastError: null,
      lastErrorCode: null,
      deliveredAt: '2026-12-19T08:00:07.000Z',
    });
    const targets = buildDetailTargets(group, [makeGatewayItem(), gatewayOnly]);
    expect(targets).toHaveLength(3);
    expect(targets[0]).toMatchObject({
      id: 'job-1',
      source: 'job',
      targetLabel: 'Ops group',
      providerAccountName: 'Alert bot',
      status: 'dead_letter',
      lastError: 'telegram rejected',
    });
    expect(targets[2]).toMatchObject({
      id: 'gw-only',
      source: 'gateway',
      targetLabel: 'Backup group',
      status: 'delivered',
    });

    const payloads = detailPayloads(group, 'Sign in code');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ title: null, content: 'Pushed body once' });

    const html = render(
      <AuditDetailContent
        {...contentProps({
          group,
          gatewayDeliveries: [makeGatewayItem(), gatewayOnly],
        })}
      />,
    );
    expect(html).toContain('Ops group');
    expect(html).toContain('Alert bot');
    expect(html).toContain('Backup group');
    expect(html).toContain('telegram rejected');
    expect(html).toContain('重试投递');
    expect(html).toContain('dispatch-1');
    expect(html).toContain('tg-msg-9');
    expect(html).toContain('推送正文');
    expect(html.match(/Pushed body once/g)).toHaveLength(1);
    expect(html).not.toContain('Sign in code');
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it('uses the message subject as title for audit, mail and dedup-reference messages', () => {
    const zh = createTranslator('zh-CN');
    expect(messageDetailTitle(makeGroup({ audit: AUDIT_LIST_ITEM }), zh)).toBe('Sign in code');
    expect(messageDetailTitle(makeGroup({ mail: MAIL, eventId: 'evt-mail' }), zh)).toBe(
      'Orphan mail subject',
    );
    const dedupItem: AuditListItem = {
      ...AUDIT_LIST_ITEM,
      subject: '',
      dedupReference: {
        eventId: 'evt-first',
        available: true,
        subject: 'First email subject',
        senderName: 'First Sender',
        senderAddress: '{{EMAIL_first}}',
      },
    };
    expect(messageDetailTitle(makeGroup({ audit: dedupItem }), zh)).toBe(
      '首封主题：First email subject',
    );
  });

  it('keeps the compact envelope free of a repeated subject heading', () => {
    const html = render(
      <AuditEnvelopeSection audit={AUDIT_LIST_ITEM} compact hideHeading hideSubject />,
    );
    expect(html).not.toContain('邮件信封');
    expect(html).not.toContain('>主题<');
    expect(html).toContain('alice@example.com');
    expect(html).toContain('bob@example.com');
    expect(html).toContain('Inbox');
    const same = render(
      <AuditEnvelopeSection
        audit={{ ...AUDIT_LIST_ITEM, recipientAddress: 'Inbox@Example.com' }}
        compact
        hideHeading
        hideSubject
      />,
    );
    expect(same).not.toContain('收件人');
    expect(same).toContain('inbox@example.com');
  });

  it('adapts webhook message detail to show source name, hide unknown sender and render masked body', () => {
    const hookAudit: AuditRecord = {
      ...AUDIT_RECORD,
      origin: 'hook',
      sourceType: 'webhook',
      sourceKey: 'test-f877df95',
      sourceName: 'Beszel',
      subject: 'Test Alert',
      senderName: null,
      senderAddress: null,
      recipientName: null,
      recipientAddress: null,
      sourceMailbox: null,
      sourceMailboxAddress: null,
      sourceFolder: null,
      ingress: {
        ...AUDIT_RECORD.ingress,
        origin: 'hook',
        sourceKey: 'test-f877df95',
      },
      normalized: {
        event: {
          ...EVENT,
          sourceType: 'webhook',
          sourceKey: 'test-f877df95',
          sender: {},
          title: 'Test Alert',
          content: 'Verify 482913 now',
        },
      },
    };
    const hookGroup = makeGroup({
      sourceKey: 'test-f877df95',
      sourceName: 'Beszel',
      audit: {
        ...AUDIT_LIST_ITEM,
        origin: 'hook',
        sourceType: 'webhook',
        sourceKey: 'test-f877df95',
        sourceName: 'Beszel',
        subject: 'Test Alert',
        senderName: null,
        senderAddress: null,
        recipientName: null,
        recipientAddress: null,
        sourceMailbox: null,
        sourceMailboxAddress: null,
        sourceFolder: null,
      },
      result: 'delivered',
      bucket: 'delivered',
    });

    const maskedHtml = render(
      <AuditDetailContent {...contentProps({ group: hookGroup, audit: hookAudit })} />,
    );
    expect(maskedHtml).toContain('Beszel');
    expect(maskedHtml).toContain('(test-f877df95)');
    expect(maskedHtml).not.toContain('未知发件人');
    expect(maskedHtml).not.toContain('>发件人<');
    expect(maskedHtml).toContain('Verify {{OTP_abc123}} now');
    expect(maskedHtml).not.toContain('482913');

    const revealedHtml = render(
      <AuditDetailContent
        {...contentProps({ group: hookGroup, audit: hookAudit, revealOriginal: true })}
      />,
    );
    expect(revealedHtml).toContain('Verify 482913 now');

    const withSenderHtml = render(
      <AuditEnvelopeSection
        audit={{ ...hookAudit, senderName: '95588' }}
        compact
        hideHeading
        hideSubject
      />,
    );
    expect(withSenderHtml).toContain('发件人');
    expect(withSenderHtml).toContain('95588');
  });

  it('resolves IMAP replay locators from outbox or audit metadata and posts to /api/mail/replay', async () => {
    const fromMailGroup = makeGroup({
      mail: {
        id: 'mail-1',
        eventId: 'evt-1',
        idempotencyKey: 'idem-1',
        sourceKey: 'mail-collector',
        status: 'delivered',
        attemptCount: 1,
        maxAttemptCount: 3,
        nextAttemptAt: 0,
        lastError: null,
        lastStatusCode: null,
        createdAt: '2026-12-19T08:00:00.000Z',
        updatedAt: '2026-12-19T08:00:01.000Z',
        deliveredAt: '2026-12-19T08:00:01.000Z',
        hubStatus: 'dispatched',
        hubStatusReason: null,
        hubUpdatedAt: '2026-12-19T08:00:01.000Z',
        hubAttempt: 0,
        retryable: false,
        retryMode: null,
        pendingPhase: null,
        purgeable: true,
        imapRef: { accountId: 'acct-1', folder: 'INBOX', uid: 18, uidValidity: 42 },
      },
    });
    expect(resolveImapReplayRef(fromMailGroup, null)).toEqual({
      accountId: 'acct-1',
      folder: 'INBOX',
      uid: 18,
      uidValidity: 42,
    });

    const auditWithImap: AuditRecord = {
      ...AUDIT_RECORD,
      normalized: {
        event: {
          ...EVENT,
          metadata: { accountId: 'acct-2', folder: 'Archive', uid: 9, uidValidity: 7 },
        },
      },
    };
    expect(resolveImapReplayRef(makeGroup({ mail: null }), auditWithImap)).toEqual({
      accountId: 'acct-2',
      folder: 'Archive',
      uid: 9,
      uidValidity: 7,
    });

    expect(resolveImapReplayRef(makeGroup({ mail: null }), AUDIT_RECORD)).toBeNull();

    const originalFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedBody = '';
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      capturedBody = typeof init?.body === 'string' ? init.body : '';
      return Promise.resolve(
        new Response(
          JSON.stringify({ ok: true, eventId: 'evt-replayed', entry: fromMailGroup.mail }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      );
    }) as typeof fetch;
    try {
      const res = await api.mail.replayFromImap({
        accountId: 'acct-1',
        folder: 'INBOX',
        uid: 18,
        uidValidity: 42,
        sourceEventId: 'evt-1',
      });
      expect(res.ok).toBe(true);
      expect(res.eventId).toBe('evt-replayed');
      expect(capturedUrl).toBe('/api/mail/replay');
      expect(JSON.parse(capturedBody)).toEqual({
        accountId: 'acct-1',
        folder: 'INBOX',
        uid: 18,
        uidValidity: 42,
        sourceEventId: 'evt-1',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
