import type { QuotaRecordInput, QuotaRecordResult } from '../db';
import { QqOfficialPushProvider } from './qq-official';
import { TelegramPushProvider } from './telegram';
import { PushProviderRegistry, type FetchLike } from './types';

export interface DefaultProviderRegistryOptions {
  fetch?: FetchLike;
  now?: () => number;
  qqEarlyRefreshMs?: number;
  telegramMaxChunkLength?: number;
  recordQuota?: (input: QuotaRecordInput) => QuotaRecordResult;
}

export function createDefaultProviderRegistry(
  options?: DefaultProviderRegistryOptions,
): PushProviderRegistry {
  const registry = new PushProviderRegistry();
  registry.register(
    new QqOfficialPushProvider({
      fetch: options?.fetch,
      now: options?.now,
      earlyRefreshMs: options?.qqEarlyRefreshMs,
      recordQuota: options?.recordQuota,
    }),
  );
  registry.register(
    new TelegramPushProvider({
      fetch: options?.fetch,
      now: options?.now,
      maxChunkLength: options?.telegramMaxChunkLength,
    }),
  );
  return registry;
}

export * from './formatting';
export * from './types';
export * from './proxy';
export * from './qq-official';
export * from './telegram';
