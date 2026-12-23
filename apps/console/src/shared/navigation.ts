import type { MouseEvent } from 'react';
import { withConsoleBasePath } from './base-path';

/** Navigates inside the single-page console without opening a new browser tab. */
export function navigateAppPath(appPath: string): void {
  if (typeof window === 'undefined') return;
  const target = withConsoleBasePath(appPath);
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (target !== current) {
    window.history.pushState(null, '', target);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/**
 * Intercepts plain left-clicks on semantic `<a href>` links so they navigate via the SPA router,
 * while preserving browser-native Ctrl/Cmd/Shift/middle-click behaviour.
 */
export function handleInAppLinkClick(event: MouseEvent<HTMLAnchorElement>, appPath: string): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  navigateAppPath(appPath);
}
