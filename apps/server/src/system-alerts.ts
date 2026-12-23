import { randomUUID } from 'node:crypto';
import { createSilentLogger, type PushTargetType, type ServiceLogger } from '@mg/shared';
import type { ProxyHealthState, SystemAlertSummary } from '@mg/shared/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { channelAliases, channelBindings, providerAccounts, readGatewaySettings } from './chat/db';
import { providerTargetTypeSchema, resolveProviderProxyUrl } from './chat/providers';
import type { ChatGatewayRuntime } from './chat/runtime';

export const DEFAULT_SYSTEM_ALERT_COOLDOWN_MS = 30 * 60_000;

export type SystemAlertKind = SystemAlertSummary['kind'];

export interface SystemAlertInput {
  /** Deduplication key (e.g. `proxy_down:http://127.0.0.1:7890`). */
  key: string;
  kind: SystemAlertKind;
  title: string;
  content: string;
  /** Prefer direct-connected channels, or bypass proxy directly if none exist. */
  preferDirect?: boolean;
  /** Bypass cooldown (e.g. recovery notification). */
  bypassCooldown?: boolean;
  /** Optional cooldown key to clear after this alert (e.g. clear `proxy_down:` on recovery). */
  clearCooldownKey?: string;
}

export interface SystemAlertNotifierOptions {
  chatRuntime: ChatGatewayRuntime;
  getProxyState?: (rawUrl: string | null | undefined) => ProxyHealthState;
  cooldownMs?: number;
  now?: () => number;
  logger?: ServiceLogger;
}

interface AlertTarget {
  providerAccountId: string;
  targetType: PushTargetType;
  targetId: string;
  accountRow: typeof providerAccounts.$inferSelect;
  isDirect: boolean;
  effectiveProxyUrl: string | null;
  proxyState: ProxyHealthState;
}

/**
 * Dispatches system operational alerts directly through configured chat providers (never enqueued
 * into `delivery_jobs`, preventing recursive dead-letter storms). For proxy outages, direct
 * destinations are preferred and proxy-bound destinations fall back to direct send (`proxyUrl: null`).
 */
export class SystemAlertNotifier {
  private readonly cooldowns = new Map<string, number>();
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly logger: ServiceLogger;
  private lastAlertSummary: SystemAlertSummary | null = null;

  constructor(private readonly options: SystemAlertNotifierOptions) {
    this.cooldownMs = options.cooldownMs ?? DEFAULT_SYSTEM_ALERT_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? createSilentLogger('system-alert');
  }

  getLastAlert(): SystemAlertSummary | null {
    return this.lastAlertSummary;
  }

  clearCooldown(key: string): void {
    this.cooldowns.delete(key);
  }

