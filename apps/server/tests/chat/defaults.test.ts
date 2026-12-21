import { afterEach, describe, expect, it } from 'bun:test';
import { DEFAULT_PUSH } from '@mg/shared/defaults';
import {
  DELIVERY_DEFAULTS,
  HTTP_DEFAULTS,
  HTTP_LIMITS,
  QUOTA_DEFAULTS,
  QUOTA_LIMITS,
} from '../../src/chat/defaults';
import {
  DEFAULT_GATEWAY_SETTINGS,
  deliveryJobs,
  gatewaySettingsPatchSchema,
  openChatGatewayDatabase,
  readGatewaySettings,
  updateGatewaySettings,
  type ChatGatewayDbHandle,
} from '../../src/chat/db';
import { createDefaultProviderRegistry } from '../../src/chat/providers';
import { DeliveryWorker } from '../../src/chat/worker/delivery-worker';

let handle: ChatGatewayDbHandle | null = null;

afterEach(() => {
  handle?.close();
  handle = null;
});

describe('chat-gateway configuration defaults', () => {
  it('reads the declared defaults from an empty settings table', () => {
    handle = openChatGatewayDatabase(':memory:');
    const settings = readGatewaySettings(handle);
    expect(settings).toEqual(DEFAULT_GATEWAY_SETTINGS);
    expect(settings.qqDailyQuotaLimit).toBe(QUOTA_DEFAULTS.qqDailyLimit);
    expect(settings.qqDailyQuotaWarningThreshold).toBe(QUOTA_DEFAULTS.qqWarningThreshold);
    expect(settings.httpTimeoutMs).toBe(HTTP_DEFAULTS.timeoutMs);
  });

  it('enforces the shared quota and timeout bounds on settings updates', () => {
    handle = openChatGatewayDatabase(':memory:');
    expect(
      gatewaySettingsPatchSchema.safeParse({
        qqDailyQuotaLimit: QUOTA_LIMITS.maxDailyLimit + 1,
      }).success,
    ).toBe(false);
    expect(
      gatewaySettingsPatchSchema.safeParse({
        httpTimeoutMs: HTTP_LIMITS.minTimeoutMs - 1,
      }).success,
    ).toBe(false);
    expect(
      gatewaySettingsPatchSchema.safeParse({ httpTimeoutMs: HTTP_LIMITS.maxTimeoutMs }).success,
    ).toBe(true);

    const updated = updateGatewaySettings(handle, {
      qqDailyQuotaLimit: QUOTA_LIMITS.maxDailyLimit,
    });
    expect(updated.qqDailyQuotaLimit).toBe(QUOTA_LIMITS.maxDailyLimit);
    expect(readGatewaySettings(handle).qqDailyQuotaLimit).toBe(QUOTA_LIMITS.maxDailyLimit);
  });

  it('applies the shared delivery defaults to inserted job rows', () => {
    handle = openChatGatewayDatabase(':memory:');
    handle.db
      .insert(deliveryJobs)
      .values({
        id: 'job-defaults',
        dispatchId: 'dispatch-defaults',
        channelAliasId: 'alias-1',
        channelAlias: 'alerts',
        bindingId: 'binding-1',
        providerAccountId: 'account-1',
        providerType: 'qq_official',
        targetType: 'c2c',
        targetId: 'target-1',
        content: 'hello',
        nextAttemptAt: 0,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      })
      .run();

    const row = handle.db.select().from(deliveryJobs).get();
    expect(row?.format).toBe(DEFAULT_PUSH.format);
    expect(row?.urgency).toBe(DEFAULT_PUSH.urgency);
    expect(row?.maxAttempts).toBe(DELIVERY_DEFAULTS.maxAttempts);
    expect(row?.attemptCount).toBe(0);
  });

  it('defaults the delivery worker to the shared retry budget', () => {
    handle = openChatGatewayDatabase(':memory:');
    const worker = new DeliveryWorker({
      db: handle,
      providers: createDefaultProviderRegistry(),
      encryptKey: 'test-key',
    });
    expect(worker.maxAttempts).toBe(DELIVERY_DEFAULTS.maxAttempts);
  });
});
