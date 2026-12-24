import type { AdminSource, RoutingRule, SourceAdapter } from '@mg/shared/contracts';
import { describe, expect, it } from 'bun:test';
import { MgUiProvider } from '@mg/ui';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourceIdentityFields } from '../src/features/source/SourceDrawer';
import { AdapterSection, WebhookSubtitle } from '../src/features/source/AdapterSection';
import { WebhookSettings } from '../src/features/source/WebhookSettings';
import {
  createSourceDraft,
  generateSourceKey,
  keyFromSourceName,
  sourceAuthInfo,
  shoutrrrUrl,
  sourceKeyIsValid,
  type SourceDraft,
} from '../src/features/source/model';
import {
  SourceRuleContext,
  linkedRulesForSource,
  makeSourceRef,
  remapRulesForRenamedSource,
  toggleRuleSource,
} from '../src/features/source/rules';
import { SourceRuleLinks } from '../src/features/source/SourceRuleLinks';
import { buildSourcePayload } from '../src/features/source/model';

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

  it('derives memorable keys from display names by replacing spaces and special chars with hyphens', () => {
    expect(keyFromSourceName('Beszel')).toBe('beszel');
    expect(keyFromSourceName('  My Beszel / Prod_01.net!  ')).toBe('my-beszel-prod-01-net');
    expect(keyFromSourceName('Beszel', ['beszel'])).toBe('beszel-2');
    expect(keyFromSourceName('服务器监控', [], 'deadbeef')).toBe('hook-deadbeef');
    expect(sourceKeyIsValid(keyFromSourceName('CPU & Disk Alert'))).toBe(true);
  });

  it('keeps linked rules matched immediately after a webhook source key is renamed', () => {
    const rules: RoutingRule[] = [
      {
        ...baseRule,
        id: 'own',
        name: 'Beszel rule',
        conditions: { sourceKeys: ['test-f877df95'] },
      },
      { ...baseRule, id: 'other', name: 'Other rule', conditions: { sourceKeys: ['other'] } },
    ];
    const remapped = remapRulesForRenamedSource(rules, 'test-f877df95', 'beszel');
    const linked = linkedRulesForSource(
      remapped,
      makeSourceRef('webhook', 'beszel'),
      new Map([['beszel', 'generic_json']]),
    );
    expect(linked.map((item) => item.rule.id)).toEqual(['own']);
  });

  it('links every associated rule, including disabled, shared and all-sources rules', () => {
    const context = new Map([
      ['repo', 'generic_json' as const],
      ['sms', 'android_income_sms_gateway_webhook' as const],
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
    ).toEqual({ sourceKeys: ['repo'], mailboxIds: ['second'], sourceMatch: 'any' });
  });
  it('preserves webhook format restrictions and refuses implicit all-source edits', () => {
    const source = { kind: 'webhook' as const, key: 'build', ref: 'webhook:build' };
    const rule = {
      ...baseRule,
      conditions: {
        sourceKeys: ['repo'],
        sourceTypes: ['webhook' as const],
        adapterTypes: ['generic_json' as const],
      },
    };
    expect(toggleRuleSource(rule, source, 'generic_json')).toEqual({
      sourceKeys: ['repo', 'build'],
      sourceTypes: ['webhook'],
      adapterTypes: ['generic_json'],
    });
    expect(toggleRuleSource(rule, source, 'android_income_sms_gateway_webhook')).toBeNull();
    const mailRule = { ...baseRule, conditions: { mailboxIds: ['first'] } };
    const conditions = toggleRuleSource(mailRule, source, 'generic_json');
    if (!conditions) throw Error('Missing shared conditions');
    const shared = { ...baseRule, conditions };
    for (const ref of ['mailbox:first', 'webhook:build']) {
      expect(
        linkedRulesForSource([shared], ref, new Map([['build', 'generic_json']]))[0]?.shared,
      ).toBe(true);
    }
    expect(toggleRuleSource(shared, source, 'generic_json')).toEqual(mailRule.conditions);
    expect(
      toggleRuleSource(shared, { kind: 'mailbox', id: 'first', ref: 'mailbox:first' }, undefined),
    ).toEqual({ sourceKeys: ['build'] });
  });
  for (const ref of ['mailbox:first', 'webhook:repo']) {
    it(`offers existing rules and creation until ${ref} has a rule`, () => {
      const adapterTypes = new Map([['repo', 'generic_json' as const]]);
      const render = (rules: RoutingRule[]) =>
        renderZh(
          <SourceRuleContext
            value={{ rules, adapterTypes, destinations: new Map(), busy: false, save: () => {} }}
          >
            <SourceRuleLinks
              sourceRef={ref}
              linkedRules={linkedRulesForSource(rules, ref, adapterTypes)}
            />
          </SourceRuleContext>,
        );
      const empty = render([]);
      expect(empty).toContain('新建通知规则');
      expect(empty).not.toContain('role="combobox"');
      const unlinked = render([
        {
          ...baseRule,
          conditions: ref.startsWith('mailbox')
            ? { sourceKeys: ['repo'] }
            : { mailboxIds: ['first'] },
        },
      ]);
      expect(unlinked).toContain('role="combobox"');
      expect(unlinked).toContain('新建通知规则');
      const linked = render([
        {
          ...baseRule,
          conditions: { mailboxIds: ['first'], sourceKeys: ['repo'], sourceMatch: 'any' },
        },
      ]);
      expect(linked).toContain('role="combobox"');
      expect(linked).toContain('Repo alerts');
      expect(linked).not.toContain('新建通知规则');
    });
  }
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
    expect(html).not.toContain('role="combobox"');
    expect(html).toContain('新建通知规则');
  });

  it('prefixes edit and new-rule links with the configured console base path', () => {
    const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const stubDocument = {
      querySelector(selector: string) {
        if (selector !== 'meta[name="mg-base-path"]') return null;
        return { getAttribute: (name: string) => (name === 'content' ? '/console' : null) };
      },
    };
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: stubDocument,
    });
    try {
      const editHtml = renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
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
      expect(editHtml).toContain('href="/console/routing?ruleId=rule%2F1"');
      expect(editHtml).not.toContain('target="_blank"');

      const newHtml = renderToStaticMarkup(
        <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
          <SourceRuleLinks sourceRef="mailbox:mbx-1" linkedRules={[]} />
        </MgUiProvider>,
      );
      expect(newHtml).toContain('href="/console/routing?sourceRef=mailbox%3Ambx-1"');
      expect(newHtml).not.toContain('target="_blank"');
    } finally {
      if (prevDocument === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocument);
      }
    }
  });
});

