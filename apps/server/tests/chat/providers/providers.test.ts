import { afterEach, describe, expect, it } from 'bun:test';
import {
  DEFAULT_GATEWAY_SETTINGS,
  incrementDailyQuotaCounter,
  openChatGatewayDatabase,
  providerAccounts,
  quotaCounters,
  type ChatGatewayDbHandle,
} from '../../../src/chat/db';
import {
  PushDeliveryError,
  QqOfficialPushProvider,
  TelegramPushProvider,
  applyVerificationCodeFormat,
  type FetchLike,
  type FetchWithProxyInit,
  type ProviderAccountRuntime,
  type PushContentFormatter,
  type PushMessagePayload,
  type QqOfficialAccountConfig,
  type QqOfficialAccountSecret,
  type TelegramAccountConfig,
  type TelegramAccountSecret,
} from '../../../src/chat/providers';

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  proxy?: string;
}

const openHandles: ChatGatewayDbHandle[] = [];

afterEach(() => {
  while (openHandles.length > 0) {
    openHandles.pop()?.close();
  }
});

function createRecordingFetch(handler: (req: RecordedRequest) => Response | Promise<Response>): {
  fetch: FetchLike;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchImpl: FetchLike = async (input, init?: FetchWithProxyInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    let body: unknown = undefined;
    if (typeof init?.body === 'string' && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const recorded: RecordedRequest = {
      url,
      method,
      headers,
      body,
      proxy: init?.proxy,
    };
    requests.push(recorded);
    return handler(recorded);
  };
  return { fetch: fetchImpl, requests };
}

function makeQqAccount(
  id: string,
  appId: string,
  appSecret: string,
  overrides?: Partial<QqOfficialAccountConfig>,
): ProviderAccountRuntime<QqOfficialAccountConfig, QqOfficialAccountSecret> {
  return {
    id,
    providerType: 'qq_official',
    name: `QQ Bot ${appId}`,
    enabled: true,
    proxyMode: 'inherit',
    proxyUrl: null,
    config: {
      appId,
      ...overrides,
    },
    secret: {
      appSecret,
    },
  };
}

function makeTelegramAccount(
  id: string,
  botToken: string,
  overrides?: Partial<TelegramAccountConfig>,
): ProviderAccountRuntime<TelegramAccountConfig, TelegramAccountSecret> {
  return {
    id,
    providerType: 'telegram',
    name: `TG Bot ${id}`,
    enabled: true,
    proxyMode: 'inherit',
    proxyUrl: null,
    config: {
      ...overrides,
    },
    secret: {
      botToken,
    },
  };
}

function makeMessage(overrides?: Partial<PushMessagePayload>): PushMessagePayload {
  return {
    dispatchId: 'disp-1',
    deliveryJobId: 'job-1',
    title: 'Server Alert',
    content: 'CPU reached **95%** on node-1',
    format: 'markdown',
    urgency: 'high',
    metadata: {},
    ...overrides,
  };
}

describe('QqOfficialPushProvider (multi-account)', () => {
  it('caches access_token per account, refreshes 60s early, isolates multiple QQ bots, and tracks daily quotas + warning flag', async () => {
    const db = openChatGatewayDatabase(':memory:');
    openHandles.push(db);
    const nowIso = '2026-12-10T02:00:00.000Z';
    // Seed both QQ accounts in DB to satisfy quota_counters FK
    db.db
      .insert(providerAccounts)
      .values([
        {
          id: 'qq-acc-a',
          providerType: 'qq_official',
          name: 'QQ Bot A',
          enabled: true,
          configJson: JSON.stringify({ appId: '100001' }),
          secretEnc: 'enc-a',
          proxyUrl: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'qq-acc-b',
          providerType: 'qq_official',
          name: 'QQ Bot B',
          enabled: true,
          configJson: JSON.stringify({ appId: '100002' }),
          secretEnc: 'enc-b',
          proxyUrl: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    let nowMs = Date.parse('2026-12-10T02:00:00.000Z');
    let tokenCounterA = 0;
    let tokenCounterB = 0;

    const { fetch, requests } = createRecordingFetch((req) => {
      if (req.url.endsWith('/app/getAppAccessToken')) {
        const body = req.body as { appId: string; clientSecret: string };
        if (body.appId === '100001') {
          tokenCounterA += 1;
          return Response.json({
            access_token: `token-A-${tokenCounterA}`,
            expires_in: '300',
          });
        }
        tokenCounterB += 1;
        return Response.json({
          access_token: `token-B-${tokenCounterB}`,
          expires_in: 300,
        });
      }
      if (req.url.includes('/v2/users/') || req.url.includes('/v2/groups/')) {
        return Response.json({
          id: `qq-msg-${requests.length}`,
          timestamp: '2026-12-10T10:00:00+08:00',
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const provider = new QqOfficialPushProvider({
      fetch,
      now: () => nowMs,
      recordQuota: (input) => incrementDailyQuotaCounter(db, input),
    });

    const accA = makeQqAccount('qq-acc-a', '100001', 'secret-a', {
      dailyQuotaLimit: 1000,
      dailyQuotaWarningThreshold: 2,
    });
    const accB = makeQqAccount('qq-acc-b', '100002', 'secret-b', {
      dailyQuotaLimit: 1000,
      dailyQuotaWarningThreshold: 2,
    });

    // 1. First send on Bot A -> fetches token-A-1, sends msg_type=2 to C2C
    const res1 = await provider.send({
      account: accA,
      targetType: 'c2c',
      targetId: 'USER_OPENID_1',
      message: makeMessage(),
      proxyUrl: 'http://127.0.0.1:7890',
      settings: DEFAULT_GATEWAY_SETTINGS,
    });
    expect(res1.usedFallbackFormat).toBe(false);
    expect(res1.quota?.sentCount).toBe(1);
    expect(res1.quota?.dailyLimit).toBe(1000);
    expect(res1.quota?.warningTriggered).toBe(false);
    expect(tokenCounterA).toBe(1);

    const firstMsgReq = requests[1];
    expect(firstMsgReq?.url).toBe('https://api.bot.qq.com/v2/users/USER_OPENID_1/messages');
    expect(firstMsgReq?.headers.authorization).toBe('QQBot token-A-1');
    expect(firstMsgReq?.proxy).toBe('http://127.0.0.1:7890');
    expect(firstMsgReq?.body).toEqual({
      msg_type: 2,
      markdown: { content: '### Server Alert\n\nCPU reached **95%** on node-1' },
    });

    // 2. Second send on Bot A 200s later (still >60s before 300s expiry) -> reuses token-A-1, triggers warning at count=2
    nowMs += 200_000;
    const res2 = await provider.send({
      account: accA,
      targetType: 'c2c',
      targetId: 'USER_OPENID_1',
      message: makeMessage({ content: 'Second notice' }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });
    expect(tokenCounterA).toBe(1);
    expect(res2.quota?.sentCount).toBe(2);
    expect(res2.quota?.warningTriggered).toBe(true);

    // 3. Send on Bot B to a group -> independent token-B-1 and independent quota row
    const resB = await provider.send({
      account: accB,
      targetType: 'group',
      targetId: 'GROUP_OPENID_9',
      message: makeMessage({ title: undefined, content: 'Group ping' }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });
    expect(tokenCounterB).toBe(1);
    expect(resB.quota?.sentCount).toBe(1);
    expect(resB.quota?.warningTriggered).toBe(false);
    const botBMsgReq = requests.at(-1);
    expect(botBMsgReq?.url).toBe('https://api.bot.qq.com/v2/groups/GROUP_OPENID_9/messages');
    expect(botBMsgReq?.headers.authorization).toBe('QQBot token-B-1');

    // 4. Advance to 245s (55s left < 60s early refresh buffer) -> Bot A refreshes to token-A-2, Bot B stays cached!
    nowMs += 45_000;
    await provider.send({
      account: accA,
      targetType: 'c2c',
      targetId: 'USER_OPENID_1',
      message: makeMessage({ content: 'After early refresh window' }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });
    expect(tokenCounterA).toBe(2);
    expect(requests.at(-1)?.headers.authorization).toBe('QQBot token-A-2');

    await provider.send({
      account: accB,
      targetType: 'group',
      targetId: 'GROUP_OPENID_9',
      message: makeMessage({ content: 'Bot B still cached' }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });
    expect(tokenCounterB).toBe(1);
    expect(requests.at(-1)?.headers.authorization).toBe('QQBot token-B-1');

    const rows = db.db.select().from(quotaCounters).all();
    expect(rows).toHaveLength(2);
  });

  it('automatically falls back from msg_type=2 Markdown to msg_type=0 plain text on format/permission error', async () => {
    const { fetch, requests } = createRecordingFetch((req) => {
      if (req.url.endsWith('/app/getAppAccessToken')) {
        return Response.json({ access_token: 'tok-fallback', expires_in: 7200 });
      }
      const body = req.body as { msg_type: number };
      if (body.msg_type === 2) {
        return Response.json({ code: 304036, message: 'no markdown permission' }, { status: 403 });
      }
      return Response.json({ id: 'qq-plain-id-1' });
    });

    const provider = new QqOfficialPushProvider({ fetch });
    const result = await provider.send({
      account: makeQqAccount('qq-fb', '100009', 'sec-fb'),
      targetType: 'c2c',
      targetId: 'USER_FB',
      message: makeMessage({
        title: 'OTP',
        content:
          'Code: **482910** [确认验证 · example.org](https://example.org/confirm?a=1) \\[fake](https://evil.example)',
      }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    expect(result.usedFallbackFormat).toBe(true);
    expect(result.providerMessageId).toBe('qq-plain-id-1');
    expect(requests).toHaveLength(3);
    expect(requests[1]?.body).toEqual({
      msg_type: 2,
      markdown: {
        content:
          '### OTP\n\nCode: **482910** [确认验证 · example.org](https://example.org/confirm?a=1) \\[fake](https://evil.example)',
      },
    });
    expect(requests[2]?.body).toEqual({
      msg_type: 0,
      content:
        'OTP\nCode: **482910** 确认验证 · example.org: https://example.org/confirm?a=1 \\[fake](https://evil.example)',
    });
  });

  it('retries once with a fresh access_token when QQ message endpoint rejects with 401', async () => {
    let tokenSeq = 0;
    const { fetch, requests } = createRecordingFetch((req) => {
      if (req.url.endsWith('/app/getAppAccessToken')) {
        tokenSeq += 1;
        return Response.json({ access_token: `tok-${tokenSeq}`, expires_in: 7200 });
      }
      if (req.headers.authorization === 'QQBot tok-1') {
        return Response.json({ code: 11244, message: 'token expired' }, { status: 401 });
      }
      return Response.json({ id: 'qq-after-refresh' });
    });

    const provider = new QqOfficialPushProvider({ fetch });
    const result = await provider.send({
      account: makeQqAccount('qq-401', '100010', 'sec-401'),
      targetType: 'group',
      targetId: 'GRP_401',
      message: makeMessage({ format: 'text', title: undefined, content: 'Hello' }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    expect(tokenSeq).toBe(2);
    expect(result.providerMessageId).toBe('qq-after-refresh');
    expect(requests.at(-1)?.headers.authorization).toBe('QQBot tok-2');
  });
});

describe('TelegramPushProvider (multi-account)', () => {
  it('converts Markdown to MarkdownV2, splits >3800-char messages across chunks, and supports multiple TG bots + proxies', async () => {
    let msgId = 100;
    const { fetch, requests } = createRecordingFetch(() => {
      msgId += 1;
      return Response.json({ ok: true, result: { message_id: msgId } });
    });

    const provider = new TelegramPushProvider({ fetch });
    const botA = makeTelegramAccount('tg-a', '111111:SECRET_TOKEN_A');
    const botB = makeTelegramAccount('tg-b', '222222:SECRET_TOKEN_B', {
      disableWebPagePreview: true,
    });

    // 1. Short Markdown message on Bot A -> single MarkdownV2 message
    const shortRes = await provider.send({
      account: botA,
      targetType: 'chat',
      targetId: '987654321',
      message: makeMessage({
        title: 'Deploy v1.2.3',
        content: 'Status: **OK** — check [docs](https://example.com/v1.2).',
      }),
      proxyUrl: 'http://127.0.0.1:10808',
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    expect(shortRes.chunkCount).toBe(1);
    expect(shortRes.usedFallbackFormat).toBe(false);
    expect(shortRes.providerMessageId).toBe('101');
    expect(requests[0]?.url).toBe(
      'https://api.telegram.org/bot111111%3ASECRET_TOKEN_A/sendMessage',
    );
    expect(requests[0]?.proxy).toBe('http://127.0.0.1:10808');
    const firstBody = requests[0]?.body as {
      chat_id: string;
      text: string;
      parse_mode?: string;
    };
    expect(firstBody.chat_id).toBe('987654321');
    expect(firstBody.parse_mode).toBe('MarkdownV2');
    expect(firstBody.text).toContain('Deploy v1\\.2\\.3');
    expect(firstBody.text).toContain('*OK*');

    // 2. Long >3800-char Markdown message on Bot B -> smart multi-chunk splitting <= 3800 chars each
    const paragraph =
      'Section update: system metrics nominal across eu-west-1 and ap-east-1 clusters with latency 12.5ms.\n';
    const longContent = Array.from(
      { length: 85 },
      (_, idx) => `Line ${idx + 1}: ${paragraph}`,
    ).join('\n');
    expect(longContent.length).toBeGreaterThan(7000);

    const reqCountBefore = requests.length;
    const longRes = await provider.send({
      account: botB,
      targetType: 'chat',
      targetId: '-1001234567890',
      message: makeMessage({ title: undefined, content: longContent }),
      proxyUrl: 'https://proxy.internal:8443',
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    const chunkRequests = requests.slice(reqCountBefore);
    expect(longRes.usedFallbackFormat).toBe(false);
    expect(longRes.chunkCount).toBe(chunkRequests.length);
    expect(longRes.chunkCount).toBeGreaterThanOrEqual(3);
    for (const chunkReq of chunkRequests) {
      expect(chunkReq.url).toBe('https://api.telegram.org/bot222222%3ASECRET_TOKEN_B/sendMessage');
      expect(chunkReq.proxy).toBe('https://proxy.internal:8443');
      const payload = chunkReq.body as {
        text: string;
        parse_mode?: string;
        disable_web_page_preview?: boolean;
      };
      expect(payload.parse_mode).toBe('MarkdownV2');
      expect(payload.disable_web_page_preview).toBe(true);
      expect(payload.text.length).toBeGreaterThan(0);
      expect(payload.text.length).toBeLessThanOrEqual(3800);
    }
  });

  it("automatically falls back to plain text on Telegram 400 can't parse entities error", async () => {
    const { fetch, requests } = createRecordingFetch((req) => {
      const body = req.body as { parse_mode?: string };
      if (body.parse_mode === 'MarkdownV2') {
        return Response.json(
          {
            ok: false,
            error_code: 400,
            description: "Bad Request: can't parse entities: Can't find end of Bold entity",
          },
          { status: 400 },
        );
      }
      return Response.json({ ok: true, result: { message_id: 777 } });
    });

    const provider = new TelegramPushProvider({ fetch });
    const res = await provider.send({
      account: makeTelegramAccount('tg-fb', '333333:FALLBACK_SECRET'),
      targetType: 'chat',
      targetId: '42',
      message: makeMessage({
        title: 'Notice',
        content: 'Raw *unclosed_markdown [打开链接 · example.org](https://example.org/a%28b%29)',
      }),
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    expect(res.usedFallbackFormat).toBe(true);
    expect(res.providerMessageId).toBe('777');
    expect(res.chunkCount).toBe(1);
    expect(requests).toHaveLength(2);
    const firstAttempt = requests[0]?.body as { parse_mode?: string } | undefined;
    const secondAttempt = requests[1]?.body as { parse_mode?: string; text?: string } | undefined;
    expect(firstAttempt?.parse_mode).toBe('MarkdownV2');
    expect(secondAttempt?.parse_mode).toBeUndefined();
    expect(secondAttempt?.text).toBe(
      'Notice\nRaw *unclosed_markdown 打开链接 · example.org: https://example.org/a%28b%29',
    );
  });
  it('redacts Telegram bot token from network error messages', async () => {
    const provider = new TelegramPushProvider({
      fetch: () =>
        Promise.reject(
          new Error(
            'connect ECONNREFUSED https://api.telegram.org/bot999999:SUPER_SECRET_XYZ/sendMessage',
          ),
        ),
    });

    let caught: unknown;
    try {
      await provider.send({
        account: makeTelegramAccount('tg-net', '999999:SUPER_SECRET_XYZ'),
        targetType: 'chat',
        targetId: '42',
        message: makeMessage({ format: 'text' }),
        proxyUrl: null,
        settings: DEFAULT_GATEWAY_SETTINGS,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PushDeliveryError);
    if (!(caught instanceof PushDeliveryError)) return;
    expect(caught.retryable).toBe(true);
    expect(caught.message).not.toContain('SUPER_SECRET_XYZ');
    expect(caught.message).toContain('/bot<redacted>');
  });

  it('renders OTP codes as tap-to-copy inline code on Telegram MarkdownV2 and plain digits on fallback', async () => {
    const { fetch, requests } = createRecordingFetch((req) => {
      const body = req.body as { parse_mode?: string };
      if (req.url.includes('fallback') || body.parse_mode === 'MarkdownV2') {
        return Response.json({ ok: true, result: { message_id: 888 } });
      }
      return Response.json({ ok: true, result: { message_id: 889 } });
    });

    const provider = new TelegramPushProvider({ fetch });
    const message = makeMessage({
      title: undefined,
      content: '### Login verification\n\n`654321`\n\n验证码 `654321`，5 分钟内有效。',
      metadata: { verificationCode: '654321' },
    });

    await provider.send({
      account: makeTelegramAccount('tg-otp', '444444:OTP_SECRET'),
      targetType: 'chat',
      targetId: '42',
      message,
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    const mdBody = requests[0]?.body as { parse_mode?: string; text?: string };
    expect(mdBody.parse_mode).toBe('MarkdownV2');
    expect(mdBody.text).toContain('\n\n`654321`\n\n');
    expect(mdBody.text).toContain('验证码 `654321`，5 分钟内有效。');

    await provider.send({
      account: makeTelegramAccount('tg-otp-plain', '444444:OTP_SECRET'),
      targetType: 'chat',
      targetId: '42',
      message: { ...message, format: 'text' },
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    const plainBody = requests[1]?.body as { parse_mode?: string; text?: string };
    expect(plainBody.parse_mode).toBeUndefined();
    expect(plainBody.text).not.toContain('`');
    expect(plainBody.text).toContain('\n\n654321\n\n');
  });
});

describe('PushContentFormatter abstraction and QQ Official OTP formatting', () => {
  it('formats standalone and inline verification codes as QQ quoted bold callout and bold text without backticks', async () => {
    const { fetch, requests } = createRecordingFetch((req) => {
      if (req.url.includes('getAppAccessToken')) {
        return Response.json({ access_token: 'tok-otp', expires_in: 7200 });
      }
      return Response.json({ id: 'qq-otp-1' });
    });

    const provider = new QqOfficialPushProvider({ fetch });
    const message = makeMessage({
      title: undefined,
      content: '### Login verification\n\n`654321`\n\n验证码 `654321`，5 分钟内有效。',
      metadata: { verificationCode: '654321' },
    });

    await provider.send({
      account: makeQqAccount('qq-otp', '102030', 'sec-otp'),
      targetType: 'c2c',
      targetId: 'user-openid',
      message,
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    const sendBody = requests[1]?.body as { msg_type: number; markdown: { content: string } };
    expect(sendBody.msg_type).toBe(2);
    expect(sendBody.markdown.content).toContain('\n\n> **654321**\n\n');
    expect(sendBody.markdown.content).toContain('验证码 **654321**，5 分钟内有效。');
    expect(sendBody.markdown.content).not.toContain('`');

    await provider.send({
      account: makeQqAccount('qq-otp', '102030', 'sec-otp'),
      targetType: 'c2c',
      targetId: 'user-openid',
      message: { ...message, format: 'text' },
      proxyUrl: null,
      settings: DEFAULT_GATEWAY_SETTINGS,
    });

    const plainBody = requests[2]?.body as { msg_type: number; content: string };
    expect(plainBody.msg_type).toBe(0);
    expect(plainBody.content).not.toContain('`');
    expect(plainBody.content).not.toContain('**');
    expect(plainBody.content).toContain('\n\n654321\n\n');
  });

  it('supports custom provider formatters via PushContentFormatter', () => {
    const customFormatter: PushContentFormatter = {
      formatVerificationCode(code, format, placement = 'inline') {
        if (format !== 'markdown') return code;
        return placement === 'standalone' ? `[CODE:${code}]` : `<<${code}>>`;
      },
    };
    const result = applyVerificationCodeFormat(
      '### Verify\n\n`482913`\n\nUse `482913` now. Keep `999999`.',
      { verificationCode: '482913' },
      'markdown',
      customFormatter,
    );
    expect(result).toBe('### Verify\n\n[CODE:482913]\n\nUse <<482913>> now. Keep `999999`.');
  });

  it('derives public config via provider derivePublicConfig hook without exposing secrets', async () => {
    const { encryptSecret } = await import('@mg/shared');
    const { createDefaultProviderRegistry, providerAccountSecretAad } =
      await import('../../../src/chat/providers');
    const registry = createDefaultProviderRegistry();
    const encryptKey = 'unit-test-encrypt-key-with-plenty-of-entropy-123456';
    const tgRow = {
      id: 'acc-tg-1',
      providerType: 'telegram',
      name: 'Ops TG',
      enabled: true,
      configJson: JSON.stringify({ disableNotification: true }),
      secretEnc: encryptSecret(
        JSON.stringify({ botToken: '987654321:secret-token-part' }),
        encryptKey,
        providerAccountSecretAad('acc-tg-1'),
      ),
      proxyMode: 'inherit',
      proxyUrl: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };

    const sanitized = registry.sanitizeAccountRow(tgRow, 2, encryptKey);
    expect(sanitized.config).toEqual({ disableNotification: true, botUserId: '987654321' });
    expect(sanitized.bindingCount).toBe(2);
    expect(JSON.stringify(sanitized)).not.toContain('secret-token-part');

    const qqRow = {
      id: 'acc-qq-1',
      providerType: 'qq_official',
      name: 'Ops QQ',
      enabled: true,
      configJson: JSON.stringify({ appId: '102030' }),
      secretEnc: encryptSecret(
        JSON.stringify({ appSecret: 'qq-secret-value' }),
        encryptKey,
        providerAccountSecretAad('acc-qq-1'),
      ),
      proxyMode: 'inherit',
      proxyUrl: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };
    const sanitizedQq = registry.sanitizeAccountRow(qqRow, undefined, encryptKey);
    expect(sanitizedQq.config).toEqual({ appId: '102030' });
    expect(JSON.stringify(sanitizedQq)).not.toContain('qq-secret-value');
  });
});
