import type { PushProviderType } from '@mg/shared';
import { PROVIDER_DEFAULTS, QUOTA_DEFAULTS } from '../defaults';
import { PushDeliveryError } from './providers/types';

export type DiagnosticCategory =
  | 'auth'
  | 'permission'
  | 'target'
  | 'format'
  | 'quota'
  | 'rate_limit'
  | 'network'
  | 'conflict'
  | 'unknown';

export interface PushErrorDiagnostic {
  code: string;
  providerType: PushProviderType;
  retryable: boolean;
  httpStatus?: number;
  providerCode?: number;
  rawMessage: string;
  titleZh: string;
  titleEn: string;
  hintZh: string;
  hintEn: string;
  category: DiagnosticCategory;
}

export interface ErrorDiagnosticInput {
  code?: string;
  message: string;
  retryable?: boolean;
  httpStatus?: number;
  providerCode?: number;
}

interface DiagnosticCopy {
  category: DiagnosticCategory;
  titleZh: string;
  titleEn: string;
  hintZh: string;
  hintEn: string;
}

const QQ_IP_WHITELIST_RE = /ip.*whitelist|whitelist|白名单|100004|11299/i;
const QQ_AUTH_CODES = new Set([401, 11241, 11242, 11243, 11244, 11251, 11261, 11275]);
const QQ_PERMISSION_CODES = new Set([11253, 11254, 11262, 11265, 11282]);
const QQ_MEMBERSHIP_CODES = new Set([
  11264, 304031, 304032, 304034, 304046, 304048, 1100301, 1100307,
]);
const QQ_MARKDOWN_CODES = new Set([
  22006, 304011, 304014, 304036, 304061, 340069, 50037, 50040, 50054, 50055, 50056, 50057, 40034008,
  40034009, 40034010, 40034011,
]);
const QQ_QUOTA_OR_LIMIT_CODES = new Set([
  20028, 304045, 304047, 304049, 304050, 40034006, 40034100, 40034101, 1100100, 1100308,
]);
const QQ_AUDIT_CODES = new Set([304023, 304024]);
const QQ_SECURITY_CODES = new Set([304025, 1100101, 1100103, 3300006]);
const QQ_TARGET_CODES = new Set([10001, 10003, 10004, 1100104, 502001, 502003]);

