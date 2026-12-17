import { describe, expect, it } from 'bun:test';
import type { SourceNotificationSummary } from './api';

import {
  detectMailboxPresetId,
  createSourceDraft,
  generateSourceKey,
  sourceAuthInfo,
  sourceKeyIsValid,
} from './components/source/model';
import { initialNotifyDraft, planNotificationSave } from './components/source/notifications';
import { buildSourcePayload } from './components/source/model';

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
  const rule: SourceNotificationSummary = {
    sourceRef: 'webhook:repo',
    kind: 'simple',
    paused: false,
    pausedAt: null,
    mode: 'direct',
    ruleId: 'one',
    ruleVersion: 2,
    activeRuleCount: 1,
    rules: [],
    targetChannelAliases: ['private'],
  };
  it('keeps new sources unset and metadata changes independent of paused or disabled notifications', () => {
    expect(initialNotifyDraft().enableNotify).toBe(false);
    expect(initialNotifyDraft().mode).toBe('direct');
    expect(initialNotifyDraft(undefined, true).mode).toBe('ai_organize');
    expect(initialNotifyDraft(rule, false).mode).toBe('direct');
    for (const summary of [
      { ...rule, paused: true },
      { ...rule, activeRuleCount: 0 },
    ]) {
      const draft = initialNotifyDraft(summary);
      expect(draft.enableNotify).toBe(false);
      expect(planNotificationSave(summary, draft, { ...draft })).toEqual({ kind: 'none' });
    }
  });
  it('pauses one source and protects shared rules from quick edits', () => {
    const base = initialNotifyDraft(rule);
    expect(planNotificationSave(rule, base, { ...base, enableNotify: false })).toEqual({
      kind: 'pause',
    });
    expect(
      planNotificationSave({ ...rule, kind: 'complex' }, base, { ...base, mode: 'ai_filter' }),
    ).toEqual({ kind: 'none' });
    const paused = { ...rule, paused: true };
    expect(planNotificationSave(paused, initialNotifyDraft(paused), base)).toEqual({
      kind: 'upsert',
      resume: true,
    });
  });
});
