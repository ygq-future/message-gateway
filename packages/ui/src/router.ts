import { useCallback, useEffect, useState } from 'react';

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

export interface SectionRoute<Section extends string> {
  /** Active section resolved from the URL. */
  section: Section;
  /** Pushes `/<section>` onto browser history and activates it. */
  navigate: (next: Section) => void;
}

/**
 * History-API section router: the URL is the single source of truth for the active page,
 * so refreshes, deep links and back/forward navigation land on the same view.
 */
export function useSectionRoute<Section extends string>(
  sections: readonly Section[],
  fallback: Section,
): SectionRoute<Section> {
  // Keep the original casing; `resolveSection` compares case-insensitively but must return the
  // canonical section name (`dryRun`, not `dryrun`) so callers can switch on it.
  const sectionsKey = sections.join('\u0000');

  const resolve = useCallback(
    (pathname: string) => {
      const known = sectionsKey.split('\u0000') as Section[];
      return resolveSection(pathname, known, fallback);
    },
    [sectionsKey, fallback],
  );

  const [section, setSection] = useState<Section>(() =>
    typeof window === 'undefined' ? fallback : resolve(window.location.pathname),
  );

  useEffect(() => {
    const onPopState = () => setSection(resolve(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [resolve]);

  useEffect(() => {
    // Keep the address bar canonical for `/`, unknown deep links and restored sessions.
    const canonical = sectionPath(section);
    if (window.location.pathname !== canonical) {
      window.history.replaceState({ section }, '', canonical);
    }
  }, [section]);

  const navigate = useCallback((next: Section) => {
    const nextPath = sectionPath(next);
    if (window.location.pathname !== nextPath) {
      window.history.pushState({ section: next }, '', nextPath);
    }
    setSection(next);
  }, []);

  return { section, navigate };
}