function renderZh(node: ReactNode) {
  return renderToStaticMarkup(
    <MgUiProvider defaultLocale="zh-CN" defaultTheme="light">
      {node}
    </MgUiProvider>,
  );
}

function renderWebhookSettings(
  draft: SourceDraft,
  source: AdminSource | null = null,
  openAdvanced = false,
) {
  return renderZh(
    <WebhookSettings
      draft={draft}
      patch={() => {}}
      source={source}
      hookUrl="https://hooks.example.test/demo"
      openAdvanced={openAdvanced}
      setKeyTouched={() => {}}
      followNameKey={() => {}}
      regenerateKey={() => {}}
      setQrOpen={() => {}}
    />,
  );
}

function splitAdvanced(html: string) {
  const index = html.indexOf('<details');
  expect(index).toBeGreaterThan(-1);
  return { basic: html.slice(0, index), advanced: html.slice(index) };
}

describe('Webhook list subtitles', () => {
  const cases: [SourceAdapter, string][] = [
    [{ type: 'generic_json', mapping: { titlePath: 'title', contentPath: 'message' } }, 'Shoutrrr'],
    [{ type: 'android_income_sms_gateway_webhook' }, '短信转发'],
    [{ type: 'generic_json', mapping: { contentPath: 'message' } }, 'JSON'],
    [
      {
        type: 'generic_json',
        mapping: { titlePath: 'title', contentPath: 'message', tagsPath: 'tags' },
      },
      'JSON',
    ],
    [{ type: 'generic_form', mapping: { contentPath: 'message' } }, '表单'],
    [{ type: 'generic_text' }, '纯文本'],
  ];
  for (const [adapter, label] of cases) {
    it(`shows Webhook · ${label} for ${JSON.stringify(adapter)}`, () => {
      const html = renderZh(<WebhookSubtitle source={{ adapter, auth: { type: 'bearer' } }} />);
      expect(html).toContain(`>Webhook · ${label}</span>`);
      expect(html).toContain(`title="Webhook · ${label}"`);
    });
  }
});

