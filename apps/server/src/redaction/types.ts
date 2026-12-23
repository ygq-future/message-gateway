import {
  PLACEHOLDER_TYPES,
  REDACTION_CATEGORIES,
  RULE_VALIDATORS,
  type FieldRedactionReport,
  type PlaceholderType,
  type RedactionCategory,
  type RedactionSpanReport,
  type RuleValidator,
} from '@mg/shared/contracts';

export {
  PLACEHOLDER_TYPES,
  REDACTION_CATEGORIES,
  RULE_VALIDATORS,
  type FieldRedactionReport,
  type PlaceholderType,
  type RedactionCategory,
  type RedactionSpanReport,
  type RuleValidator,
};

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

export type SafeEventField = FieldRedactionReport['field'];