  async notify(input: SystemAlertInput): Promise<SystemAlertSummary | null> {
    const nowMs = this.now();
    if (!input.bypassCooldown) {
      const lastSent = this.cooldowns.get(input.key);
      if (lastSent !== undefined && nowMs - lastSent < this.cooldownMs) {
        return null;
      }
    }

    const { chatRuntime } = this.options;
    const settings = readGatewaySettings(chatRuntime.db, chatRuntime.secrets.encryptKey);
    const rows = chatRuntime.db.db
      .select({
        binding: channelBindings,
        account: providerAccounts,
      })
      .from(channelBindings)
      .innerJoin(channelAliases, eq(channelBindings.channelAliasId, channelAliases.id))
      .innerJoin(providerAccounts, eq(channelBindings.providerAccountId, providerAccounts.id))
      .where(
        and(
          eq(channelBindings.enabled, true),
          eq(channelAliases.enabled, true),
          eq(providerAccounts.enabled, true),
        ),
      )
      .orderBy(asc(providerAccounts.createdAt), asc(channelBindings.createdAt))
      .all();

    const seen = new Set<string>();
    const targets: AlertTarget[] = [];
    for (const row of rows) {
      const physicalKey = `${row.account.id}\u0000${row.binding.targetType}\u0000${row.binding.targetId}`;
      if (seen.has(physicalKey)) continue;
      seen.add(physicalKey);

      const parsedTargetType = providerTargetTypeSchema.safeParse(row.binding.targetType);
      if (!parsedTargetType.success) continue;

      let effectiveProxyUrl: string | null;
      try {
        const decoded = chatRuntime.providers.decodeAccountRow(
          row.account,
          chatRuntime.secrets.encryptKey,
        );
        effectiveProxyUrl = resolveProviderProxyUrl(
          decoded.proxyMode,
          decoded.proxyUrl,
          settings.defaultProxyUrl,
        );
      } catch {
        effectiveProxyUrl = null;
      }

      const isDirect = effectiveProxyUrl === null;
      const proxyState = this.options.getProxyState?.(effectiveProxyUrl) ?? 'unknown';
      targets.push({
        providerAccountId: row.account.id,
        targetType: parsedTargetType.data,
        targetId: row.binding.targetId,
        accountRow: row.account,
        isDirect,
        effectiveProxyUrl,
        proxyState,
      });
    }

    if (targets.length === 0) {
      this.logger.warn('system-alert', 'No enabled chat destination available for system alert', {
        kind: input.kind,
        key: input.key,
      });
      return null;
    }

    const directTargets = targets.filter((target) => target.isDirect);
    const healthyTargets = targets.filter((target) => target.proxyState !== 'unhealthy');

    let selectedTargets: AlertTarget[];
    let forceDirectBypass = false;
    if (input.preferDirect) {
      if (directTargets.length > 0) {
        selectedTargets = directTargets;
      } else {
        selectedTargets = targets;
        forceDirectBypass = true;
      }
    } else if (healthyTargets.length > 0) {
      selectedTargets = [...healthyTargets].sort((a, b) => Number(b.isDirect) - Number(a.isDirect));
    } else {
      selectedTargets = targets;
      forceDirectBypass = true;
    }

    let deliveredCount = 0;
    let failedCount = 0;
    let usedDirectFallback = forceDirectBypass;
    const dispatchId = `sys-alert-${randomUUID()}`;

    for (const target of selectedTargets) {
      let account;
      try {
        account = chatRuntime.providers.decodeAccountRow(
          target.accountRow,
          chatRuntime.secrets.encryptKey,
        );
      } catch (err) {
        failedCount += 1;
        this.logger.warn('system-alert', 'Failed to decode alert destination account', {
          accountId: target.providerAccountId,
          error: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const sendWithProxy = async (proxyUrl: string | null) => {
        await chatRuntime.providers.send({
          account,
          targetType: target.targetType,
          targetId: target.targetId,
          message: {
            dispatchId,
            deliveryJobId: `sys-alert-job-${randomUUID()}`,
            title: input.title,
            content: input.content,
            format: 'markdown',
            urgency: input.kind === 'proxy_recovered' ? 'normal' : 'high',
            metadata: { systemAlert: true, kind: input.kind },
          },
          proxyUrl,
          settings,
          signal: AbortSignal.timeout(Math.min(settings.httpTimeoutMs, 10_000)),
        });
      };

      const initialProxy = forceDirectBypass ? null : target.effectiveProxyUrl;
      try {
        await sendWithProxy(initialProxy);
        deliveredCount += 1;
      } catch (err) {
        if (initialProxy !== null) {
          try {
            await sendWithProxy(null);
            deliveredCount += 1;
            usedDirectFallback = true;
            continue;
          } catch (fallbackErr) {
            failedCount += 1;
            this.logger.warn('system-alert', 'System alert failed via proxy and direct fallback', {
              kind: input.kind,
              accountId: target.providerAccountId,
              error: err instanceof Error ? err.message : String(err),
              fallbackError:
                fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
            });
            continue;
          }
        }
        failedCount += 1;
        this.logger.warn('system-alert', 'System alert delivery failed', {
          kind: input.kind,
          accountId: target.providerAccountId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (input.clearCooldownKey) {
      this.cooldowns.delete(input.clearCooldownKey);
    }
    this.cooldowns.set(input.key, nowMs);

    const summary: SystemAlertSummary = {
      at: new Date(nowMs).toISOString(),
      kind: input.kind,
      title: input.title,
      deliveredCount,
      failedCount,
      usedDirectFallback,
    };
    this.lastAlertSummary = summary;
    this.logger.info('system-alert', 'System alert processed', {
      kind: summary.kind,
      key: input.key,
      deliveredCount,
      failedCount,
      usedDirectFallback,
    });
    return summary;
  }
}
