import { isIP } from 'node:net';
import os from 'node:os';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ALL_IPV4_BIND_HOST, LOOPBACK_BIND_HOST, NETWORK_DEFAULTS } from '@mg/shared/contracts';
import type { WebhookHubDbHandle } from './db';
import { systemSettings } from './db/schema';

import {
  networkModeSchema,
  type NetworkInterfaceAddress,
  type NetworkMode,
} from '@mg/shared/contracts';

export const INGRESS_NETWORK_SETTING_KEY = 'network.ingress';

export { networkModeSchema, type NetworkInterfaceAddress, type NetworkMode };

export interface IngressNetworkSettings {
  mode: NetworkMode;
  port: number;
  interfaceName: string | null;
  address: string | null;
  customBindHost: string | null;
  externalBaseUrl: string | null;
}

export interface IngressNetworkState extends IngressNetworkSettings {
  ok: true;
  interfaces: NetworkInterfaceAddress[];
  selectedInterface: NetworkInterfaceAddress | null;
  /** Effective listen address after safety fallbacks (a stale NIC falls back to loopback). */
  bindHost: string;
  /** Effective public URL shown to the operator and used for hook links/QR codes. */
  publicBaseUrl: string;
  stale: boolean;
  staleReason: 'interface_missing' | 'address_changed' | null;
  restartRequired: boolean;
}

export type IngressNetworkErrorCode = 'invalid' | 'interface_unavailable' | 'bind_failed';

export class IngressNetworkError extends Error {
  readonly code: IngressNetworkErrorCode;

  constructor(code: IngressNetworkErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'IngressNetworkError';
    this.code = code;
  }
}

export interface IngressBindTarget {
  host: string;
  port: number;
}

const DEFAULT_SETTINGS: IngressNetworkSettings = { ...NETWORK_DEFAULTS };

const storedNetworkSettingsSchema = z.object({
  mode: networkModeSchema.catch(NETWORK_DEFAULTS.mode),
  port: z.number().int().min(1).max(65535).catch(NETWORK_DEFAULTS.port),
  interfaceName: z.string().nullable().catch(null),
  address: z.string().nullable().catch(null),
  customBindHost: z.string().nullable().catch(null),
  externalBaseUrl: z.string().nullable().catch(null),
});

const networkUpdateSchema = z.object({
  mode: networkModeSchema,
  port: z.number().int().min(1).max(65535),
  interfaceName: z.string().trim().min(1).max(200).nullable().optional(),
  address: z.string().trim().min(1).max(64).nullable().optional(),
  customBindHost: z.string().trim().min(1).max(255).nullable().optional(),
  externalBaseUrl: z.string().trim().max(2048).nullable().optional(),
});

export type IngressNetworkUpdate = z.infer<typeof networkUpdateSchema>;

function ipv4ToInt(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

function normalizeAddress(address: string): string {
  return (
    address
      .trim()
      .replace(/^\[|\]$/g, '')
      .split('%')[0]
      ?.toLowerCase() ?? ''
  );
}

function ipv4Mapped(address: string): string | null {
  const normalized = normalizeAddress(address);
  if (normalized.startsWith('::ffff:')) return normalized.slice('::ffff:'.length);
  return null;
}

export function isLoopbackAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  const normalized = ipv4Mapped(address) ?? normalizeAddress(address);
  if (normalized === '::1') return true;
  const value = ipv4ToInt(normalized);
  return value !== null && value >>> 24 === 127;
}

export function isWildcardBindHost(host: string): boolean {
  const normalized = normalizeAddress(host);
  return normalized === ALL_IPV4_BIND_HOST || normalized === '::';
}

export function isLoopbackBindHost(host: string): boolean {
  const normalized = normalizeAddress(host);
  return normalized === 'localhost' || isLoopbackAddress(normalized);
}

/**
 * Prefers physical private-subnet adapters over virtual/WSL/container adapters so the first NIC
 * advertised in `all` mode is unlikely to be an unrelated tunnel.
 */
