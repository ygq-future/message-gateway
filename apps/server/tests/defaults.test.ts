import { describe, expect, it } from 'bun:test';
import { DEFAULT_PORTS } from '@mg/shared';
import {
  AI_INPUT_WINDOW,
  DEFAULT_MESSAGE_TEMPLATE,
  DEFAULT_SOURCE_RATE_LIMIT,
  INGRESS_LIMITS,
  NETWORK_DEFAULTS,
  ROUTING_RULE_DEFAULTS,
  SOURCE_AUTH_DEFAULTS,
  SOURCE_DEFAULTS,
  SOURCE_REPLY_DEFAULTS,
} from '@mg/shared/contracts';
import { AI_INPUT_HEAD_CHARS, AI_INPUT_MAX_CHARS, AI_INPUT_TAIL_CHARS } from '../src/ai/triage';
import { routingRules, sources } from '../src/db/schema';
import { buildIngressNetworkState } from '../src/network';
import { routingRuleInputSchema } from '../src/routing/types';
import { sourceDefinitionSchema } from '../src/sources/config';
import { createTestRuntime } from './testing';

/**
 * The defaults module is the single source of truth: the API schemas and the Drizzle columns must
 * materialize the same values an operator sees in the console. A drift here is silent, so each
 * assertion compares a produced value against the centralized constant.
 */
describe('centralized configuration defaults', () => {
  it('derives the ingress port and bind state from the shared port map', () => {
    expect(NETWORK_DEFAULTS.port).toBe(DEFAULT_PORTS.webhookHubPublic);
    const state = buildIngressNetworkState(NETWORK_DEFAULTS, []);
    expect(state.port).toBe(DEFAULT_PORTS.webhookHubPublic);
    expect(state.bindHost).toBe('127.0.0.1');
  });

  it('fills a new routing rule with the documented policy defaults', () => {
    const rule = routingRuleInputSchema.parse({ name: 'route', targetChannelAlias: 'alerts' });
    expect(rule.enabled).toBe(ROUTING_RULE_DEFAULTS.enabled);
    expect(rule.priority).toBe(ROUTING_RULE_DEFAULTS.priority);
    expect(rule.stopOnMatch).toBe(ROUTING_RULE_DEFAULTS.stopOnMatch);
    expect(rule.mode).toBe(ROUTING_RULE_DEFAULTS.mode);
    expect(rule.contentPreset).toBe(ROUTING_RULE_DEFAULTS.directContentPreset);
    expect(rule.aiFailureFallback).toBe(ROUTING_RULE_DEFAULTS.aiFailureFallback);
    expect(rule.messageTemplate).toBe(DEFAULT_MESSAGE_TEMPLATE);

    const organize = routingRuleInputSchema.parse({
      name: 'organize',
      targetChannelAlias: 'alerts',
      mode: 'ai_organize',
    });
    expect(organize.aiPolicy).toBe(ROUTING_RULE_DEFAULTS.aiPolicy);
    expect(organize.contentPreset).toBe(ROUTING_RULE_DEFAULTS.contentPreset);
  });

  it('fills a new source with the documented source, auth and reply defaults', () => {
    const source = sourceDefinitionSchema.parse({
      key: 'demo',
      name: 'Demo',
      trustedInternal: true,
      adapter: { type: 'generic_text' },
    });
    expect(source.enabled).toBe(SOURCE_DEFAULTS.enabled);
    expect(source.mode).toBe(SOURCE_DEFAULTS.mode);
    expect(source.rateLimit).toEqual(DEFAULT_SOURCE_RATE_LIMIT);
    expect(source.dedupWindowSeconds).toBe(SOURCE_DEFAULTS.dedupWindowSeconds);
    expect(source.reply.status).toBe(SOURCE_REPLY_DEFAULTS.status);
    expect(source.reply.bodyType).toBe(SOURCE_REPLY_DEFAULTS.bodyType);

    const hmac = sourceDefinitionSchema.parse({
      key: 'signed',
      name: 'Signed',
      trustedInternal: true,
      adapter: { type: 'generic_text' },
      auth: { type: 'hmac' },
    });
    expect(hmac.auth).toMatchObject({
      payloadMode: SOURCE_AUTH_DEFAULTS.payloadMode,
      requireTimestamp: SOURCE_AUTH_DEFAULTS.requireTimestamp,
      signatureHeader: SOURCE_AUTH_DEFAULTS.signatureHeader,
      timestampHeader: SOURCE_AUTH_DEFAULTS.timestampHeader,
      timestampToleranceSeconds: SOURCE_AUTH_DEFAULTS.timestampToleranceSeconds,
    });
  });

  it('keeps Drizzle column fallbacks on the same values', () => {
    expect(sources.mode.default).toBe(SOURCE_DEFAULTS.mode);
    expect(sources.dedupWindowSeconds.default).toBe(SOURCE_DEFAULTS.dedupWindowSeconds);
    expect(routingRules.priority.default).toBe(ROUTING_RULE_DEFAULTS.priority);
    expect(routingRules.mode.default).toBe(ROUTING_RULE_DEFAULTS.mode);
  });

  it('aligns AI window exports and reads bounded MG_WEBHOOK_MAX_BODY_BYTES from env', () => {
    expect(AI_INPUT_HEAD_CHARS).toBe(AI_INPUT_WINDOW.headChars);
    expect(AI_INPUT_TAIL_CHARS).toBe(AI_INPUT_WINDOW.tailChars);
    expect(AI_INPUT_MAX_CHARS).toBe(AI_INPUT_WINDOW.maxChars);

    const previous = Bun.env.MG_WEBHOOK_MAX_BODY_BYTES;
    try {
      Bun.env.MG_WEBHOOK_MAX_BODY_BYTES = '2097152';
      const overridden = createTestRuntime();
      try {
        expect(overridden.webhookMaxBodyBytes).toBe(2_097_152);
      } finally {
        overridden.close();
      }

      Bun.env.MG_WEBHOOK_MAX_BODY_BYTES = '9999999999';
      const clamped = createTestRuntime();
      try {
        expect(clamped.webhookMaxBodyBytes).toBe(INGRESS_LIMITS.webhookMaxBodyBytesMax);
      } finally {
        clamped.close();
      }
    } finally {
      if (previous === undefined) delete Bun.env.MG_WEBHOOK_MAX_BODY_BYTES;
      else Bun.env.MG_WEBHOOK_MAX_BODY_BYTES = previous;
    }
  });
});
