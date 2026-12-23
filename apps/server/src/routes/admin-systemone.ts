import { formatZodIssues, preserveRedactedProxyUrl, readJsonBody } from '@mg/shared';
import {
  isLocalSystemOneUrl,
  PROXY_UNAVAILABLE_CODE,
  systemOneProbeRequestSchema,
  systemOneSettingsInputSchema,
  systemOneTestRequestSchema,
} from '@mg/shared/contracts';
import { resolveCreateProxy } from '@mg/shared/proxy';
import type { Hono } from 'hono';
import { classifyEventWithSystemOne, probeSystemOneEndpoint } from '../ai/systemone';
import { createAiProviderFetch } from '../outbound-proxy';
import { checkEffectiveProxy, PROXY_UNAVAILABLE_MESSAGE } from '../proxy-monitor';
import type { WebhookHubRuntime } from '../runtime';
import { triageLocalEvent } from '../routing/otp-detection';
import {
  beginSystemOneProbe,
  getDefaultProxyUrl,
  getSystemOneConfig,
  recordSystemOneProbeResult,
  setSystemOneConfig,
  SettingValidationError,
  SystemOneNotReadyError,
  toSystemOneSettingsView,
} from '../settings';

/**
 * System One protocol administration API (`POST /v1/systemone` fast-path gate).
 * API keys are encrypted at rest and never returned; interactive probes and tests honour the
 * configured proxy policy and redact event payloads through the same Vault boundary as production.
 */