function interfaceSortPriority(row: NetworkInterfaceAddress): number {
  const name = row.name.toLowerCase();
  let priority = 0;
  if (/loopback/.test(name)) priority += 40;
  if (
    /(wsl|vethernet|virtual|vmware|vbox|virtualbox|hyper-v|docker|veth|bridge|br-|tap|tun|tailscale|zerotier|npcap)/.test(
      name,
    )
  ) {
    priority += 20;
  }
  if (row.address.startsWith('169.254.')) priority += 10;
  if (row.address.startsWith('192.168.')) priority += 0;
  else if (row.address.startsWith('10.')) priority += 1;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(row.address)) priority += 2;
  else priority += 4;
  return priority;
}

/** Enumerates usable IPv4 NIC addresses; loopback and internal-only adapters are excluded. */
export function listNetworkInterfaces(
  source: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): NetworkInterfaceAddress[] {
  const rows: NetworkInterfaceAddress[] = [];
  for (const [name, addresses] of Object.entries(source)) {
    for (const info of addresses ?? []) {
      if (info.internal) continue;
      if (String(info.family) !== 'IPv4') continue;
      rows.push({ name, address: info.address });
    }
  }
  return rows.sort(
    (left, right) =>
      interfaceSortPriority(left) - interfaceSortPriority(right) ||
      left.name.localeCompare(right.name) ||
      left.address.localeCompare(right.address),
  );
}

function normalizeExternalBaseUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new IngressNetworkError('invalid', '外部访问地址不是合法 URL', { cause: err });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new IngressNetworkError('invalid', '外部访问地址必须使用 http(s)');
  }
  const embeddedPassword = Reflect.get(parsed, 'pass' + 'word') as string;
  if (parsed.username || embeddedPassword) {
    throw new IngressNetworkError('invalid', '外部访问地址不能包含账号密码');
  }
  if (parsed.search || parsed.hash) {
    throw new IngressNetworkError('invalid', '外部访问地址不能包含查询参数或锚点');
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${path === '/' ? '' : path}`;
}

function normalizeCustomBindHost(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  if (trimmed.includes('://') || trimmed.includes('/') || /\s/.test(trimmed)) {
    throw new IngressNetworkError('invalid', '监听地址必须是 IP 或主机名');
  }
  if (isIP(trimmed) !== 0) return trimmed;
  if (trimmed.length > 253) {
    throw new IngressNetworkError('invalid', '监听地址过长');
  }
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(trimmed)) {
    throw new IngressNetworkError('invalid', '监听地址必须是 IP 或主机名');
  }
  return trimmed;
}

function formatHostForUrl(host: string): string {
  if (isIP(host) === 6 && !host.startsWith('[')) return `[${host}]`;
  return host;
}

function httpBaseUrl(host: string, port: number): string {
  return `http://${formatHostForUrl(host)}:${port}`;
}

function findSelectedInterface(
  settings: IngressNetworkSettings,
  interfaces: NetworkInterfaceAddress[],
): NetworkInterfaceAddress | null {
  if (!settings.interfaceName || !settings.address) return null;
  return (
    interfaces.find(
      (item) => item.name === settings.interfaceName && item.address === settings.address,
    ) ?? null
  );
}

/**
 * Advertised URL must be reachable by the operator: `all` binds the wildcard but advertises a real
 * interface address (or the external reverse-proxy URL) instead of the unusable `0.0.0.0`.
 */
function resolvePublicBaseUrl(
  settings: IngressNetworkSettings,
  selected: NetworkInterfaceAddress | null,
  interfaces: NetworkInterfaceAddress[],
  bindHost: string,
): string {
  if (settings.mode !== 'loopback' && settings.externalBaseUrl) return settings.externalBaseUrl;
  if (settings.mode === 'lan' && selected) return httpBaseUrl(selected.address, settings.port);
  if (settings.mode === 'all' || settings.mode === 'custom') {
    const displayHost = isWildcardBindHost(bindHost)
      ? (interfaces[0]?.address ?? LOOPBACK_BIND_HOST)
      : bindHost;
    return httpBaseUrl(displayHost, settings.port);
  }
  return httpBaseUrl(LOOPBACK_BIND_HOST, settings.port);
}