function extractNumericCodeFromCodeString(code: string | undefined): number | undefined {
  if (!code) return undefined;
  const match = code.match(/(?:QQ_API_|QQ_TOKEN_|TELEGRAM_API_)(\d+)$/);
  if (!match?.[1]) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const PROXY_CONFIG_DIAGNOSTIC: DiagnosticCopy = {
  category: 'network',
  titleZh: '代理配置不可用',
  titleEn: 'Proxy configuration is unusable',
  hintZh:
    '该账号选择了自定义代理但未填写地址，或地址不是有效的 http:// / https:// URL；请在此账号的代理设置中修正后重试。',
  hintEn:
    'This account selects a custom proxy without a URL, or the URL is not a valid http:// or https:// address. Fix the account proxy settings and retry.',
};

function diagnoseQqError(input: ErrorDiagnosticInput): DiagnosticCopy {
  const code = input.code ?? '';
  const message = input.message;
  const providerCode = input.providerCode ?? extractNumericCodeFromCodeString(code);
  const httpStatus = input.httpStatus;

  if (code === 'PROXY_CONFIG_ERROR') return PROXY_CONFIG_DIAGNOSTIC;

  if (
    code === 'QQ_TOKEN_TIMEOUT' ||
    code === 'QQ_SEND_TIMEOUT' ||
    code === 'QQ_WS_TIMEOUT' ||
    /timed out|timeout/i.test(message)
  ) {
    return {
      category: 'network',
      titleZh: '连接 QQ 开放平台超时',
      titleEn: 'QQ Open Platform request timed out',
      hintZh:
        '请检查本机出网连通性、DNS 解析，或在「系统设置 / 账号配置」中核对 HTTP/HTTPS 代理及超时时间。',
      hintEn:
        'Check outbound network connectivity and DNS resolution, or review your HTTP/HTTPS proxy and timeout settings.',
    };
  }

  if (
    code === 'QQ_TOKEN_NETWORK_ERROR' ||
    code === 'QQ_SEND_NETWORK_ERROR' ||
    code === 'QQ_WS_NETWORK_ERROR'
  ) {
    return {
      category: 'network',
      titleZh: '无法访问 QQ 开放平台接口',
      titleEn: 'Unable to reach QQ Open Platform API',
      hintZh:
        '网络连接失败，请确认服务器可以访问 api.bot.qq.com（沙箱模式为 sandbox.api.sgroup.qq.com）且代理地址有效。',
      hintEn:
        'Network connection failed. Ensure api.bot.qq.com (or sandbox.api.sgroup.qq.com) is reachable and proxy URL is valid.',
    };
  }

  if (QQ_IP_WHITELIST_RE.test(message) || providerCode === 100004 || providerCode === 11299) {
    return {
      category: 'auth',
      titleZh: '出口公网 IP 未加入 QQ 开放平台白名单',
      titleEn: 'Outbound IP not in QQ Open Platform whitelist',
      hintZh:
        '请登录 QQ 开放平台 →「开发管理 → 开发设置 → IP 白名单」，添加当前服务器（或出口代理）的公网 IP 后重试。',
      hintEn:
        'Add this server (or proxy) public IP to the IP Whitelist under QQ Open Platform developer settings and retry.',
    };
  }

  if (
    httpStatus === 401 ||
    (providerCode !== undefined && QQ_AUTH_CODES.has(providerCode)) ||
    /invalid appid|appsecret|clientsecret|access.?token/i.test(message)
  ) {
    return {
      category: 'auth',
      titleZh: 'QQ Bot 凭证鉴权失败（AppID / AppSecret）',
      titleEn: 'QQ Bot authentication failed (AppID / AppSecret)',
      hintZh:
        '请核对 QQ 开放平台中的 AppID 与 AppSecret（注意勿包含多余空格），若已重置密钥请在账号编辑中重新填入并保存。',
      hintEn:
        'Verify AppID and AppSecret from QQ Open Platform (with no extra spaces). Re-enter AppSecret if it was rotated.',
    };
  }

  if (providerCode === 304003 || /url.*not.*allow|未报备/i.test(message)) {
    return {
      category: 'permission',
      titleZh: '消息包含未报备的域名链接',
      titleEn: 'Message contains an unapproved URL domain',
      hintZh:
        'QQ 官方 Bot 禁止发送未在开放平台报备的 URL；请前往 QQ 开放平台报备域名，或将测试内容中的网址移除后再试。',
      hintEn:
        'QQ Official Bot blocks unapproved URLs. Register the domain in QQ Open Platform or remove links from the message.',
    };
  }

  if (providerCode !== undefined && QQ_MARKDOWN_CODES.has(providerCode)) {
    return {
      category: 'format',
      titleZh: 'QQ Bot 未开通原生 Markdown 权限或格式受限',
      titleEn: 'QQ Bot lacks native Markdown permission or syntax rejected',
      hintZh:
        '腾讯官方 Bot 默认可能未开启原生 Markdown（msg_type=2）权限；网关发送时会尝试自动降级纯文本，也可直接切换「纯文本」格式发送。',
      hintEn:
        'Native Markdown (msg_type=2) may not be enabled for this QQ Bot. Switch format to Plain Text or verify Markdown permissions.',
    };
  }

  if (providerCode !== undefined && QQ_QUOTA_OR_LIMIT_CODES.has(providerCode)) {
    return {
      category: 'quota',
      titleZh: '触发 QQ 主动消息配额上限或发送限频',
      titleEn: 'QQ Bot proactive message quota or rate limit exceeded',
      hintZh: `QQ 官方 Bot 对单个用户/群有主动消息频率限制与每日 ${QUOTA_DEFAULTS.qqDailyLimit} 条上限；请查看总览页配额进度条，稍后再试或分流到其他目标。`,
      hintEn: `QQ Official Bot enforces proactive rate limits and a ${QUOTA_DEFAULTS.qqDailyLimit.toLocaleString('en-US')}/day per-target quota. Check daily quota usage and retry later.`,
    };
  }

  if (httpStatus === 429) {
    return {
      category: 'rate_limit',
      titleZh: 'QQ API 请求频率受限（HTTP 429）',
      titleEn: 'QQ API rate limited (HTTP 429)',
      hintZh: '短时间内调用过于频繁，系统队列会自动退避重试；手动测试请等待数秒后再试。',
      hintEn: 'Too many requests in a short window. Wait a few seconds before retrying.',
    };
  }

  if (providerCode !== undefined && QQ_AUDIT_CODES.has(providerCode)) {
    return {
      category: 'permission',
      titleZh: '消息已进入腾讯异步内容审核',
      titleEn: 'Message queued for Tencent asynchronous content audit',
      hintZh: '返回码 304023/304024 表示平台正在审核消息内容；请精简正文并避免敏感词或特殊外链。',
      hintEn:
        'Code 304023/304024 indicates asynchronous platform moderation. Simplify content and avoid sensitive keywords.',
    };
  }

  if (providerCode !== undefined && QQ_SECURITY_CODES.has(providerCode)) {
    return {
      category: 'permission',
      titleZh: '消息触发 QQ 安全内容风控',
      titleEn: 'Message blocked by QQ safety filter',
      hintZh: '请修改消息正文，避免敏感词、高频重复营销文案或未备案外链后重试。',
      hintEn: 'Modify message text to remove flagged words or unverified links, then retry.',
    };
  }

  if (providerCode === 304018 || /session_not_exist|没连上.*gateway/i.test(message)) {
    return {
      category: 'conflict',
      titleZh: '机器人未上线或尚未完成 Gateway 鉴权',
      titleEn: 'QQ Bot gateway session not initialized',
      hintZh:
        '请确认机器人已在 QQ 开放平台开启单聊/群聊能力并完成上线（或先通过 120s 绑定向导建立一次 WebSocket 连接）。',
      hintEn:
        'Ensure the bot is published/enabled in QQ Open Platform or establish a WebSocket session via the 120s binding wizard first.',
    };
  }

  if (providerCode !== undefined && QQ_MEMBERSHIP_CODES.has(providerCode)) {
    return {
      category: 'target',
      titleZh: '机器人不在目标群聊或未建立单聊关系',
      titleEn: 'Bot is not authorized for the target user or group',
      hintZh:
        '请确认已添加该 QQ 机器人为好友（单聊）或已将机器人拉入目标 QQ 群（群聊），并在群内 @机器人 发送绑定码核对 OpenID。',
      hintEn:
        'Ensure the bot is added as a friend (C2C) or joined to the target group, and verify the OpenID via the binding wizard.',
    };
  }

  if (providerCode !== undefined && QQ_PERMISSION_CODES.has(providerCode)) {
    return {
      category: 'permission',
      titleZh: 'QQ 机器人缺少该接口权限或账号受限',
      titleEn: 'QQ Bot missing API privilege or restricted',
      hintZh:
        '请前往 QQ 开放平台检查机器人的「沙箱/正式环境」配置、单聊与群聊 API 权限以及应用封禁状态。',
      hintEn:
        'Check sandbox vs production mode, C2C/Group messaging API permissions, and bot status in QQ Open Platform.',
    };
  }

  if (
    (providerCode !== undefined && QQ_TARGET_CODES.has(providerCode)) ||
    /openid|invalid.*user|invalid.*group/i.test(message)
  ) {
    return {
      category: 'target',
      titleZh: '目标 OpenID 无效或已失效',
      titleEn: 'Invalid or expired target OpenID',
      hintZh:
        'QQ 官方 Bot 使用应用隔离的 user_openid / group_openid（不是 QQ 号或群号）；请使用 120s 自动绑定向导重新抓取。',
      hintEn:
        'QQ Official Bot requires app-scoped user_openid/group_openid (not raw QQ numbers). Re-capture via the 120s binding wizard.',
    };
  }

  if (code === 'QQ_WS_INVALID_SESSION' || /invalid session/i.test(message)) {
    return {
      category: 'auth',
      titleZh: 'QQ WebSocket 网关鉴权被拒绝（op=9）',
      titleEn: 'QQ Gateway WebSocket rejected session (op=9)',
      hintZh:
        '请确认机器人在 QQ 开放平台已开启「群聊与单聊事件（GROUP_AND_C2C_EVENT）」订阅，且沙箱开关与开放平台一致。',
      hintEn:
        'Verify GROUP_AND_C2C_EVENT subscription is enabled in QQ Open Platform and the sandbox toggle matches your bot.',
    };
  }

  return {
    category: 'unknown',
    titleZh: 'QQ 开放平台返回异常',
    titleEn: 'QQ Open Platform API error',
    hintZh:
      '请展开下方原始错误详情核对错误码，确认 AppID/AppSecret、沙箱模式、目标 OpenID 与出口网络配置正确。',
    hintEn:
      'Inspect the raw error below and verify AppID/AppSecret, sandbox mode, target OpenID, and outbound network settings.',
  };
}

function diagnoseTelegramError(input: ErrorDiagnosticInput): DiagnosticCopy {
  const code = input.code ?? '';
  const message = input.message;
  const providerCode = input.providerCode ?? extractNumericCodeFromCodeString(code);
  const httpStatus = input.httpStatus;

  if (code === 'PROXY_CONFIG_ERROR') return PROXY_CONFIG_DIAGNOSTIC;

  if (
    code === 'TELEGRAM_SEND_TIMEOUT' ||
    code === 'TELEGRAM_POLL_TIMEOUT' ||
    /timed out|timeout/i.test(message)
  ) {
    return {
      category: 'network',
      titleZh: '连接 Telegram API 超时',
      titleEn: 'Telegram API request timed out',
      hintZh:
        '无法在超时时间内连接 api.telegram.org；若部署在受限网络环境，请在「系统设置」或该 Bot 账号中配置可用的 HTTP/HTTPS 代理。',
      hintEn:
        'Timed out connecting to api.telegram.org. Configure an HTTP/HTTPS proxy in Settings or on this bot account if network access is restricted.',
    };
  }

  if (code === 'TELEGRAM_NETWORK_ERROR' || code === 'TELEGRAM_POLL_NETWORK_ERROR') {
    return {
      category: 'network',
      titleZh: '无法连接 Telegram API 网络',
      titleEn: 'Telegram API network error',
      hintZh:
        '请检查服务器是否可访问 api.telegram.org，或填写有效的 HTTP/HTTPS 代理地址（如 http://127.0.0.1:7890）。',
      hintEn:
        'Check connectivity to api.telegram.org or configure a valid HTTP/HTTPS proxy URL (e.g. http://127.0.0.1:7890).',
    };
  }

  if (httpStatus === 401 || providerCode === 401 || /unauthorized/i.test(message)) {
    return {
      category: 'auth',
      titleZh: 'Telegram Bot Token 无效（401 Unauthorized）',
      titleEn: 'Invalid Telegram Bot Token (401 Unauthorized)',
      hintZh:
        '请前往 @BotFather 核对完整的 Bot Token（形如 123456:ABC-DEF...），确认没有多余空格或已撤销旧 Token。',
      hintEn:
        'Verify the full Bot Token from @BotFather (format: 123456:ABC-DEF...) with no extra whitespace or revoked token.',
    };
  }

  if (
    httpStatus === 409 ||
    providerCode === 409 ||
    /webhook is active|terminated by other getupdates/i.test(message)
  ) {
    return {
      category: 'conflict',
      titleZh: 'Telegram getUpdates 轮询冲突（409 Conflict）',
      titleEn: 'Telegram getUpdates conflict (409 Conflict)',
      hintZh:
        '该 Bot 当前已配置 Webhook 或正被其他实例轮询，无法使用自动监听抓码；请先调用 deleteWebhook，或直接切换「专家手动输入」填写 Chat ID。',
      hintEn:
        'This bot has an active webhook or another poller running. Remove the webhook via deleteWebhook or switch to Expert Manual Chat ID entry.',
    };
  }

  if (/chat not found/i.test(message)) {
    return {
      category: 'target',
      titleZh: '找不到目标 Chat ID（chat not found）',
      titleEn: 'Target chat not found',
      hintZh:
        '请核对 Chat ID（群组/频道通常以 -100 开头），并确保你已向该 Bot 发送过 /start 或已将 Bot 拉入目标群组/频道。',
      hintEn:
        'Verify the Chat ID (supergroups/channels start with -100) and ensure you sent /start to the bot or added it to the group/channel.',
    };
  }

  if (/bot was blocked by the user/i.test(message)) {
    return {
      category: 'permission',
      titleZh: '机器人已被目标用户拉黑（403）',
      titleEn: 'Bot was blocked by the user (403)',
      hintZh: '请在 Telegram 客户端中解除对该机器人的屏蔽，并发送一次 /start 后再测试推送。',
      hintEn: 'Unblock the bot in Telegram and send /start before testing push delivery again.',
    };
  }

  if (/can't initiate conversation|bot can't send messages to bots/i.test(message)) {
    return {
      category: 'permission',
      titleZh: '机器人无法主动发起私聊（403）',
      titleEn: 'Bot cannot initiate conversation (403)',
      hintZh: 'Telegram 要求用户先向机器人发送过一次消息（如 /start），机器人才能主动推送通知。',
      hintEn:
        'Telegram requires the user to message the bot first (e.g. /start) before proactive delivery is allowed.',
    };
  }

  if (
    /not a member|was kicked|not enough rights|need administrator rights|chat_write_forbidden/i.test(
      message,
    )
  ) {
    return {
      category: 'permission',
      titleZh: '机器人不在目标群组/频道或缺少发言权限（403）',
      titleEn: 'Bot is not a member or lacks posting rights (403)',
      hintZh:
        '请重新将机器人加入目标群组或频道，并确认其拥有发送消息权限（频道需将 Bot 设为管理员并勾选发帖权限）。',
      hintEn:
        'Re-add the bot to the group/channel and grant message posting rights (channels require admin post permissions).',
    };
  }

  if (/can't parse entities|cant parse entities|unsupported start tag/i.test(message)) {
    return {
      category: 'format',
      titleZh: 'Telegram MarkdownV2 语法转义失败',
      titleEn: 'Telegram MarkdownV2 entity parse error',
      hintZh:
        '网关已内置自动纯文本降级；如仍失败请检查消息中的未闭合标记，或在测试推送中直接选择「纯文本」格式。',
      hintEn:
        'The gateway falls back to plain text automatically. Check malformed Markdown or choose Plain Text format.',
    };
  }

  if (/message is too long/i.test(message)) {
    return {
      category: 'format',
      titleZh: '单条消息超出 Telegram 4096 字符限制',
      titleEn: 'Message exceeds Telegram 4096-character limit',
      hintZh: `网关默认按 ${PROVIDER_DEFAULTS.telegramMaxChunkLength} 字符智能分片，请检查是否包含超长转义字符或缩短测试正文。`,
      hintEn: `The gateway splits at ${PROVIDER_DEFAULTS.telegramMaxChunkLength.toLocaleString('en-US')} chars; shorten the message or reduce heavy Markdown escaping.`,
    };
  }

  if (httpStatus === 429 || providerCode === 429 || /too many requests/i.test(message)) {
    return {
      category: 'rate_limit',
      titleZh: '触发 Telegram 发送频率限制（429 Too Many Requests）',
      titleEn: 'Telegram rate limit triggered (429 Too Many Requests)',
      hintZh: '短时间内推送过于频繁，请等待 retry_after 秒后重试（后台队列会自动按退避时间重试）。',
      hintEn:
        'Sending too quickly. Wait for the retry_after window before trying again (the queue worker backs off automatically).',
    };
  }

  if (httpStatus === 404 || providerCode === 404 || /not found/i.test(message)) {
    return {
      category: 'auth',
      titleZh: 'Telegram API 接口路径异常（404）',
      titleEn: 'Telegram API endpoint not found (404)',
      hintZh: '请检查 Bot Token 格式是否正确，以及自定义 API Base URL（如有）是否填写无误。',
      hintEn: 'Check that the Bot Token format and optional custom API Base URL are correct.',
    };
  }

  return {
    category: 'unknown',
    titleZh: 'Telegram Bot API 返回异常',
    titleEn: 'Telegram Bot API error',
    hintZh: '请查看下方原始错误详情，确认 Bot Token、Chat ID、机器人群聊权限以及代理连通性。',
    hintEn:
      'Inspect the raw error details below and verify Bot Token, Chat ID, group permissions, and proxy connectivity.',
  };
}

/**
 * Translates provider errors (credential check, binding listener, test push, or delivery failure)
 * into bilingual (zh-CN / en-US) actionable troubleshooting guidance.
 */
export function translateProviderError(
  providerType: PushProviderType,
  err: unknown,
): PushErrorDiagnostic {
  const input: ErrorDiagnosticInput =
    err instanceof PushDeliveryError
      ? {
          code: err.code,
          message: err.message,
          retryable: err.retryable,
          httpStatus: err.httpStatus,
          providerCode: err.providerCode,
        }
      : err instanceof Error
        ? {
            code: 'UNEXPECTED_ERROR',
            message: err.message,
            retryable: false,
          }
        : {
            code: 'UNEXPECTED_ERROR',
            message: String(err),
            retryable: false,
          };

  const copy =
    providerType === 'qq_official' ? diagnoseQqError(input) : diagnoseTelegramError(input);

  return {
    code: input.code ?? 'PROVIDER_ERROR',
    providerType,
    retryable: input.retryable ?? false,
    ...(input.httpStatus !== undefined ? { httpStatus: input.httpStatus } : {}),
    ...(input.providerCode !== undefined ? { providerCode: input.providerCode } : {}),
    rawMessage: input.message,
    ...copy,
  };
}

/**
 * Translates a persisted delivery job failure row (`lastError` / `lastErrorCode`) into diagnostics.
 */
export function translatePersistedDeliveryError(input: {
  providerType: PushProviderType;
  lastError: string | null;
  lastErrorCode: string | null;
  retryable?: boolean;
}): PushErrorDiagnostic | null {
  if (!input.lastError) return null;
  const code = input.lastErrorCode ?? 'DELIVERY_FAILED';
  const httpMatch = code.match(/_HTTP_(\d{3})$/);
  const httpStatus = httpMatch?.[1] ? Number(httpMatch[1]) : undefined;
  const providerCode = extractNumericCodeFromCodeString(code);
  const copy =
    input.providerType === 'qq_official'
      ? diagnoseQqError({
          code,
          message: input.lastError,
          httpStatus,
          providerCode,
          retryable: input.retryable,
        })
      : diagnoseTelegramError({
          code,
          message: input.lastError,
          httpStatus,
          providerCode,
          retryable: input.retryable,
        });

  return {
    code,
    providerType: input.providerType,
    retryable: input.retryable ?? false,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(providerCode !== undefined ? { providerCode } : {}),
    rawMessage: input.lastError,
    ...copy,
  };
}
