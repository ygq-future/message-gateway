import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RoutingRule } from './api';
import {
  detectMailboxPresetId,
  createSourceDraft,
  generateSourceKey,
  sourceAuthInfo,
  sourceKeyIsValid,
} from './components/source/model';
import { linkedRulesForSource, makeSourceRef, toggleRuleSource } from './components/source/rules';
import { SourceRuleLinks } from './components/source/SourceRuleLinks';
import { buildSourcePayload } from './components/source/model';

const baseRule: RoutingRule = {
  id: 'rule-1',
  name: 'Repo alerts',
  enabled: true,
  priority: 10,
  stopOnMatch: true,
  conditions: {},
  mode: 'direct',
  contentPreset: 'original',
  pushLocale: 'inherit',
  aiPolicy: 'inherit',
  aiFailureFallback: 'forward_original',
  aiFailureFallbackExplicit: true,
  targetChannelAlias: 'tg',
  targetChannelAliases: ['tg'],
  messageTemplate: '',
  version: 1,
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

describe('Personal source setup', () => {
  it('recognizes provider domains and keeps custom servers explicit', () => {
    expect(detectMailboxPresetId('test@GMAIL.com')).toBe('gmail');
    expect(detectMailboxPresetId('test@163.com')).toBe('mail_163');
    expect(detectMailboxPresetId('test@foxmail.com')).toBe('qq');
    expect(detectMailboxPresetId('test@icloud.com')).toBe('icloud');
    expect(detectMailboxPresetId('test@outlook.com')).toBe('outlook');
    expect(detectMailboxPresetId('test@gmail.com.example.org')).toBe('custom');
    expect(detectMailboxPresetId('test@')).toBeNull();
  });
  it('accepts names without Latin letters and generates a distinct authenticated JSON endpoint', () => {
    const key = generateSourceKey('服务器监控', [], 'deadbeef');
    const second = generateSourceKey('服务器监控', [key], 'deadbeef');
    expect(sourceKeyIsValid(second)).toBe(true);
    expect(second).not.toBe(key);
    const payload = buildSourcePayload(
      { ...createSourceDraft(), key, name: '服务器监控', secret: 'test-credential' },
      {},
    );
    expect(payload.auth.type).toBe('bearer');
    expect(payload.adapter.type).toBe('generic_json');
    expect(sourceAuthInfo(payload.auth, 'test-credential')).toBe(
      'Authorization: Bearer test-credential',
    );
    expect(sourceAuthInfo({ type: 'none' }, null)).toBeNull();
  });

  it('links every associated rule, including disabled, shared and all-sources rules', () => {
    const context = new Map([
      ['repo', 'webhook'],
      ['sms', 'sms'],
    ]);
    const rules: RoutingRule[] = [
      { ...baseRule, id: 'own', name: 'Own rule', conditions: { sourceKeys: ['repo'] } },
      {
        ...baseRule,
        id: 'off',
        name: 'Disabled rule',
        enabled: false,
        conditions: { sourceKeys: ['repo'] },
      },
      {
        ...baseRule,
        id: 'shared',
        name: 'Shared rule',
        conditions: { sourceKeys: ['repo', 'sms'] },
      },
      { ...baseRule, id: 'all', name: 'All sources', conditions: {} },
      { ...baseRule, id: 'mail', name: 'Mailbox rule', conditions: { mailboxIds: ['mbx-1'] } },
    ];
    const linked = linkedRulesForSource(rules, makeSourceRef('webhook', 'repo'), context);
    expect(linked.map((item) => item.rule.id)).toEqual(['own', 'off', 'shared', 'all']);
    expect(linked.find((item) => item.rule.id === 'off')?.disabled).toBe(true);
    expect(linked.find((item) => item.rule.id === 'shared')?.shared).toBe(true);
    expect(linked.find((item) => item.rule.id === 'all')).toMatchObject({
      shared: true,
      allSources: true,
    });
  });

  it('adds and removes a mailbox while preserving all other conditions', () => {
    const source = { kind: 'mailbox' as const, id: 'second', ref: 'mailbox:second' };
    const rule = {
      ...baseRule,
      conditions: { mailboxIds: ['first'], sourceTypes: ['email' as const] },
    };
    const conditions = toggleRuleSource(rule, source, undefined);
    expect(conditions).toEqual({ mailboxIds: ['first', 'second'], sourceTypes: ['email'] });
    if (!conditions) throw Error('Expected mailbox link');
    expect(toggleRuleSource({ ...rule, conditions }, source, undefined)).toEqual(rule.conditions);
    expect(toggleRuleSource(rule, { ...source, id: 'first' }, undefined)).toBeNull();
    expect(toggleRuleSource(baseRule, source, undefined)).toBeNull();
    expect(
      toggleRuleSource({ ...baseRule, conditions: { sourceKeys: ['repo'] } }, source, undefined),
    ).toBeNull();
  });
  it('preserves webhook type restrictions and refuses implicit all-source edits', () => {
    const source = { kind: 'webhook' as const, key: 'build', ref: 'webhook:build' };
    const rule = {
      ...baseRule,
      conditions: { sourceKeys: ['repo'], sourceTypes: ['webhook' as const] },
    };
    expect(toggleRuleSource(rule, source, 'webhook')).toEqual({
      sourceKeys: ['repo', 'build'],
      sourceTypes: ['webhook'],
    });
    expect(toggleRuleSource(rule, source, 'sms')).toBeNull();
    expect(
      toggleRuleSource({ ...baseRule, conditions: { mailboxIds: ['first'] } }, source, 'webhook'),
    ).toBeNull();
  });
  it('shows the linked rule editor as the action for configured sources', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="en-US" defaultTheme="light">
        <SourceRuleLinks
          sourceRef="webhook:repo"
          linkedRules={[
            {
              rule: { ...baseRule, id: 'rule/1', name: 'Repo alerts' },
              disabled: false,
              shared: false,
              allSources: false,
            },
          ]}
        />
      </MgUiProvider>,
    );
    expect(html).toContain('/routing?ruleId=rule%2F1');
    expect(html).not.toContain('/routing?sourceRef=webhook%3Arepo');
    expect(html).toContain('Repo alerts');
  });

  it('renders an explicit new-rule link when no rule is linked', () => {
    const html = renderToStaticMarkup(
      <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
        <SourceRuleLinks sourceRef="mailbox:mbx-1" linkedRules={[]} />
      </MgUiProvider>,
    );
    expect(html).toContain('/routing?sourceRef=mailbox%3Ambx-1');
    expect(html).toContain('暂无关联通知规则');
    expect(html).toContain('新建通知规则');
  });
});