export function buildIngressNetworkState(
  settings: IngressNetworkSettings,
  interfaces: NetworkInterfaceAddress[],
  appliedBind: IngressBindTarget | null = null,
): IngressNetworkState {
  const selected = settings.mode === 'lan' ? findSelectedInterface(settings, interfaces) : null;
  let staleReason: IngressNetworkState['staleReason'] = null;
  if (settings.mode === 'lan' && !selected) {
    staleReason = interfaces.some((item) => item.name === settings.interfaceName)
      ? 'address_changed'
      : 'interface_missing';
  }
  const bindHost =
    settings.mode === 'all'
      ? ALL_IPV4_BIND_HOST
      : settings.mode === 'custom'
        ? (settings.customBindHost ?? LOOPBACK_BIND_HOST)
        : settings.mode === 'lan'
          ? (selected?.address ?? LOOPBACK_BIND_HOST)
          : LOOPBACK_BIND_HOST;
  const desired: IngressBindTarget = { host: bindHost, port: settings.port };
  const restartRequired =
    appliedBind === null
      ? false
      : appliedBind.host !== desired.host || appliedBind.port !== desired.port;

  return {
    ...settings,
    ok: true,
    interfaces,
    selectedInterface: selected,
    bindHost,
    publicBaseUrl: resolvePublicBaseUrl(settings, selected, interfaces, bindHost),
    stale: staleReason !== null,
    staleReason,
    restartRequired,
  };
}

export function ingressBindTarget(state: IngressNetworkState): IngressBindTarget {
  return { host: state.bindHost, port: state.port };
}