describe('Source drawer configuration layout', () => {
  it('provides a Shoutrrr sender address for HTTP listeners and HTTPS reverse proxies', () => {
    expect(shoutrrrUrl('http://192.168.1.10:3000/hooks/nas', 'a+b&c')).toBe(
      'generic://192.168.1.10:3000/hooks/nas?template=json&disabletls=yes&@Authorization=Bearer%20a%2Bb%26c',
    );
    expect(shoutrrrUrl('https://notify.example/base/hooks/monitor', 'key')).toBe(
      'generic://notify.example/base/hooks/monitor?template=json&@Authorization=Bearer%20key',
    );
    const createHtml = renderWebhookSettings({ ...createSourceDraft(), adapterType: 'shoutrrr' });
    expect(createHtml).toContain('role="note"');
    expect(createHtml).toContain('generic://');
    expect(createHtml).toContain('Beszel');
    expect(createHtml).not.toContain('公网接入地址');
    expect(createHtml).not.toContain('source-mapping-content');

    const existingShoutrrr = {
      id: 'src-shoutrrr',
      key: 'beszel',
      name: 'Beszel',
      enabled: true,
      mode: 'pipeline',
      auth: { type: 'bearer' },
      hasAuthSecret: true,
      trustedInternal: false,
      adapter: { type: 'generic_json', mapping: { titlePath: 'title', contentPath: 'message' } },
      rateLimit: { limit: 120, windowSeconds: 60 },
      dedupWindowSeconds: 300,
      dedupHeaderName: null,
      reply: { status: 200, headers: {}, body: { ok: true }, bodyType: 'json' },
      createdAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    } satisfies AdminSource;
    const editHtml = renderWebhookSettings(
      { ...createSourceDraft(), adapterType: 'shoutrrr' },
      existingShoutrrr,
    );
    expect(editHtml).toContain('role="note"');
    expect(editHtml).toContain('仅在保存时显示一次');
    expect(editHtml).toContain('更换密钥（或修改 Key）并保存');
    expect(editHtml).toContain('原 Shoutrrr 地址立即失效');
    expect(editHtml).toContain('自动轮换密钥');
    expect(editHtml).toContain('跟随名称');
    expect(editHtml).not.toMatch(/<input[^>]*id="source-key"[^>]*disabled/);
    expect(editHtml).not.toMatch(/<details[^>]*\bopen[ =>]/);
    expect(editHtml).not.toContain('公网接入地址');

    const editAdvancedHtml = renderWebhookSettings(
      { ...createSourceDraft(), adapterType: 'shoutrrr' },
      existingShoutrrr,
      true,
    );
    expect(editAdvancedHtml).toMatch(/<details[^>]*\bopen(?:=""|\s|>)/);

    const convertHtml = renderWebhookSettings(
      { ...createSourceDraft(), adapterType: 'shoutrrr' },
      {
        ...existingShoutrrr,
        adapter: { type: 'generic_json', mapping: { contentPath: 'text' } },
      },
    );
    expect(convertHtml).toContain('切换为 Shoutrrr');
    expect(convertHtml).toContain('更换密钥并保存');

    const convertNoSecretHtml = renderWebhookSettings(
      { ...createSourceDraft(), adapterType: 'shoutrrr' },
      {
        ...existingShoutrrr,
        auth: { type: 'none' },
        hasAuthSecret: false,
        adapter: { type: 'generic_text' },
      },
    );
    expect(convertNoSecretHtml).toContain('保存后显示一次');
  });

  it('places the enabled switch beside the name input outside advanced settings', () => {
    const html = renderZh(
      <SourceIdentityFields
        name="Android relay"
        enabled
        adapterType="generic_json"
        onNameChange={() => {}}
        onEnabledChange={() => {}}
        onAdapterTypeChange={() => {}}
      />,
    );
    expect(html).toContain('id="source-name"');
    expect(html).toContain('id="source-enabled"');
    expect(html).toContain('启用此接入源');
    expect(html.indexOf('id="source-name"')).toBeLessThan(html.indexOf('id="source-enabled"'));
    expect(html.indexOf('id="source-enabled"')).toBeLessThan(html.indexOf('接收格式'));
    expect(html).not.toContain('<details');
  });

  it('keeps required format mapping and common settings in the basic area', () => {
    const replyDraft = {
      ...createSourceDraft(),
      adapterType: 'generic_form',
      mode: 'reply',
    } as const;
    const html = renderWebhookSettings(replyDraft);
    const { basic, advanced } = splitAdvanced(html);

    for (const content of [
      '字段映射',
      'id="source-mapping-content"',
      '处理模式',
      '同步应答',
      'id="source-reply-status"',
      'id="source-reply-body"',
      '公网接入地址',
    ]) {
      expect(basic).toContain(content);
    }
    expect(basic).not.toContain('事件类型');
    for (const content of ['id="source-key"', '鉴权', '限流', '去重']) {
      expect(advanced).toContain(content);
    }
    expect(advanced).not.toContain('原始报文');
    expect(advanced).not.toContain('source-mapping-content');
    expect(advanced).not.toContain('source-reply-status');
    expect(advanced).not.toContain('source-reply-body');
    expect(html).not.toContain('启用此接入源');
  });

  it('shows format-specific mapping or guides without hiding them in advanced settings', () => {
    const mapping = renderZh(
      <AdapterSection
        draft={{ ...createSourceDraft(), adapterType: 'generic_json' }}
        patch={() => {}}
        patchMapping={() => {}}
        hookUrl="https://hooks.example.test/demo"
      />,
    );
    expect(mapping).toContain('id="source-mapping-content"');
    expect(mapping).not.toContain('App 配置指引');

    const guide = renderZh(
      <AdapterSection
        draft={{ ...createSourceDraft(), adapterType: 'android_income_sms_gateway_webhook' }}
        patch={() => {}}
        patchMapping={() => {}}
        hookUrl="https://hooks.example.test/demo"
      />,
    );
    expect(guide).toContain('App 配置指引');
    expect(guide).not.toContain('source-mapping-content');

    const plain = renderZh(
      <AdapterSection
        draft={{ ...createSourceDraft(), adapterType: 'generic_text' }}
        patch={() => {}}
        patchMapping={() => {}}
        hookUrl="https://hooks.example.test/demo"
      />,
    );
    expect(plain).not.toContain('source-mapping-content');
    expect(plain).not.toContain('App 配置指引');
  });

  it('keeps signature parameters in a separate disclosure inside advanced settings and gates timestamp fields by mode', () => {
    const baseDraft = createSourceDraft();
    expect(baseDraft.hmac.payloadMode).toBe('raw-body');
    expect(baseDraft.hmac.requireTimestamp).toBe(false);

    // Default raw-body mode without anti-replay: only core signature fields + opt-in toggle.
    const defaultHtml = renderWebhookSettings({ ...baseDraft, authType: 'hmac' });
    const { advanced: defaultAdvanced } = splitAdvanced(defaultHtml);
    expect(defaultAdvanced).toMatch(
      /<details[^>]*><summary[^>]*>.*高级设置.*<details[^>]*><summary[^>]*>.*签名参数/s,
    );
    expect(defaultAdvanced).not.toMatch(/<details[^>]*\bopen[ =>]/);
    expect(defaultAdvanced).toContain('source-hmac-require-timestamp');
    expect(defaultAdvanced).toContain('如 sha256=，留空无前缀');
    expect(defaultAdvanced).not.toContain('source-hmac-tolerance');
    expect(defaultAdvanced).not.toContain('时间戳 Header 名称');
    expect(defaultAdvanced).not.toContain('时间戳单位');
    expect(defaultAdvanced).not.toContain('拼接顺序');
    expect(defaultAdvanced).not.toContain('拼接分隔符');

    // Opt-in anti-replay on raw-body: shows timestamp header + tolerance, still hides concat fields.
    const optInHtml = renderWebhookSettings({
      ...baseDraft,
      authType: 'hmac',
      hmac: { ...baseDraft.hmac, requireTimestamp: true },
    });
    expect(optInHtml).toContain('source-hmac-require-timestamp');
    expect(optInHtml).toContain('时间戳 Header 名称');
    expect(optInHtml).toContain('source-hmac-tolerance');
    expect(optInHtml).not.toContain('拼接顺序');
    expect(optInHtml).not.toContain('拼接分隔符');
    expect(optInHtml).not.toContain('时间戳单位');

    // raw-body+ts mode: hides toggle, shows timestamp + concat fields + live formula preview.
    const bodyTsHtml = renderWebhookSettings({
      ...baseDraft,
      authType: 'hmac',
      hmac: {
        ...baseDraft.hmac,
        payloadMode: 'raw-body+ts',
        timestampOrder: 'ts-first',
        timestampSeparator: '',
      },
    });
    expect(bodyTsHtml).not.toContain('source-hmac-require-timestamp');
    expect(bodyTsHtml).toContain('时间戳 Header 名称');
    expect(bodyTsHtml).toContain('source-hmac-tolerance');
    expect(bodyTsHtml).toContain('拼接顺序');
    expect(bodyTsHtml).toContain('拼接分隔符');
    expect(bodyTsHtml).toContain('签名原文：&lt;timestamp&gt;&lt;rawBody&gt;');
    expect(bodyTsHtml).not.toContain('时间戳单位');

    // Payload builder preserves empty separator and requireTimestamp flag.
    const builtRaw = buildSourcePayload(
      { ...baseDraft, key: 'gh', name: 'GH', authType: 'hmac' },
      {},
    );
    expect(builtRaw.auth).toMatchObject({
      type: 'hmac',
      payloadMode: 'raw-body',
      requireTimestamp: false,
      timestampUnit: 'auto',
    });
    const builtTs = buildSourcePayload(
      {
        ...baseDraft,
        key: 'ts-hook',
        name: 'TS Hook',
        authType: 'hmac',
        hmac: {
          ...baseDraft.hmac,
          payloadMode: 'raw-body+ts',
          timestampOrder: 'ts-first',
          timestampSeparator: '',
        },
      },
      {},
    );
    expect(builtTs.auth).toMatchObject({
      type: 'hmac',
      payloadMode: 'raw-body+ts',
      requireTimestamp: true,
      timestampOrder: 'ts-first',
      timestampSeparator: '',
      timestampUnit: 'auto',
    });
  });
});
