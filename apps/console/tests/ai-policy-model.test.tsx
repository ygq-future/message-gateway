import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { AI_POLICY_DEFAULTS, AI_POLICY_MAX_CHARS } from '@mg/webhook-hub/ai-policy';
import {
  AI_POLICY_SECTIONS,
  customizedPolicySections,
  toPolicyDraft,
  toPolicyPayload,
  validatePolicyDraft,
} from '../src/features/ai/ai-policy-model';
import { AiPolicyFixedConstraints } from '../src/features/ai/AiPolicyDrawer';
import { AiPage } from '../src/pages/AiPage';

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
      {node}
    </MgUiProvider>,
  );

describe('AI policy draft model', () => {
  it('accepts the built-in defaults and keeps the optional extra section empty', () => {
    const draft = toPolicyDraft(AI_POLICY_DEFAULTS);
    expect(validatePolicyDraft(draft)).toBeUndefined();
    expect(toPolicyPayload(draft)).toEqual(AI_POLICY_DEFAULTS);
    expect(customizedPolicySections(draft, AI_POLICY_DEFAULTS)).toEqual([]);
  });

  it('rejects an emptied required section but allows an empty extra section', () => {
    const draft = toPolicyDraft(AI_POLICY_DEFAULTS);
    expect(validatePolicyDraft({ ...draft, extra: '' })).toBeUndefined();
    expect(validatePolicyDraft({ ...draft, summary: '   ' })).toEqual({
      section: 'summary',
      errorKey: 'hub.ai.policy.error.required',
    });
    expect(
      validatePolicyDraft({ ...draft, classification: 'x'.repeat(AI_POLICY_MAX_CHARS + 1) }),
    ).toEqual({ section: 'classification', errorKey: 'hub.ai.policy.error.tooLong' });
  });

  it('reports exactly the sections that differ from the defaults and trims the payload', () => {
    const draft = { ...toPolicyDraft(AI_POLICY_DEFAULTS), extra: '  优先处理发票  ' };
    expect(customizedPolicySections(draft, AI_POLICY_DEFAULTS)).toEqual(['extra']);
    expect(toPolicyPayload(draft).extra).toBe('优先处理发票');
    expect(AI_POLICY_SECTIONS).toContain('ignoreWords');
    expect(toPolicyPayload({ ...draft, ignoreWords: '  优惠券\n团购  ' }).ignoreWords).toBe(
      '优惠券\n团购',
    );
  });

  it('flags a whitespace-only urgency policy before saving', () => {
    const draft = { ...AI_POLICY_DEFAULTS, urgency: '  \n ' };
    expect(validatePolicyDraft(draft)?.section).toBe('urgency');
  });
});

describe('AI policy surfaces', () => {
  it('renders the read-only fixed safety constraints the server always appends', () => {
    const html = render(<AiPolicyFixedConstraints />);
    expect(html).toContain('固定安全约束');
    expect(html).toContain('占位符');
    expect(html).not.toContain('<textarea');
  });

  it('offers the global prompt card on the AI page without exposing any key material', () => {
    const html = render(<AiPage />);
    expect(html).toContain('全局提示词');
    expect(html).toContain('编辑全局提示词');
    expect(html).not.toContain('apiKey');
  });
});
