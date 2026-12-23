import { normalizeBasePath, stripBasePath, withBasePath } from '@mg/shared/base-path';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  hasActiveDirtyDrawerDrafts,
  resolveDrawerDraftsForNavigation,
} from './components/drawer-drafts';

const HISTORY_INDEX_KEY = 'mgIdx';

/** Reads the in-app history depth stored on `window.history.state`. */
export function readHistoryIndex(state: unknown): number | null {
  if (!state || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[HISTORY_INDEX_KEY];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Resolves the active section from a pathname.
 * The last non-empty segment wins so a UI keeps routing when it is mounted under a prefix.
 */
export function resolveSection<Section extends string>(
  pathname: string,
  sections: readonly Section[],
  fallback: Section,
): Section {
  const segments = pathname.split('/').filter(Boolean);
  const candidate = (segments.at(-1) ?? '').toLowerCase();
  for (const section of sections) {
    if (section.toLowerCase() === candidate) return section;
  }
  return fallback;
}

/** Canonical pathname for a section (`providers` -> `/providers`). */
export function sectionPath(section: string): string {
  return `/${section.toLowerCase()}`;
}

export interface SectionRouteOptions<Section extends string> {
  /** Optional URL sub-path prefix (e.g. `'/console'`). Callbacks and `setSubPath` use app-relative paths. */
  basePath?: string;
  /** Resolves an app-relative pathname (e.g. nested `/settings/<tab>`) to a top-level section. */
  resolvePath?: (pathname: string) => Section;
  /** Formats the app-relative canonical pathname for a section (e.g. `/settings/<activeTab>`). */
  formatPath?: (section: Section) => string;
  /** Invoked when browser back/forward changes the URL; receives the app-relative pathname. */
  onPopState?: (pathname: string, section: Section) => void;
}

export interface SectionRoute<Section extends string> {
  /** Active section resolved from the URL. */
  section: Section;
  /** Pushes the canonical path (or explicit `explicitPath`) onto browser history and activates it. */
  navigate: (next: Section, explicitPath?: string) => void;
  /** Updates the current section URL (push or replace) without leaving the section. */
  setSubPath: (pathname: string, options?: { replace?: boolean }) => void;
  /** Whether the back action can return to a previous in-app page or the fallback section. */
  canGoBack: boolean;
  /** Returns to the previous in-app page via history, or replaces with the fallback section on a deep link. */
  goBack: () => void;
}

/**
 * History-API section router: the URL is the single source of truth for the active page,
 * so refreshes, deep links and back/forward navigation land on the same view.
 */
export function useSectionRoute<Section extends string>(
  sections: readonly Section[],
  fallback: Section,
  options?: SectionRouteOptions<Section>,
): SectionRoute<Section> {
  // Keep the original casing; `resolveSection` compares case-insensitively but must return the
  // canonical section name (`dryRun`, not `dryrun`) so callers can switch on it.
  const sectionsKey = sections.join('\u0000');
  const basePath = normalizeBasePath(options?.basePath);
  const resolvePathRef = useRef(options?.resolvePath);
  const formatPathRef = useRef(options?.formatPath);
  const onPopStateRef = useRef(options?.onPopState);

  useEffect(() => {
    resolvePathRef.current = options?.resolvePath;
    formatPathRef.current = options?.formatPath;
    onPopStateRef.current = options?.onPopState;
  });

  const toAppPath = useCallback(
    (pathname: string) => stripBasePath(pathname, basePath),
    [basePath],
  );
  const toBrowserPath = useCallback(
    (pathname: string) => withBasePath(pathname, basePath),
    [basePath],
  );

  const resolve = useCallback(
    (pathname: string) => {
      if (resolvePathRef.current) return resolvePathRef.current(pathname);
      const known = sectionsKey.split('\u0000') as Section[];
      return resolveSection(pathname, known, fallback);
    },
    [sectionsKey, fallback],
  );

  const canonicalFor = useCallback(
    (target: Section) => {
      const appPath = formatPathRef.current ? formatPathRef.current(target) : sectionPath(target);
      return toBrowserPath(appPath);
    },
    [toBrowserPath],
  );

  const initialResolve = options?.resolvePath;
  const [section, setSection] = useState<Section>(() => {
    if (typeof window === 'undefined') return fallback;
    const appPath = stripBasePath(window.location.pathname, basePath);
    if (initialResolve) return initialResolve(appPath);
    return resolveSection(appPath, sections, fallback);
  });
  const [historyIndex, setHistoryIndex] = useState<number>(() =>
    typeof window === 'undefined' ? 0 : (readHistoryIndex(window.history.state) ?? 0),
  );
  const historyIndexRef = useRef(historyIndex);

  useEffect(() => {
    const onPopState = () => {
      const appPath = toAppPath(window.location.pathname);
      const next = resolve(appPath);
      const nextIdx = readHistoryIndex(window.history.state) ?? 0;
      if (!hasActiveDirtyDrawerDrafts()) {
        historyIndexRef.current = nextIdx;
        setHistoryIndex(nextIdx);
        setSection(next);
        onPopStateRef.current?.(appPath, next);
        return;
      }
      void resolveDrawerDraftsForNavigation().then((proceed) => {
        if (proceed) {
          historyIndexRef.current = nextIdx;
          setHistoryIndex(nextIdx);
          setSection(next);
          onPopStateRef.current?.(appPath, next);
          return;
        }
        // The browser already moved the address bar; put the active section back.
        const canonical = canonicalFor(section);
        if (window.location.pathname !== canonical) {
          window.history.pushState(
            { section, [HISTORY_INDEX_KEY]: historyIndexRef.current },
            '',
            canonical,
          );
        }
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [canonicalFor, resolve, section, toAppPath]);

  useEffect(() => {
    // Keep the address bar canonical and stamp the initial in-app history depth.
    const canonical = canonicalFor(section);
    const existingIdx = readHistoryIndex(window.history.state);
    if (window.location.pathname !== canonical || existingIdx === null) {
      const idx = existingIdx ?? historyIndexRef.current;
      window.history.replaceState({ section, [HISTORY_INDEX_KEY]: idx }, '', canonical);
    }
  }, [canonicalFor, section]);

  const navigate = useCallback(
    (next: Section, explicitPath?: string) => {
      const apply = () => {
        const nextPath = explicitPath ? toBrowserPath(explicitPath) : canonicalFor(next);
        if (window.location.pathname !== nextPath) {
          const nextIdx = historyIndexRef.current + 1;
          window.history.pushState({ section: next, [HISTORY_INDEX_KEY]: nextIdx }, '', nextPath);
          historyIndexRef.current = nextIdx;
          setHistoryIndex(nextIdx);
        }
        setSection(next);
      };
      if (!hasActiveDirtyDrawerDrafts()) {
        apply();
        return;
      }
      void resolveDrawerDraftsForNavigation().then((proceed) => {
        if (proceed) apply();
      });
    },
    [canonicalFor, toBrowserPath],
  );

  const setSubPath = useCallback(
    (pathname: string, subOptions?: { replace?: boolean }) => {
      if (typeof window === 'undefined') return;
      const nextPath = toBrowserPath(pathname);
      if (window.location.pathname === nextPath) return;
      if (subOptions?.replace) {
        window.history.replaceState(
          { section, [HISTORY_INDEX_KEY]: historyIndexRef.current },
          '',
          nextPath,
        );
        return;
      }
      const nextIdx = historyIndexRef.current + 1;
      window.history.pushState({ section, [HISTORY_INDEX_KEY]: nextIdx }, '', nextPath);
      historyIndexRef.current = nextIdx;
      setHistoryIndex(nextIdx);
    },
    [section, toBrowserPath],
  );

  const goBack = useCallback(() => {
    if (historyIndexRef.current > 0) {
      window.history.back();
      return;
    }
    if (section === fallback) return;
    const applyFallback = () => {
      const nextPath = toBrowserPath(sectionPath(fallback));
      window.history.replaceState({ section: fallback, [HISTORY_INDEX_KEY]: 0 }, '', nextPath);
      historyIndexRef.current = 0;
      setHistoryIndex(0);
      setSection(fallback);
    };
    if (!hasActiveDirtyDrawerDrafts()) {
      applyFallback();
      return;
    }
    void resolveDrawerDraftsForNavigation().then((proceed) => {
      if (proceed) applyFallback();
    });
  }, [fallback, section, toBrowserPath]);

  const canGoBack = historyIndex > 0 || section !== fallback;

  return { section, navigate, setSubPath, canGoBack, goBack };
}
