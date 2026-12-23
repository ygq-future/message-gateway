import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { REDACTION_RULE_DEFAULTS } from '@mg/shared/contracts';
import type { WebhookHubDbHandle } from '../db';
import { redactionRules, type RedactionRuleInsert, type RedactionRuleRow } from '../db/schema';
import { assertCaptureGroupIndex, compileSafePattern, RedactionRuleError } from './regex-safety';
import {
  PLACEHOLDER_TYPES,
  REDACTION_CATEGORIES,
  RULE_VALIDATORS,
  type PlaceholderType,
  type RedactionCategory,
  type RuleValidator,
} from './types';

export interface RedactionRule {
  id: string;
  key: string;
  name: string;
  description: string;
  category: RedactionCategory;
  placeholderType: PlaceholderType;
  pattern: string;
  flags: string;
  validator: RuleValidator;
  captureGroup: number;
  enabled: boolean;
  builtIn: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

interface BuiltInRuleDefinition {
  key: string;
  name: string;
  description: string;
  category: RedactionCategory;
  placeholderType: PlaceholderType;
  pattern: string;
  flags?: string;
  validator?: RuleValidator;
  captureGroup?: number;
}

function secretRule(
  key: string,
  name: string,
  pattern: string,
  options?: Partial<
    Pick<BuiltInRuleDefinition, 'flags' | 'captureGroup' | 'description' | 'placeholderType'>
  >,
): BuiltInRuleDefinition {
  return {
    key,
    name,
    description: options?.description ?? REDACTION_RULE_DEFAULTS.description,
    category: 'gitleaks',
    placeholderType: options?.placeholderType ?? 'SECRET',
    pattern,
    flags: options?.flags ?? REDACTION_RULE_DEFAULTS.flags,
    captureGroup: options?.captureGroup ?? REDACTION_RULE_DEFAULTS.captureGroup,
  };
}

const CN_ID_PATTERN = String.raw`(?<!\d)[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)`;

/**
 * Curated high-signal subset of Gitleaks (MIT) rules plus Chinese personal-privacy detectors.
 * Patterns are bounded by `RegexDetector` input caps and overlap resolution.
 */
export const BUILT_IN_REDACTION_RULES: readonly BuiltInRuleDefinition[] = [
  secretRule(
    'gitleaks-openai-key',
    'OpenAI API key',
    String.raw`\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b`,
  ),
  secretRule(
    'gitleaks-anthropic-key',
    'Anthropic API key',
    String.raw`\bsk-ant-[A-Za-z0-9_-]{20,}\b`,
  ),
  secretRule('gitleaks-github-classic', 'GitHub token', String.raw`\bgh[pousr]_[A-Za-z0-9]{30,}\b`),
  secretRule(
    'gitleaks-github-fine-grained',
    'GitHub fine-grained token',
    String.raw`\bgithub_pat_[A-Za-z0-9_]{20,}\b`,
  ),
  secretRule(
    'gitleaks-aws-access-key-id',
    'AWS access key ID',
    String.raw`\b(?:AKIA|ASIA)[A-Z0-9]{16}\b`,
  ),
  secretRule(
    'gitleaks-aws-secret-access-key',
    'AWS secret access key',
    String.raw`\b(?:aws[_-]?(?:secret[_-]?)?access[_-]?key|secret[_-]?access[_-]?key)\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})`,
    {
      flags: 'gi',
      captureGroup: 1,
    },
  ),
  secretRule(
    'gitleaks-stripe-live-key',
    'Stripe live key',
    String.raw`\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b`,
  ),
  secretRule('gitleaks-slack-token', 'Slack token', String.raw`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`),
  secretRule(
    'gitleaks-slack-webhook',
    'Slack webhook URL',
    String.raw`https://hooks\.slack\.com/services/[A-Za-z0-9/]{20,}`,
  ),
  secretRule(
    'gitleaks-jwt',
    'JSON Web Token',
    String.raw`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b`,
  ),
  secretRule(
    'gitleaks-private-key',
    'PEM private key',
    String.raw`-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\s\S]{20,}?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----`,
  ),
  secretRule('gitleaks-google-api-key', 'Google API key', String.raw`\bAIza[0-9A-Za-z_-]{35}\b`),
  secretRule(
    'gitleaks-google-oauth-secret',
    'Google OAuth client secret',
    String.raw`\bGOCSPX-[A-Za-z0-9_-]{20,}\b`,
  ),
  secretRule('gitleaks-twilio-api-key', 'Twilio API key', String.raw`\bSK[0-9a-fA-F]{32}\b`),
  secretRule(
    'gitleaks-sendgrid-key',
    'SendGrid API key',
    String.raw`\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b`,
  ),
  secretRule('gitleaks-mailgun-key', 'Mailgun API key', String.raw`\bkey-[0-9A-Za-z]{32}\b`),
  secretRule('gitleaks-npm-token', 'npm token', String.raw`\bnpm_[A-Za-z0-9]{36}\b`),
  secretRule('gitleaks-pypi-token', 'PyPI token', String.raw`\bpypi-[A-Za-z0-9_-]{16,}\b`),
  secretRule(
    'gitleaks-discord-webhook',
    'Discord webhook URL',
    String.raw`https://(?:ptb\.|canary\.)?discord(?:app)?\.com/api/webhooks/\d{17,20}/[A-Za-z0-9_-]{20,}`,
  ),
  secretRule(
    'gitleaks-telegram-bot-token',
    'Telegram bot token',
    String.raw`\b\d{8,10}:[A-Za-z0-9_-]{35}\b`,
  ),
  secretRule(
    'gitleaks-connection-string',
    'Connection string credentials',
    String.raw`\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)://[^\s:@/]+:[^\s@/]+@[^\s/]+`,
  ),
  secretRule(
    'gitleaks-generic-secret-assignment',
    'Generic secret assignment',
    String.raw`\b(?:api[_-]?key|secret|token|passw(?:or)?d|pwd|private[_-]?key|access[_-]?key)\s*[:=]\s*["']?([A-Za-z0-9_\-./+=]{16,})["']?`,
    {
      flags: 'gi',
      captureGroup: 1,
    },
  ),
  secretRule('gitleaks-bearer-token', 'Bearer token', String.raw`\bBearer\s+([^\s'"]{8,})`, {
    flags: 'gi',
    captureGroup: 1,
  }),
  secretRule(
    'gitleaks-shopify-token',
    'Shopify access token',
    String.raw`\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b`,
  ),
  secretRule(
    'gitleaks-gitlab-token',
    'GitLab personal access token',
    String.raw`\bglpat-[A-Za-z0-9_-]{20,}\b`,
  ),
  secretRule(
    'gitleaks-huggingface-token',
    'Hugging Face token',
    String.raw`\bhf_[A-Za-z0-9]{30,}\b`,
  ),
  secretRule(
    'gitleaks-digitalocean-token',
    'DigitalOcean token',
    String.raw`\bdop_v1_[a-f0-9]{64}\b`,
  ),
  secretRule(
    'gitleaks-azure-storage-key',
    'Azure Storage account key',
    String.raw`AccountKey=([A-Za-z0-9+/=]{40,})`,
    {
      flags: 'gi',
      captureGroup: 1,
    },
  ),
  secretRule(
    'gitleaks-cloudflare-token',
    'Cloudflare API token',
    String.raw`\b(?:cf|cloudflare)[_-](?:api[_-]?)?token\s*[:=]\s*["']?([A-Za-z0-9_-]{30,})`,
    {
      flags: 'gi',
      captureGroup: 1,
    },
  ),
  {
    key: 'cn-otp-context',
    name: 'Chinese OTP code',
    description:
      '4–8 digit one-time code following explicit OTP keywords (same line or blank line).',
    category: 'cn_privacy',
    placeholderType: 'OTP',
    pattern: String.raw`(?:验证码|校验码|动态码|确认码|一次性密码|安全码|(?:verification|security|login|sign[-\s]?in|signin|2fa|two[-\s]?factor|auth(?:entication)?|one[-\s]?time)\s+(?:code|passcode|password)|\botp\b|\bpasscode\b)(?:[^0-9\r\n]{0,16}|[：: \t]{0,6}\r?\n[ \t]{0,8}\r?\n?[ \t]{0,8})(?<!\d)(\d{4,8})(?!\d)`,
    flags: 'gi',
    captureGroup: 1,
  },
  {
    key: 'otp-code-prefix',
    name: 'OTP code before keyword',
    description: '4–8 digit one-time code appearing immediately before an explicit OTP phrase.',
    category: 'cn_privacy',
    placeholderType: 'OTP',
    pattern: String.raw`(?<!\d)(\d{4,8})(?!\d)[ \t]*(?:(?:是您的|是你的|为您的|为你的|为|是)[ \t]*(?:验证码|校验码|动态码|一次性密码|安全码)|is[ \t]+(?:your|the)[ \t]+(?:(?:verification|security|login|sign[-\s]?in|signin|2fa|two[-\s]?factor|auth(?:entication)?|one[-\s]?time)\s+(?:code|passcode|password)|\botp\b|\bpasscode\b))`,
    flags: 'gi',
    captureGroup: 1,
  },
  {
    key: 'cn-id-card',
    name: 'Chinese resident ID card',
    description: 'GB 11643-1999 checksum-validated 18-digit ID card number.',
    category: 'cn_privacy',
    placeholderType: 'ID_CARD',
    pattern: CN_ID_PATTERN,
    validator: 'cn_id',
  },
  {
    key: 'cn-id-card-shape',
    name: 'Chinese resident ID card (shape fallback)',
    description:
      '18-digit ID-shaped number whose checksum fails; still redacted so malformed or synthetic IDs never leak.',
    category: 'cn_privacy',
    placeholderType: 'ID_CARD',
    pattern: CN_ID_PATTERN,
  },
  {
    key: 'cn-bank-card',
    name: 'Bank card number',
    description: 'Luhn-validated 12–19 digit bank card number.',
    category: 'cn_privacy',
    placeholderType: 'BANK_CARD',
    pattern: String.raw`(?<!\d)\d{12,19}(?!\d)`,
    validator: 'luhn',
  },
  {
    key: 'cn-mobile-number',
    name: 'Chinese mobile number',
    description: 'Mainland China mobile numbers with optional +86 prefix.',
    category: 'cn_privacy',
    placeholderType: 'PHONE',
    pattern: String.raw`(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)`,
  },
  {
    key: 'email-address',
    name: 'Email address',
    description: 'Mailbox addresses, so mail senders and recipients never reach an external model.',
    category: 'cn_privacy',
    placeholderType: 'EMAIL',
    pattern: String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`,
    flags: 'gi',
  },
  {
    key: 'cn-url-sensitive-query',
    name: 'Sensitive URL query parameter',
    description: 'Token, secret, key and code values embedded in URLs.',
    category: 'cn_privacy',
    placeholderType: 'SECRET',
    pattern: String.raw`[?&](?:token|secret|key|code|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|auth)=([^&#\s"']+)`,
    flags: 'gi',
    captureGroup: 1,
  },
];

export const customRedactionRuleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).default(REDACTION_RULE_DEFAULTS.description),
  placeholderType: z.enum(PLACEHOLDER_TYPES),
  pattern: z.string().trim().min(1).max(512),
  flags: z.string().max(8).default(REDACTION_RULE_DEFAULTS.flags),
  validator: z.enum(RULE_VALIDATORS).default(REDACTION_RULE_DEFAULTS.validator),
  captureGroup: z.number().int().min(0).max(9).default(REDACTION_RULE_DEFAULTS.captureGroup),
  enabled: z.boolean().default(REDACTION_RULE_DEFAULTS.enabled),
  sortOrder: z.number().int().min(0).max(10_000).default(REDACTION_RULE_DEFAULTS.sortOrder),
});
export type CreateCustomRedactionRuleInput = z.infer<typeof customRedactionRuleSchema>;

