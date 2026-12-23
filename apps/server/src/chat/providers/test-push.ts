import { randomUUID } from 'node:crypto';
import type { PushTargetType } from '@mg/shared';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import { TEST_PUSH_DEFAULTS } from '../defaults';
import { readGatewaySettings, type providerAccounts } from '../db';
import { translateProviderError, type PushErrorDiagnostic } from '../diagnostics';
import type { ChatGatewayRuntime } from '../runtime';
import { resolveProviderProxyUrl } from './proxy';
import { providerTargetTypeSchema } from './types';

export interface ProviderTestPushOutcome {
  ok: boolean;
  statusCode: 200 | 400 | 502;
  delivered: boolean;
  latencyMs: number;
  unsupportedTarget?: true;
  result?: Awaited<ReturnType<ChatGatewayRuntime['providers']['send']>>;
  error?: string;
  diagnostic?: PushErrorDiagnostic;
}

/** Shared test-push execution for both provider accounts and bound destinations. */
export async function executeProviderTestPush(
  runtime: ChatGatewayRuntime,
  accountRow: typeof providerAccounts.$inferSelect,
  input: {
    targetType: PushTargetType;
    targetId: string;
    format: 'markdown' | 'text';
    title?: string;
    content?: string;
    idPrefix: string;
    metadata: Record<string, unknown>;
    defaultContent: (accountName: string, timestamp: string) => string;
  },
): Promise<ProviderTestPushOutcome> {
  const decoded = runtime.providers.decodeAccountRow(accountRow, runtime.secrets.encryptKey);
  const parsedTarget = providerTargetTypeSchema.parse(input.targetType);
  if (!runtime.providers.isTargetTypeSupported(decoded.providerType, parsedTarget)) {
    return {
      ok: false,
      statusCode: 400,
      delivered: false,
      latencyMs: 0,
      unsupportedTarget: true,
      error: `Provider type "${decoded.providerType}" does not support targetType "${parsedTarget}"`,
    };
  }
  const settings = readGatewaySettings(runtime.db, runtime.secrets.encryptKey);
  let effectiveProxy: string | null;
  try {
    effectiveProxy = resolveProviderProxyUrl(
      decoded.proxyMode,
      decoded.proxyUrl,
      settings.defaultProxyUrl,
    );
  } catch (err) {
    const diagnostic = translateProviderError(decoded.providerType, err);
    return {
      ok: false,
      statusCode: 400,
      delivered: false,
      latencyMs: 0,
      error: diagnostic.rawMessage,
      diagnostic,
    };
  }

  const timestamp = new Date(runtime.now()).toISOString();
  const title = input.title ?? TEST_PUSH_DEFAULTS.title;
  const content = input.content ?? input.defaultContent(decoded.name, timestamp);
  const startedAt = runtime.now();
  try {
    const result = await runtime.providers.send({
      account: decoded,
      targetType: parsedTarget,
      targetId: input.targetId,
      message: {
        dispatchId: `${input.idPrefix}-${randomUUID()}`,
        deliveryJobId: `${input.idPrefix}-job-${randomUUID()}`,
        title,
        content,
        format: input.format,
        urgency: DEFAULT_PUSH.urgency,
        metadata: input.metadata,
      },
      proxyUrl: effectiveProxy,
      settings,
      signal: AbortSignal.timeout(settings.httpTimeoutMs),
    });
    return {
      ok: true,
      statusCode: 200,
      delivered: true,
      latencyMs: Math.max(0, runtime.now() - startedAt),
      result,
    };
  } catch (err) {
    const diagnostic = translateProviderError(decoded.providerType, err);
    return {
      ok: false,
      statusCode: 502,
      delivered: false,
      latencyMs: Math.max(0, runtime.now() - startedAt),
      error: diagnostic.rawMessage,
      diagnostic,
    };
  }
}
