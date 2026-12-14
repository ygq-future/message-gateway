import type { ModuleDirectory, ModuleInvite, ModulePeer, ModulePeerPairResult } from './types';

export const FEDERATION_DIRECTORY_PATH = '/api/federation/directory';
export const FEDERATION_INVITES_PATH = '/api/federation/invites';
export const FEDERATION_PAIR_PATH = '/api/federation/pair';
export const FEDERATION_RESTORE_LOCAL_PATH = '/api/federation/restore-local';
export const SSO_START_PATH = '/api/sso/start';
export const SSO_LOGOUT_PATH = '/api/sso/logout';

export class ModuleDirectoryError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ModuleDirectoryError';
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  });

  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const message =
      parsed &&
      typeof parsed === 'object' &&
      'error' in parsed &&
      typeof parsed.error === 'string' &&
      parsed.error.trim().length > 0
        ? parsed.error
        : `HTTP ${response.status}`;
    throw new ModuleDirectoryError(message, response.status);
  }

  return parsed as T;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function toPeer(value: unknown): ModulePeer {
  const record = asRecord(value);
  if (!record) throw new ModuleDirectoryError('Malformed peer payload');
  const id = typeof record.id === 'string' ? record.id : '';
  const adminUrl = typeof record.adminUrl === 'string' ? record.adminUrl : '';
  const url = typeof record.url === 'string' ? record.url : adminUrl;
  if (id.length === 0 || adminUrl.length === 0) {
    throw new ModuleDirectoryError('Peer payload is missing id or adminUrl');
  }
  const status =
    record.status === 'online' || record.status === 'offline' ? record.status : 'unknown';
  const source =
    record.source === 'pair' || record.source === 'env' || record.source === 'file'
      ? record.source
      : undefined;

  return {
    id,
    url,
    adminUrl,
    ...(typeof record.label === 'string' ? { label: record.label } : {}),
    ...(source ? { source } : {}),
    ...(typeof record.via === 'string' ? { via: record.via } : {}),
    status,
    ...(typeof record.pairedAt === 'string' ? { pairedAt: record.pairedAt } : {}),
    ...(typeof record.checkedAt === 'string' ? { checkedAt: record.checkedAt } : {}),
    ...(typeof record.latencyMs === 'number' ? { latencyMs: record.latencyMs } : {}),
  };
}

export interface FetchModuleDirectoryOptions {
  signal?: AbortSignal;
}

/** Loads the trusted module directory for the current session. */
export async function fetchModuleDirectory(
  sync = false,
  options: FetchModuleDirectoryOptions = {},
): Promise<ModuleDirectory> {
  const signal = options.signal;
  if (sync) {
    await requestJson('/api/federation/sync', {
      method: 'POST',
      ...(signal ? { signal } : {}),
    });
  }
  const payload = await requestJson<Record<string, unknown>>(
    FEDERATION_DIRECTORY_PATH,
    signal ? { signal } : undefined,
  );
  const peers = Array.isArray(payload.peers) ? payload.peers.map(toPeer) : [];
  const directIds = new Set(peers.map((peer) => peer.id));
  const mediated = Array.isArray(payload.mediated)
    ? payload.mediated.flatMap((value) => {
        try {
          const peer = toPeer(value);
          if (peer.via === undefined || directIds.has(peer.id)) return [];
          // A broker hint is navigation-only; it never carries direct trust metadata.
          const hint = { ...peer };
          delete hint.source;
          return [hint];
        } catch {
          // A broker hint is advisory; one malformed entry must not hide the whole directory.
          return [];
        }
      })
    : [];
  const self = payload.self === undefined ? undefined : toPeer(payload.self);
  if (!self) throw new ModuleDirectoryError('Directory payload is missing the current module');
  return {
    self: { ...self, status: 'online' },
    peers,
    ...(mediated.length > 0 ? { mediated } : {}),
    ...(payload.localDefaultsAvailable === true ? { localDefaultsAvailable: true } : {}),
    ...(typeof payload.updatedAt === 'string' ? { updatedAt: payload.updatedAt } : {}),
  };
}

/** Re-enables local defaults that were removed from this installation. */
export async function restoreLocalDefaults(): Promise<void> {
  const payload = await requestJson<Record<string, unknown>>(FEDERATION_RESTORE_LOCAL_PATH, {
    method: 'POST',
  });
  if (payload?.ok !== true) {
    throw new ModuleDirectoryError('Local defaults were not restored');
  }
}

/** Creates a one-time remote pairing invite. */
export async function createPairingInvite(): Promise<ModuleInvite> {
  const payload = await requestJson<Record<string, unknown>>(FEDERATION_INVITES_PATH, {
    method: 'POST',
  });
  const invite = asRecord(payload.invite);
  const code = typeof invite?.code === 'string' ? invite.code : '';
  const expiresAt = typeof invite?.expiresAt === 'string' ? invite.expiresAt : '';
  if (code.length === 0 || expiresAt.length === 0) {
    throw new ModuleDirectoryError('Pairing invite payload is malformed');
  }
  return {
    code,
    expiresAt,
    ...(typeof invite?.url === 'string' ? { url: invite.url } : {}),
    ...(typeof invite?.adminUrl === 'string' ? { adminUrl: invite.adminUrl } : {}),
  };
}

/** Completes a remote pairing with an invite code minted by the other module. */
export async function pairWithInvite(code: string): Promise<ModulePeerPairResult> {
  const payload = await requestJson<Record<string, unknown>>(FEDERATION_PAIR_PATH, {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
  return { peer: toPeer(payload.peer) };
}

/** Revokes trust with a paired module. */
export async function revokeModulePeer(
  id: string,
): Promise<{ revokedId: string; remoteNotified: boolean }> {
  const payload = await requestJson<Record<string, unknown>>(
    `/api/federation/peers/${encodeURIComponent(id)}/revoke`,
    { method: 'POST' },
  );
  return {
    revokedId: typeof payload.revokedId === 'string' ? payload.revokedId : id,
    remoteNotified: payload.remoteNotified === true,
  };
}

export interface SsoHandoff {
  url: string;
  code: string;
}

/** Asks this module for a one-time SSO handoff URL and authorization code into `target`. */
export async function requestSsoHandoff(target: string, path: string): Promise<SsoHandoff> {
  const payload = await requestJson<Record<string, unknown>>(SSO_START_PATH, {
    method: 'POST',
    body: JSON.stringify({ target, path }),
  });
  const url = typeof payload.url === 'string' ? payload.url : '';
  const code = typeof payload.code === 'string' ? payload.code : '';
  if (url.length === 0 || code.length === 0) {
    throw new ModuleDirectoryError('SSO handoff did not return a URL and code');
  }
  return { url, code };
}

export interface SsoLogoutResult {
  unreachable: string[];
}

/** Signs out of this module and every trusted module. */
export async function signOutEverywhere(): Promise<SsoLogoutResult> {
  const payload = await requestJson<Record<string, unknown>>(SSO_LOGOUT_PATH, {
    method: 'POST',
  });
  return {
    unreachable: Array.isArray(payload.unreachable)
      ? payload.unreachable.filter((id): id is string => typeof id === 'string')
      : [],
  };
}