export const updateRedactionRuleSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  placeholderType: z.enum(PLACEHOLDER_TYPES).optional(),
  pattern: z.string().trim().min(1).max(512).optional(),
  flags: z.string().max(8).optional(),
  validator: z.enum(RULE_VALIDATORS).optional(),
  captureGroup: z.number().int().min(0).max(9).optional(),
  enabled: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
export type UpdateRedactionRuleInput = z.infer<typeof updateRedactionRuleSchema>;

function rowToRedactionRule(row: RedactionRuleRow): RedactionRule {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    category: z.enum(REDACTION_CATEGORIES).parse(row.category),
    placeholderType: z.enum(PLACEHOLDER_TYPES).parse(row.placeholderType),
    pattern: row.pattern,
    flags: row.flags,
    validator: z.enum(RULE_VALIDATORS).parse(row.validator),
    captureGroup: row.captureGroup,
    enabled: row.enabled,
    builtIn: row.builtIn,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listRedactionRules(handle: WebhookHubDbHandle): RedactionRule[] {
  return handle.db
    .select()
    .from(redactionRules)
    .orderBy(asc(redactionRules.sortOrder), asc(redactionRules.key))
    .all()
    .map(rowToRedactionRule);
}

export function listEnabledRedactionRules(handle: WebhookHubDbHandle): RedactionRule[] {
  return listRedactionRules(handle).filter((rule) => rule.enabled);
}

export function findRedactionRuleById(
  handle: WebhookHubDbHandle,
  id: string,
): RedactionRule | undefined {
  const row = handle.db.select().from(redactionRules).where(eq(redactionRules.id, id)).get();
  return row ? rowToRedactionRule(row) : undefined;
}

export function findRedactionRuleByKey(
  handle: WebhookHubDbHandle,
  key: string,
): RedactionRule | undefined {
  const row = handle.db.select().from(redactionRules).where(eq(redactionRules.key, key)).get();
  return row ? rowToRedactionRule(row) : undefined;
}

/**
 * Inserts missing built-in rules and refreshes code-owned fields on existing rows idempotently.
 * Operator enable/disable decisions survive restarts; patterns, flags, validators and ordering are
 * owned by the definitions so detector fixes ship with the binary.
 */
export function ensureBuiltInRedactionRules(handle: WebhookHubDbHandle, nowMs = Date.now()): void {
  const nowIso = new Date(nowMs).toISOString();
  const existingById = new Map(
    handle.db
      .select()
      .from(redactionRules)
      .where(eq(redactionRules.builtIn, true))
      .all()
      .map((row) => [row.id, row]),
  );

  handle.client.transaction(() => {
    BUILT_IN_REDACTION_RULES.forEach((rule, index) => {
      const id = `builtin:${rule.key}`;
      const values: RedactionRuleInsert = {
        id,
        key: rule.key,
        name: rule.name,
        description: rule.description ?? REDACTION_RULE_DEFAULTS.description,
        category: rule.category,
        placeholderType: rule.placeholderType,
        pattern: rule.pattern,
        flags: rule.flags ?? REDACTION_RULE_DEFAULTS.flags,
        validator: rule.validator ?? REDACTION_RULE_DEFAULTS.validator,
        captureGroup: rule.captureGroup ?? REDACTION_RULE_DEFAULTS.captureGroup,
        enabled: true,
        builtIn: true,
        sortOrder: (index + 1) * 10,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const existing = existingById.get(id);
      if (!existing) {
        handle.db.insert(redactionRules).values(values).run();
        return;
      }
      if (
        existing.name === values.name &&
        existing.description === values.description &&
        existing.category === values.category &&
        existing.placeholderType === values.placeholderType &&
        existing.pattern === values.pattern &&
        existing.flags === values.flags &&
        existing.validator === values.validator &&
        existing.captureGroup === values.captureGroup &&
        existing.sortOrder === values.sortOrder
      ) {
        return;
      }
      handle.db
        .update(redactionRules)
        .set({
          name: values.name,
          description: values.description,
          category: values.category,
          placeholderType: values.placeholderType,
          pattern: values.pattern,
          flags: values.flags,
          validator: values.validator,
          captureGroup: values.captureGroup,
          sortOrder: values.sortOrder,
          updatedAt: values.updatedAt,
        })
        .where(eq(redactionRules.id, id))
        .run();
    });
  })();
}

export function createCustomRedactionRule(
  handle: WebhookHubDbHandle,
  input: CreateCustomRedactionRuleInput,
  nowMs = Date.now(),
): RedactionRule {
  const id = randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  const flags = compileSafePattern(input.pattern, input.flags).flags;
  assertCaptureGroupIndex(input.pattern, input.captureGroup);
  const values: RedactionRuleInsert = {
    id,
    key: `custom-${id}`,
    name: input.name,
    description: input.description,
    category: 'custom',
    placeholderType: input.placeholderType,
    pattern: input.pattern,
    flags,
    validator: input.validator,
    captureGroup: input.captureGroup,
    enabled: input.enabled,
    builtIn: false,
    sortOrder: input.sortOrder,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  handle.db.insert(redactionRules).values(values).run();
  const created = findRedactionRuleById(handle, id);
  if (!created) throw new Error('Created redaction rule could not be reloaded');
  return created;
}

export function updateRedactionRule(
  handle: WebhookHubDbHandle,
  id: string,
  patch: UpdateRedactionRuleInput,
  nowMs = Date.now(),
): RedactionRule | undefined {
  const existing = findRedactionRuleById(handle, id);
  if (!existing) return undefined;

  if (existing.builtIn) {
    const changedKeys = Object.keys(patch).filter((key) => key !== 'enabled');
    if (changedKeys.length > 0) {
      throw new RedactionRuleError('Built-in redaction rules only allow toggling enabled');
    }
    if (patch.enabled === undefined || patch.enabled === existing.enabled) return existing;
    handle.db
      .update(redactionRules)
      .set({ enabled: patch.enabled, updatedAt: new Date(nowMs).toISOString() })
      .where(eq(redactionRules.id, id))
      .run();
    return findRedactionRuleById(handle, id);
  }

  const merged = {
    name: patch.name ?? existing.name,
    description: patch.description ?? existing.description,
    placeholderType: patch.placeholderType ?? existing.placeholderType,
    pattern: patch.pattern ?? existing.pattern,
    flags: patch.flags ?? existing.flags,
    validator: patch.validator ?? existing.validator,
    captureGroup: patch.captureGroup ?? existing.captureGroup,
    enabled: patch.enabled ?? existing.enabled,
    sortOrder: patch.sortOrder ?? existing.sortOrder,
  };
  merged.flags = compileSafePattern(merged.pattern, merged.flags).flags;
  assertCaptureGroupIndex(merged.pattern, merged.captureGroup);

  if (
    merged.name === existing.name &&
    merged.description === existing.description &&
    merged.placeholderType === existing.placeholderType &&
    merged.pattern === existing.pattern &&
    merged.flags === existing.flags &&
    merged.validator === existing.validator &&
    merged.captureGroup === existing.captureGroup &&
    merged.enabled === existing.enabled &&
    merged.sortOrder === existing.sortOrder
  ) {
    return existing;
  }

  handle.db
    .update(redactionRules)
    .set({ ...merged, updatedAt: new Date(nowMs).toISOString() })
    .where(eq(redactionRules.id, id))
    .run();
  return findRedactionRuleById(handle, id);
}

export function deleteRedactionRule(handle: WebhookHubDbHandle, id: string): boolean {
  const existing = findRedactionRuleById(handle, id);
  if (!existing) return false;
  if (existing.builtIn) {
    throw new RedactionRuleError('Built-in redaction rules cannot be deleted');
  }
  handle.db.delete(redactionRules).where(eq(redactionRules.id, id)).run();
  return true;
}
