import { confirmDiscardDrawerDrafts } from '../components/drawer-drafts';
import { requestSsoHandoff } from './client';
import type { ModuleDirectory, ModulePeer } from './types';

/** Synchronous guard consulted before a cross-module navigation. `false` keeps the user on the page. */
export type ModuleNavigationGuard = () => boolean | Promise<boolean>;

/** Raised when the SSO endpoint points outside the target module's trusted origin. */
export class UntrustedModuleHandoffError extends Error {
  constructor() {
    super('SSO handoff target is outside the trusted module origin');
    this.name = 'UntrustedModuleHandoffError';
  }
}

export interface ModuleNavigationFailure {
  peer: ModulePeer;
  path: string;
  cause: unknown;
}

export type ModuleNavigationErrorHandler = (failure: ModuleNavigationFailure) => void;

let activeDirectory: ModuleDirectory | null = null;
let navigationGuard: ModuleNavigationGuard = confirmDiscardDrawerDrafts;
let navigationErrorHandler: ModuleNavigationErrorHandler | null = null;
let pendingNavigation = false;
type ModuleDirectoryRefreshListener = () => void;
const directoryRefreshListeners = new Set<ModuleDirectoryRefreshListener>();

/** Publishes the latest directory snapshot so `openModule` can resolve peers synchronously. */
export function setModuleDirectory(directory: ModuleDirectory | null): void {
  activeDirectory = directory;
}

export function getModuleDirectory(): ModuleDirectory | null {
  return activeDirectory;
}

/**
 * Asks the active console for a fresh, non-blocking snapshot. The module switcher
 * uses this when it opens so a newly added peer is not hidden behind the poll interval.
 */
export function requestModuleDirectoryRefresh(): void {
  for (const listener of directoryRefreshListeners) listener();
}

/** Subscribes a console's directory controller to switcher-open refreshes. */
export function subscribeModuleDirectoryRefresh(
  listener: ModuleDirectoryRefreshListener,
): () => void {
  directoryRefreshListeners.add(listener);
  return () => {
    directoryRefreshListeners.delete(listener);
  };
}

/** Registers the unsaved-form guard (form drawers own the confirmation UI). */
export function setModuleNavigationGuard(guard: ModuleNavigationGuard | null): void {
  navigationGuard = guard ?? confirmDiscardDrawerDrafts;
}

/** Receives handoff failures so the console can show a visible, actionable error. */
export function setModuleNavigationErrorHandler(
  handler: ModuleNavigationErrorHandler | null,
): void {
  navigationErrorHandler = handler;
}

