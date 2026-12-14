export const PLACEHOLDER_TYPES = [
  'OTP',
  'SECRET',
  'ID_CARD',
  'BANK_CARD',
  'PHONE',
  'EMAIL',
  'NAME',
  'ADDRESS',
  'ACCOUNT',
  'DATE',
  'IP',
  'URL',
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

/**
 * Detector seam. Deterministic rule detectors answer synchronously (the fast path, no extra
 * microtask); model-backed detectors such as AstrLink Guard may resolve asynchronously.
 */
export interface RedactionDetector {
  readonly id: string;
  detect(text: string): DetectedSpan[] | Promise<DetectedSpan[]>;
}

/** Detector guaranteed to answer synchronously; used on latency-sensitive local-only paths. */
export interface SyncRedactionDetector extends RedactionDetector {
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
