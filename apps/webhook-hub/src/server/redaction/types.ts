export const PLACEHOLDER_TYPES = [
  'OTP',
  'SECRET',
  'ID_CARD',
  'BANK_CARD',
  'PHONE',
  'CUSTOM',
] as const;
export type PlaceholderType = (typeof PLACEHOLDER_TYPES)[number];

export const REDACTION_CATEGORIES = ['gitleaks', 'cn_privacy', 'custom'] as const;
export type RedactionCategory = (typeof REDACTION_CATEGORIES)[number];

export const RULE_VALIDATORS = ['none', 'cn_id', 'luhn'] as const;
export type RuleValidator = (typeof RULE_VALIDATORS)[number];

export interface DetectedSpan {
  start: number;
  end: number;
  type: PlaceholderType;
  value: string;
  ruleId: string;
  ruleKey: string;
  sortOrder: number;
}

export interface RedactionDetector {
  readonly id: string;
  detect(text: string): DetectedSpan[];
}

export interface RedactionSpanReport {
  start: number;
  end: number;
  type: PlaceholderType;
  placeholder: string;
  ruleId: string;
  ruleKey: string;
}

export type SafeEventField =
  'title' | 'content' | 'sender.name' | 'sender.address' | 'sender.platformId';

export interface FieldRedactionReport {
  field: SafeEventField;
  spans: RedactionSpanReport[];
}