export function registerAdminSystemOneRoutes(app: Hono, runtime: WebhookHubRuntime): void {
  app.get('/api/systemone', (c) => {
    const config = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
    return c.json({ ok: true, settings: toSystemOneSettingsView(config) });
  });

  app.put('/api/systemone', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = systemOneSettingsInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid System One settings payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    if (runtime.proxyMonitor && parsed.data.proxyMode === 'custom' && parsed.data.proxyUrl) {
      const stored = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
      const nextUrl =
        preserveRedactedProxyUrl(parsed.data.proxyUrl, stored.proxyUrl) ?? parsed.data.proxyUrl;
      const proxyChanged = stored.proxyMode !== 'custom' || nextUrl !== stored.proxyUrl;
      if (proxyChanged) {
        const check = await runtime.proxyMonitor.checkUrl(nextUrl, {
          immediateFailure: true,
          suppressAlerts: true,
        });
        if (!check.ok) {
          return c.json(
            {
              ok: false,
              code: PROXY_UNAVAILABLE_CODE,
              error: `自定义代理不可用，无法保存：${check.error ?? '连接失败'}`,
              proxyError: check.error,
            },
            400,
          );
        }
      }
    }
    try {
      const updated = setSystemOneConfig(
        runtime.db,
        parsed.data,
        runtime.secrets.encryptKey,
        runtime.now(),
      );
      return c.json({ ok: true, settings: toSystemOneSettingsView(updated) });
    } catch (err) {
      if (err instanceof SystemOneNotReadyError) {
        return c.json({ ok: false, code: err.code, error: err.message }, 409);
      }
      if (err instanceof SettingValidationError) {
        return c.json({ ok: false, error: err.message }, 400);
      }
      throw err;
    }
  });

  app.post('/api/systemone/probe', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = systemOneProbeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid System One probe payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const stored = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
    const targetBaseUrl = parsed.data.baseUrl ?? stored.baseUrl;
    const targetModel = parsed.data.model ?? stored.model;
    const targetApiKey =
      parsed.data.apiKey && parsed.data.apiKey.length > 0 ? parsed.data.apiKey : stored.apiKey;
    const incomingProxy =
      parsed.data.proxyUrl !== undefined
        ? preserveRedactedProxyUrl(parsed.data.proxyUrl, stored.proxyUrl)
        : stored.proxyUrl;
    const proxy = resolveCreateProxy(parsed.data.proxyMode ?? stored.proxyMode, incomingProxy);
    if (!proxy.ok) {
      return c.json({ ok: false, error: proxy.error }, 400);
    }
    if (!isLocalSystemOneUrl(targetBaseUrl) && !targetApiKey) {
      return c.json({
        ok: true,
        available: false,
        latencyMs: 0,
        persisted: false,
        error: 'API Key is required for remote System One endpoints.',
        settings: toSystemOneSettingsView(stored),
      });
    }

    const matchesStoredConnection =
      targetBaseUrl === stored.baseUrl &&
      targetModel === stored.model &&
      targetApiKey === stored.apiKey &&
      proxy.proxyMode === stored.proxyMode &&
      proxy.proxyUrl === stored.proxyUrl;
    const probeToken = matchesStoredConnection
      ? beginSystemOneProbe(runtime.db, runtime.now())
      : null;

    if (runtime.proxyMonitor) {
      const proxyCheck = await checkEffectiveProxy({
        proxyMode: proxy.proxyMode,
        customProxyUrl: proxy.proxyUrl,
        globalProxyUrl: getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
        monitor: runtime.proxyMonitor,
      });
      if (!proxyCheck.ok) {
        let persisted = false;
        let stale = false;
        const errorText = `${PROXY_UNAVAILABLE_MESSAGE} (${proxyCheck.error})`;
        if (probeToken) {
          const recorded = recordSystemOneProbeResult(runtime.db, {
            probeSeq: probeToken.probeSeq,
            configVersion: probeToken.configVersion,
            ok: false,
            error: errorText,
            latencyMs: proxyCheck.latencyMs,
            testedAtMs: runtime.now(),
          });
          persisted = recorded.applied;
          stale = !recorded.applied;
        }
        const refreshed = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
        return c.json({
          ok: true,
          available: false,
          code: PROXY_UNAVAILABLE_CODE,
          latencyMs: proxyCheck.latencyMs,
          error: PROXY_UNAVAILABLE_MESSAGE,
          proxyError: proxyCheck.error,
          persisted,
          stale,
          settings: toSystemOneSettingsView(refreshed),
        });
      }
    }

    const providerFetch = createAiProviderFetch({
      fetchImpl: runtime.fetchImpl,
      proxyMode: proxy.proxyMode,
      proxyUrl: proxy.proxyUrl,
      resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
    });
    const result = await probeSystemOneEndpoint({
      baseUrl: targetBaseUrl,
      model: targetModel,
      apiKey: targetApiKey,
      timeoutMs: parsed.data.timeoutMs ?? stored.timeoutMs,
      fetchImpl: providerFetch,
      now: runtime.now,
    });

    let persisted = false;
    let stale = false;
    if (probeToken) {
      const recorded = recordSystemOneProbeResult(runtime.db, {
        probeSeq: probeToken.probeSeq,
        configVersion: probeToken.configVersion,
        ok: result.available,
        ...(result.model ? { model: result.model } : {}),
        ...(result.error ? { error: result.error } : {}),
        latencyMs: result.latencyMs,
        testedAtMs: runtime.now(),
      });
      persisted = recorded.applied;
      stale = !recorded.applied;
    }

    const refreshed = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
    return c.json({
      ok: true,
      ...result,
      persisted,
      stale,
      settings: toSystemOneSettingsView(refreshed),
    });
  });

  app.post('/api/systemone/test', async (c) => {
    const rawBody = await readJsonBody(c);
    if (rawBody === undefined) {
      return c.json({ ok: false, error: 'Invalid JSON request body' }, 400);
    }
    const parsed = systemOneTestRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid System One test payload',
          issues: formatZodIssues(parsed.error),
        },
        400,
      );
    }
    const config = getSystemOneConfig(runtime.db, runtime.secrets.encryptKey);
    const eventBase = {
      title: parsed.data.title,
      content: parsed.data.content,
    };
    const systemOneReady = config.enabled && config.qualified;
    const triage = triageLocalEvent(eventBase, {
      routeSecurityAlerts: config.routeSecurityAlerts,
    });
    if (triage.decision === 'direct') {
      return c.json({
        ok: true,
        layer: 'local' as const,
        matched: true,
        reason: triage.reason,
        latencyMs: 0,
        redactionTypes: [],
      });
    }
    if (triage.decision === 'chat' && systemOneReady) {
      return c.json({
        ok: true,
        layer: 'local' as const,
        matched: false,
        reason: triage.reason,
        latencyMs: 0,
        redactionTypes: [],
        skippedSystemOne: true,
        skipReason: 'local_filtered' as const,
      });
    }

    // Never call external System One when Layer 1 is disabled or not yet qualified by a probe.
    if (!systemOneReady) {
      return c.json({
        ok: true,
        layer: 'none' as const,
        matched: false,
        ...(triage.decision === 'chat' ? { reason: triage.reason } : {}),
        latencyMs: 0,
        redactionTypes: [],
        skippedSystemOne: true,
        skipReason: !config.enabled ? ('disabled' as const) : ('untested' as const),
      });
    }

    const nowIso = new Date(runtime.now()).toISOString();
    const result = await classifyEventWithSystemOne(
      {
        schemaVersion: 1,
        eventId: 'systemone-test',
        idempotencyKey: 'systemone-test',
        sourceType: parsed.data.sourceType,
        sourceKey: 'systemone-test',
        occurredAt: nowIso,
        receivedAt: nowIso,
        sender: {
          ...(parsed.data.senderName ? { name: parsed.data.senderName } : {}),
          ...(parsed.data.senderAddress ? { address: parsed.data.senderAddress } : {}),
        },
        title: parsed.data.title,
        content: parsed.data.content,
        tags: [],
        metadata: {},
      },
      config,
      {
        detector: runtime.resolveAiDetector(),
        fetchImpl: runtime.fetchImpl,
        resolveGlobalProxyUrl: () => getDefaultProxyUrl(runtime.db, runtime.secrets.encryptKey),
        now: runtime.now,
      },
    );
    const redactionTypes = [
      ...new Set((result.reports ?? []).flatMap((report) => report.spans.map((span) => span.type))),
    ];
    return c.json({
      ok: true,
      layer: 'systemone' as const,
      matched: result.matched,
      ...(result.reason ? { reason: result.reason } : {}),
      latencyMs: result.latencyMs,
      ...(result.redactionMs !== undefined ? { redactionMs: result.redactionMs } : {}),
      ...(result.apiLatencyMs !== undefined ? { apiLatencyMs: result.apiLatencyMs } : {}),
      ...(result.decision ? { decision: result.decision } : {}),
      redactionTypes,
      ...(result.error ? { error: result.error } : {}),
    });
  });
}