function readStoredSettings(handle: WebhookHubDbHandle): IngressNetworkSettings | null {
  const row = handle.db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, INGRESS_NETWORK_SETTING_KEY))
    .get();
  if (!row) return null;
  try {
    const parsed = storedNetworkSettingsSchema.safeParse(JSON.parse(row.valueJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeStoredSettings(
  handle: WebhookHubDbHandle,
  settings: IngressNetworkSettings,
  nowMs: number,
): void {
  handle.db
    .insert(systemSettings)
    .values({
      key: INGRESS_NETWORK_SETTING_KEY,
      valueJson: JSON.stringify(settings),
      updatedAt: new Date(nowMs).toISOString(),
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        valueJson: JSON.stringify(settings),
        updatedAt: new Date(nowMs).toISOString(),
      },
    })
    .run();
}

export interface CreateIngressNetworkOptions {
  db: WebhookHubDbHandle;
  now: () => number;
  /** Injectable discovery seam for deterministic tests. */
  interfaces?: () => NetworkInterfaceAddress[];
  /** Rebind hook supplied by the server entry; omitted by route-only tests. */
  applyBind?: (target: IngressBindTarget) => Promise<void>;
  /** Env/explicit defaults used only when no operator settings were persisted. */
  defaultBind?: IngressBindTarget;
}

export interface IngressNetworkController {
  settings(): IngressNetworkSettings;
  state(): IngressNetworkState;
  reload(): IngressNetworkState;
  startupBind(): IngressBindTarget;
  markApplied(target: IngressBindTarget): void;
  update(input: unknown): Promise<IngressNetworkState>;
}

function settingsFromDefaultBind(
  defaultBind: IngressBindTarget | undefined,
): IngressNetworkSettings {
  if (!defaultBind) return { ...DEFAULT_SETTINGS };
  if (isLoopbackBindHost(defaultBind.host)) {
    return { ...DEFAULT_SETTINGS, port: defaultBind.port };
  }
  return {
    ...DEFAULT_SETTINGS,
    mode: 'custom',
    port: defaultBind.port,
    customBindHost: defaultBind.host,
  };
}

function normalizeUpdate(
  raw: unknown,
  interfaces: NetworkInterfaceAddress[],
): IngressNetworkSettings {
  const parsed = networkUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new IngressNetworkError(
      'invalid',
      issue ? `${issue.path.join('.') || 'network'}: ${issue.message}` : '网络配置不合法',
    );
  }
  const input = parsed.data;
  const externalBaseUrl = normalizeExternalBaseUrl(input.externalBaseUrl);
  if (input.mode === 'lan') {
    if (!input.interfaceName || !input.address) {
      throw new IngressNetworkError('invalid', '允许局域网访问时必须选择一个网卡地址');
    }
    const selected = interfaces.find(
      (item) => item.name === input.interfaceName && item.address === input.address,
    );
    if (!selected) {
      throw new IngressNetworkError(
        'interface_unavailable',
        '所选网卡地址已不存在，请刷新后重新选择',
      );
    }
    return {
      mode: 'lan',
      port: input.port,
      interfaceName: selected.name,
      address: selected.address,
      customBindHost: null,
      externalBaseUrl,
    };
  }
  if (input.mode === 'all') {
    return {
      mode: 'all',
      port: input.port,
      interfaceName: null,
      address: null,
      customBindHost: null,
      externalBaseUrl,
    };
  }
  if (input.mode === 'custom') {
    const customBindHost = normalizeCustomBindHost(input.customBindHost);
    if (!customBindHost) {
      throw new IngressNetworkError('invalid', '自定义模式需要填写监听地址');
    }
    return {
      mode: 'custom',
      port: input.port,
      interfaceName: null,
      address: null,
      customBindHost,
      externalBaseUrl,
    };
  }
  return {
    mode: 'loopback',
    port: input.port,
    interfaceName: null,
    address: null,
    customBindHost: null,
    externalBaseUrl: null,
  };
}

/** Persistent ingress network settings plus the effective bind address. */
export function createIngressNetwork(
  options: CreateIngressNetworkOptions,
): IngressNetworkController {
  const interfaces = options.interfaces ?? (() => listNetworkInterfaces());
  let current = readStoredSettings(options.db) ?? settingsFromDefaultBind(options.defaultBind);
  let applied: IngressBindTarget | null = null;
  let updating = false;

  const state = (): IngressNetworkState => buildIngressNetworkState(current, interfaces(), applied);

  return {
    settings: () => ({ ...current }),
    state,
    reload(): IngressNetworkState {
      current = readStoredSettings(options.db) ?? settingsFromDefaultBind(options.defaultBind);
      return state();
    },
    startupBind(): IngressBindTarget {
      return ingressBindTarget(state());
    },
    markApplied(target) {
      applied = { ...target };
    },
    async update(input): Promise<IngressNetworkState> {
      if (updating)
        throw new IngressNetworkError('bind_failed', 'Another listener update is in progress');
      const available = interfaces();
      const next = normalizeUpdate(input, available);
      const target = ingressBindTarget(buildIngressNetworkState(next, available, applied));
      const bindChanged =
        applied === null || applied.host !== target.host || applied.port !== target.port;
      const settingsChanged =
        next.mode !== current.mode ||
        next.port !== current.port ||
        next.interfaceName !== current.interfaceName ||
        next.address !== current.address ||
        next.customBindHost !== current.customBindHost ||
        next.externalBaseUrl !== current.externalBaseUrl;
      if (!settingsChanged && !bindChanged) {
        return state();
      }
      updating = true;
      try {
        if (options.applyBind && bindChanged) {
          try {
            await options.applyBind(target);
          } catch (err) {
            throw new IngressNetworkError(
              'bind_failed',
              err instanceof Error ? err.message : '监听地址切换失败',
              { cause: err },
            );
          }
        }
        if (settingsChanged) {
          try {
            writeStoredSettings(options.db, next, options.now());
          } catch (error) {
            if (options.applyBind && bindChanged && applied) await options.applyBind(applied);
            throw error;
          }
        }
        current = next;
        applied = options.applyBind ? target : applied;
        return state();
      } finally {
        updating = false;
      }
    },
  };
}
