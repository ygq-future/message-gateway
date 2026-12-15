import { AI_POLICY_MAX_CHARS } from '../../ai-policy';
import type { TranslationKey } from '@mg/ui';
import type { AiPolicy, AiPolicyInput } from './api';

export const AI_POLICY_SECTIONS = [
  'urgency',
  'notification',
  'classification',
  'summary',
  'extra',
] as const;
export type AiPolicySection = (typeof AI_POLICY_SECTIONS)[number];

export type AiPolicyDraft = Record<AiPolicySection, string>;

export const AI_POLICY_SECTION_LABEL_KEYS = {
  urgency: 'hub.ai.policy.section.urgency',
  notification: 'hub.ai.policy.section.notification',
  classification: 'hub.ai.policy.section.classification',
  summary: 'hub.ai.policy.section.summary',
  extra: 'hub.ai.policy.section.extra',
} as const satisfies Record<AiPolicySection, TranslationKey>;

export const AI_POLICY_SECTION_HINT_KEYS = {
  urgency: 'hub.ai.policy.hint.urgency',
  notification: 'hub.ai.policy.hint.notification',
  classification: 'hub.ai.policy.hint.classification',
  summary: 'hub.ai.policy.hint.summary',
  extra: 'hub.ai.policy.hint.extra',
} as const satisfies Record<AiPolicySection, TranslationKey>;

export type AiPolicyErrorKey = 'hub.ai.policy.error.required' | 'hub.ai.policy.error.tooLong';

export interface AiPolicyValidation {
  section: AiPolicySection;
  errorKey: AiPolicyErrorKey;
}

export function toPolicyDraft(policy: AiPolicy): AiPolicyDraft {
  return { ...policy };
}

/** Field-ordered validation mirroring the API schema; returns the first problem only. */
export function validatePolicyDraft(draft: AiPolicyDraft): AiPolicyValidation | undefined {
  for (const section of AI_POLICY_SECTIONS) {
    const text = draft[section].trim();
    if (text.length === 0 && section !== 'extra') {
      return { section, errorKey: 'hub.ai.policy.error.required' };
    }
    if (text.length > AI_POLICY_MAX_CHARS) {
      return { section, errorKey: 'hub.ai.policy.error.tooLong' };
    }
  }
  return undefined;
}

export function toPolicyPayload(draft: AiPolicyDraft): AiPolicyInput {
  return {
    urgency: draft.urgency.trim(),
    notification: draft.notification.trim(),
    classification: draft.classification.trim(),
    summary: draft.summary.trim(),
    extra: draft.extra.trim(),
  };
}

/** Sections that differ from the built-in defaults; the server persists exactly these overrides. */
export function customizedPolicySections(
  draft: AiPolicyDraft,
  defaults: AiPolicy,
): AiPolicySection[] {
  return AI_POLICY_SECTIONS.filter((section) => draft[section].trim() !== defaults[section]);
}
