export const AI_CATEGORIES = [
  'verification',
  'security',
  'finance',
  'order',
  'logistics',
  'subscription',
  'social',
  'marketing',
  'newsletter',
  'development',
  'system',
  'personal',
  'spam',
  'other',
] as const;
export type AiCategory = (typeof AI_CATEGORIES)[number];

// The first name is the Chinese display label. Other names come from historical model output.
const aliases: Record<AiCategory, [string, ...string[]]> = {
  verification: ['验证码', 'otp', '验证', 'verification_code', '2fa'],
  security: ['账号安全', '安全', '账户安全', '安全警告'],
  finance: ['资金交易', 'payment', 'transaction', '支付', '金融', '退款'],
  order: ['订单通知', 'orders', '订单'],
  logistics: ['物流快递', 'shipping', 'delivery', '物流', '快递'],
  subscription: ['订阅服务', '订阅', '续费'],
  social: ['社交动态', '社交', '互动'],
  marketing: [
    '营销推广',
    'promotion',
    'promotions',
    'advertisement',
    'promo',
    '营销',
    '促销',
    '广告',
    '广告邮件',
  ],
  newsletter: ['资讯简报', '资讯', '简报', 'digest'],
  development: ['开发与技术', 'dev', 'deploy', 'github', '开发', '技术'],
  system: ['系统通知', '系统'],
  personal: ['个人通信', '私人邮件', '个人'],
  spam: ['垃圾消息', '垃圾邮件', '垃圾信息'],
  other: ['其他', '其它'],
};
export function aiCategoryZh(category: AiCategory): string {
  return aliases[category][0];
}

const categoryByName = new Map<string, AiCategory>();
for (const category of AI_CATEGORIES) {
  categoryByName.set(category, category);
  for (const alias of aliases[category]) categoryByName.set(alias, category);
}

export function knownAiCategory(value: string): AiCategory | undefined {
  return categoryByName.get(value.trim().toLowerCase());
}

export function normalizeAiCategory(value: string): AiCategory {
  return knownAiCategory(value) ?? 'other';
}

export const AI_POLICY_MAX_CHARS = 3000;
export const AI_POLICY_DEFAULTS = {
  urgency: `按不及时处理的后果判断紧急度。不要因标题声称紧急就提高等级。
critical：存在即时安全或重大财产风险，如账号被盗、异常转出。
high：需要尽快操作，如有效验证码、登录确认、支付失败或即将到期的操作。
normal：值得了解但无需立即处理，如订单变更、退款到账、快递签收。
low：可以延后阅读，如常规社交互动、版本发布、资讯摘要和推广。`,
  notification: `判断消息对收件人的实际价值。需要本人操作、涉及账户安全或资金变动、有明确时限、重要订单变化、个人来信和明确订阅的重要提醒通常应通知。有效验证码应通知。
纯广告、优惠券、拉新、点赞关注、帖子分享、重复性资讯简报、无关系统播报和垃圾消息通常设 shouldNotify=false。不要把带有广告页脚的交易通知当作广告。根据具体风险和时效调整，勿臆测用户订阅偏好。reason 用一句话说明影响、时限及通知或忽略的依据。`,
  classification: `按主要目的只选一个分类。verification 验证码，security 账号安全，finance 资金交易，order 订单状态，logistics 物流快递，subscription 订阅服务和续费，social 社交动态，marketing 营销推广，newsletter 资讯简报，development 开发与技术，system 系统通知，personal 个人通信，spam 垃圾消息，other 其他。
验证码优先于一般登录通知，异常登录归 security。实际扣退款归 finance，发货配送归 logistics。推广性质的简报归 marketing。`,
  summary: `按手机通知阅读习惯撰写。标题尽量不超过 20 个汉字，摘要尽量在 100 个汉字内，其他语言保持相近的简洁程度。先写最重要的变化、结果或风险。短消息可直接保留有效原文。
摘要保留有效验证码、交易金额及币种、有效期、操作截止时间和时区；需要查询或处理时保留订单号、运单号等关键编号；原文包含重要操作、详情页（如 Issue/PR/工单/订单）或可点击查看的截图/图片链接时，在摘要或要点中以 [简短说明](原链接) 保留原链接。不要为压缩字数截断这些信息。省略无关邮箱、Logo/图标图片、跟踪参数、邮件页脚、免责声明及营销话术。
标题、摘要和要点各有侧重，不重复堆砌。要点只补充关键事实；行动建议只列原文支持且确有必要的操作，无需操作时返回空数组。标签用简短去重的主题词。`,
  ignoreWords: '',
  extra: '',
};
export type AiPolicy = Record<keyof typeof AI_POLICY_DEFAULTS, string>;

export function ignoreTerms(value: string): string[] {
  return value
    .split(/[\r\n,，]+/)
    .map((term) => term.trim())
    .filter(Boolean);
}
