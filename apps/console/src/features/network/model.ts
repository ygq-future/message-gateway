import type { HubNetworkState, NetworkMode } from '@mg/shared/contracts';
import { api } from '../../api';
import { useEffect } from 'react';
import { LOOPBACK_BIND_HOST } from '@mg/shared/contracts';
import { fallbackIngressBaseUrl, setIngressBaseUrl } from '../../shared/presentation';

export interface NetworkDraft {
  mode: NetworkMode;
  port: string;
  interfaceValue: string;
  customBindHost: string;
  externalBaseUrl: string;
}

export interface IngressUrlPreview {
  /** NIC name plus address in `all` mode; empty for a single advertised URL. */
  label: string;
  baseUrl: string;
}

const INTERFACE_SEPARATOR = '\u0000';

export function encodeInterface(value: { name: string; address: string }): string {
  return `${value.name}${INTERFACE_SEPARATOR}${value.address}`;
}

export function decodeInterface(value: string): { interfaceName: string; address: string } | null {
  const [interfaceName, address] = value.split(INTERFACE_SEPARATOR);
  return interfaceName && address ? { interfaceName, address } : null;
}

export function draftFromState(state: HubNetworkState): NetworkDraft {
  const persistedInterface =
    state.interfaceName && state.address
      ? { name: state.interfaceName, address: state.address }
      : null;
  const stillAvailable =
    persistedInterface !== null &&
    state.interfaces.some(
      (item) =>
        item.name === persistedInterface.name && item.address === persistedInterface.address,
    );
  return {
    mode: state.mode,
    port: String(state.port),
    interfaceValue: stillAvailable ? encodeInterface(persistedInterface) : '',
    customBindHost: state.customBindHost ?? '',
    externalBaseUrl: state.externalBaseUrl ?? '',
  };
}

function trimBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/**
 * Every usable ingress URL for the draft. `all` binds 0.0.0.0, so each active NIC address is a
 * real copy target; other modes advertise exactly one URL.
 */
export function previewIngressUrls(
  state: HubNetworkState,
  draft: NetworkDraft,
): IngressUrlPreview[] {
  const externalBaseUrl = trimBaseUrl(draft.externalBaseUrl);
  if (externalBaseUrl) return [{ label: '', baseUrl: externalBaseUrl }];
  const port = Number(draft.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return [{ label: '', baseUrl: state.publicBaseUrl || fallbackIngressBaseUrl() }];
  }
  if (draft.mode === 'lan') {
    const selected = state.interfaces.find(
      (item) => encodeInterface(item) === draft.interfaceValue,
    );
    return selected
      ? [{ label: '', baseUrl: `http://${selected.address}:${port}` }]
      : [{ label: '', baseUrl: fallbackIngressBaseUrl() }];
  }
  if (draft.mode === 'all') {
    if (state.interfaces.length === 0) {
      return [{ label: '', baseUrl: `http://${LOOPBACK_BIND_HOST}:${port}` }];
    }
    return state.interfaces.map((item) => ({
      label: `${item.name} · ${item.address}`,
      baseUrl: `http://${item.address}:${port}`,
    }));
  }
  if (draft.mode === 'custom') {
    const rawHost = draft.customBindHost.trim();
    const host =
      !rawHost || rawHost === '0.0.0.0' || rawHost === '::'
        ? (state.interfaces[0]?.address ?? LOOPBACK_BIND_HOST)
        : rawHost;
    return [{ label: '', baseUrl: `http://${host}:${port}` }];
  }
  return [{ label: '', baseUrl: `http://${LOOPBACK_BIND_HOST}:${port}` }];
}

/** Client-side primary preview only; the server response is authoritative after save/refresh. */
export function previewIngressBaseUrl(state: HubNetworkState, draft: NetworkDraft): string {
  return previewIngressUrls(state, draft)[0]?.baseUrl ?? fallbackIngressBaseUrl();
}

/** Preloads the advertised ingress URL for source pages that render hook links. */
export function useIngressBaseUrl(): void {
  useEffect(() => {
    void api.network
      .get()
      .then((response) => setIngressBaseUrl(response.network.publicBaseUrl))
      .catch(() => {
        // URL fallback keeps copy/QR usable when the network endpoint is temporarily unavailable.
      });
  }, []);
}