export function findModulePeer(id: string): ModulePeer | undefined {
  if (!activeDirectory) return undefined;
  if (activeDirectory.self.id === id) return activeDirectory.self;
  return (
    activeDirectory.peers.find((peer) => peer.id === id) ??
    activeDirectory.mediated?.find((peer) => peer.id === id)
  );
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

function currentLoopbackHostname(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const hostname = window.location?.hostname;
  return hostname && isLoopbackHostname(hostname) ? hostname : undefined;
}

/**
 * Rewrites a loopback origin to the hostname the console is currently opened on.
 *
 * Local shared seeds use `127.0.0.1`, but a user may open `localhost`. Keep one hostname
 * for the whole session so host-only admin cookies survive switching back to the origin.
 */
export function alignLoopbackUrl(url: string): string {
  const hostname = currentLoopbackHostname();
  if (!hostname) return url;
  try {
    const parsed = new URL(url);
    if (!isLoopbackHostname(parsed.hostname)) return url;
    const authority = `${parsed.protocol}//${parsed.host}`;
    const aligned = `${parsed.protocol}//${hostname}${parsed.port ? `:${parsed.port}` : ''}`;
    return url.startsWith(authority) ? `${aligned}${url.slice(authority.length)}` : url;
  } catch {
    return url;
  }
}

/** Browser-facing origin for a module, aligned to the current loopback hostname when local. */
export function navigationAdminUrl(peer: ModulePeer): string {
  return alignLoopbackUrl(peer.adminUrl);
}

/** Joins a browser-facing module origin with a section path (`/providers`, `providers`). */
export function buildModuleUrl(adminUrl: string, path?: string): string {
  const base = adminUrl.trim().replace(/\/+$/, '');
  // Absolute or protocol-relative paths never override the trusted module origin.
  const relative = path && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.startsWith('//') ? path : '';
  if (!relative || relative === '/') return base.length > 0 ? `${base}/` : '/';
  const suffix = relative.startsWith('/') ? relative : `/${relative}`;
  return `${base}${suffix}`;
}

/** Browser URL for a discovered module, or `undefined` when the module is unknown. */
export function resolveModuleUrl(id: string, path = '/'): string | undefined {
  const peer = findModulePeer(id);
  return peer ? buildModuleUrl(navigationAdminUrl(peer), path) : undefined;
}

/**
 * A handoff target is trusted only when it resolves to the same origin as the peer's
 * configured browser URL. Absolute paths can never bypass that check.
 */
export function isTrustedHandoffUrl(
  url: string,
  adminUrl: string,
  baseOrigin: string | undefined = typeof window === 'undefined'
    ? undefined
    : window.location.origin,
): boolean {
  try {
    const target = new URL(url, baseOrigin);
    const trusted = new URL(adminUrl);
    return (
      (target.protocol === 'https:' || target.protocol === 'http:') &&
      target.origin === trusted.origin
    );
  } catch {
    return false;
  }
}

function isSsoHandoffUrlSafe(url: string): boolean {
  return /^https?:\/\//i.test(url) || (url.startsWith('/') && !url.startsWith('//'));
}

/**
 * Append the grant only when the browser serializes the POST. It stays out of inputs,
 * navigation URLs, history and server access logs.
 */
function submitSsoHandoff(url: string, code: string, destination?: Window): void {
  if (!isSsoHandoffUrlSafe(url) || typeof document === 'undefined') return;
  const owner = destination?.document ?? document;
  const form = owner.createElement('form');
  form.method = 'POST';
  form.action = url;
  form.style.display = 'none';
  form.autocomplete = 'off';
  form.dataset.bwignore = 'true';
  form.dataset.lpignore = 'true';
  form.setAttribute('data-1p-ignore', 'true');
  form.addEventListener('formdata', (event) => event.formData.set('code', code), { once: true });
  owner.body.appendChild(form);
  form.submit();
}

async function handOffToModule(
  peer: ModulePeer,
  path: string,
  target: '_self' | '_blank',
): Promise<void> {
  if (pendingNavigation) return;
  pendingNavigation = true;
  try {
    if (target === '_self' && navigationGuard) {
      const allowed = await navigationGuard();
      if (!allowed) return;
    }

    let destination: Window | undefined;
    try {
      if (target === '_blank') {
        const popup = window.open('about:blank', '_blank');
        if (!popup) throw new Error('Popup blocked');
        destination = popup;
        popup.opener = null;
      }
      const { url, code } = await requestSsoHandoff(peer.id, path);
      const trustedAdminUrl = navigationAdminUrl(peer);
      const targetUrl = alignLoopbackUrl(url);
      if (!isTrustedHandoffUrl(targetUrl, trustedAdminUrl)) {
        throw new UntrustedModuleHandoffError();
      }
      if (destination?.closed) return;
      submitSsoHandoff(targetUrl, code, destination);
    } catch (cause) {
      destination?.close();
      // Keep the user on this page and surface the failure; never silently fall back to a login page.
      navigationErrorHandler?.({ peer, path, cause });
    }
  } finally {
    pendingNavigation = false;
  }
}

/**
 * Switches to another trusted module. The browser asks this module for a one-time
 * SSO handoff (after the dirty-form guard) and posts the code to the target module.
 */
export function openModule(id: string, path = '/', target: '_self' | '_blank' = '_self'): void {
  const peer = findModulePeer(id);
  if (!peer) return;
  void handOffToModule(peer, path, target);
}
