import { useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, LogOut, Menu } from 'lucide-react';
import { m } from 'motion/react';
import { cn } from '../cn';
import { LocaleToggle, useI18n } from '../i18n';
import { ThemeToggle } from '../theme';
import { Drawer } from './overlays';

const SIDEBAR_STORAGE_KEY = 'mg-sidebar-collapsed';

function readSidebarCollapsed(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Ignore storage quota/privacy-mode errors.
  }
}

export interface PageHeaderProps {
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  sticky?: boolean;
  className?: string;
}

export function PageHeader({ title, meta, actions, sticky = false, className }: PageHeaderProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-b border-border/80',
        sticky
          ? 'sticky top-13 z-10 -mx-4 -mt-4 mb-3 bg-surface/95 px-4 py-2 backdrop-blur-xs md:top-12 md:-mx-6 md:mt-0 md:px-6'
          : 'mb-4 pb-3',
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h1 className="truncate text-base font-semibold tracking-tight text-fg">{title}</h1>
        {meta ? <div className="flex min-w-0 flex-wrap items-center gap-1.5">{meta}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export interface NavItem {
  id: string;
  label: string;
  icon: ReactNode;
  badge?: string | number;
  /** When set, the nav item renders as a real link so deep links and new tabs work. */
  href?: string;
}

export interface AppShellProps {
  serviceName: string;
  serviceIcon?: ReactNode;
  version: string;
  navItems: ReadonlyArray<NavItem>;
  activeNavId: string;
  pageKey?: string;
  onSelectNav: (id: string) => void;
  onBack?: () => void;
  canGoBack?: boolean;
  headerExtra?: ReactNode;
  onLogout?: () => void;
  children: ReactNode;
}

export function AppShell({
  serviceName,
  serviceIcon,
  version,
  navItems,
  activeNavId,
  pageKey = activeNavId,
  onSelectNav,
  onBack,
  canGoBack = true,
  headerExtra,
  onLogout,
  children,
}: AppShellProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<boolean>(() => readSidebarCollapsed());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const activeNav = navItems.find((item) => item.id === activeNavId);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      writeSidebarCollapsed(next);
      return next;
    });
  }

  function renderNavList(mode: 'sidebar' | 'mobile', onAfterSelect?: () => void) {
    const isMobile = mode === 'mobile';
    return (
      <nav aria-label={t('common.app.primaryNav')} className="flex flex-1 flex-col gap-0.5 p-2">
        {navItems.map((item) => {
          const active = item.id === activeNavId;
          const navClassName = cn(
            'relative flex min-h-8 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium transition-colors',
            !isMobile &&
              (collapsed
                ? 'justify-center px-0'
                : 'justify-center px-0 lg:justify-start lg:px-2.5'),
            active ? 'text-fg' : 'text-fg-muted hover:bg-subtle/80 hover:text-fg',
          );
          const content = (
            <>
              {active ? (
                <m.span
                  layoutId={isMobile ? 'mg-mobile-nav-pill' : 'mg-desktop-nav-pill'}
                  transition={{ duration: 0.16, ease: 'easeOut' }}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-md border border-border/85 bg-surface shadow-2xs dark:bg-elevated"
                />
              ) : null}
              <span
                className={cn(
                  'relative z-10 inline-flex shrink-0 items-center justify-center transition-colors',
                  active ? 'text-accent' : 'text-fg-subtle',
                )}
                aria-hidden="true"
              >
                {item.icon}
              </span>
              {isMobile || !collapsed ? (
                <>
                  <span
                    className={cn(
                      'mg-fade relative z-10 min-w-0 flex-1 truncate',
                      !isMobile && 'hidden lg:inline',
                    )}
                  >
                    {item.label}
                  </span>
                  {item.badge !== undefined ? (
                    <span
                      className={cn(
                        'relative z-10 rounded bg-subtle px-1.5 py-0.5 font-mono text-[11px] text-fg-muted tabular-nums',
                        !isMobile && 'hidden lg:inline',
                      )}
                    >
                      {item.badge}
                    </span>
                  ) : null}
                </>
              ) : null}
            </>
          );

          if (item.href) {
            return (
              <a
                key={item.id}
                href={item.href}
                onClick={(event) => {
                  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) {
                    return;
                  }
                  event.preventDefault();
                  onSelectNav(item.id);
                  onAfterSelect?.();
                }}
                aria-current={active ? 'page' : undefined}
                title={!isMobile && collapsed ? item.label : undefined}
                className={navClassName}
              >
                {content}
              </a>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectNav(item.id);
                onAfterSelect?.();
              }}
              aria-current={active ? 'page' : undefined}
              title={!isMobile && collapsed ? item.label : undefined}
              className={navClassName}
            >
              {content}
            </button>
          );
        })}
      </nav>
    );
  }

  return (
    <div className="flex min-h-dvh w-full bg-canvas text-fg">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-accent-fg"
      >
        {t('common.app.skipToContent')}
      </a>

      {/* Desktop & tablet sidebar (hidden on mobile < 768px) */}
      <aside
        className={cn(
          'sticky top-0 z-30 hidden h-dvh shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-150 md:flex',
          collapsed ? 'w-16' : 'w-16 lg:w-55',
        )}
      >
        <div
          className={cn(
            'flex h-12 shrink-0 items-center border-b border-border px-3',
            collapsed ? 'justify-center' : 'justify-center lg:justify-start',
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {serviceIcon ? (
              <span
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-accent"
                aria-hidden="true"
              >
                {serviceIcon}
              </span>
            ) : null}
            {!collapsed ? (
              <span className="hidden truncate text-[13px] font-semibold tracking-tight text-fg lg:inline">
                {serviceName}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-1 flex-col overflow-y-auto">{renderNavList('sidebar')}</div>

        <div
          className={cn(
            'flex shrink-0 items-center border-t border-border px-3 py-2.5',
            collapsed ? 'justify-center' : 'justify-center lg:justify-start',
          )}
        >
          <span className="truncate font-mono text-[11px] text-fg-subtle tabular-nums">
            {t('common.app.version', { version })}
          </span>
        </div>

        <button
          type="button"
          onClick={toggleCollapsed}
          aria-label={collapsed ? t('common.app.expandSidebar') : t('common.app.collapseSidebar')}
          aria-expanded={!collapsed}
          title={collapsed ? t('common.app.expandSidebar') : t('common.app.collapseSidebar')}
          className="group/rail absolute inset-y-0 -right-2 z-30 hidden w-4 cursor-pointer focus-visible:outline-none lg:block"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-1/2 w-[1.5px] -translate-x-1/2 bg-border-strong opacity-0 transition-opacity duration-150 group-hover/rail:opacity-100 group-focus-visible/rail:opacity-100"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-12 left-1/2 inline-flex size-6 -translate-x-1/2 -translate-y-1/2 scale-90 items-center justify-center rounded-full border border-border-strong bg-surface text-fg-muted opacity-0 shadow-xs transition-[opacity,transform,background-color,color] duration-150 ease-out group-hover/rail:scale-100 group-hover/rail:bg-elevated group-hover/rail:text-fg group-hover/rail:opacity-100 group-focus-visible/rail:scale-100 group-focus-visible/rail:bg-elevated group-focus-visible/rail:text-fg group-focus-visible/rail:opacity-100 group-focus-visible/rail:ring-2 group-focus-visible/rail:ring-accent group-focus-visible/rail:ring-offset-2 group-focus-visible/rail:ring-offset-canvas"
          >
            {collapsed ? (
              <ChevronRight className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            )}
          </span>
        </button>
      </aside>

      {/* Mobile slide-out navigation drawer (< 768px) */}
      <Drawer
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        side="left"
        title={serviceName}
        description={t('common.app.version', { version })}
      >
        <div className="-mx-4 -my-4 flex min-h-[calc(100%+2rem)] flex-col justify-between">
          {renderNavList('mobile', () => setMobileMenuOpen(false))}
          <div className="flex flex-col gap-2 border-t border-border p-3">
            {onLogout ? (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onLogout();
                }}
                className="flex min-h-8 items-center gap-2 rounded-md border border-border px-3 text-[13px] font-medium text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
              >
                <LogOut className="size-4" aria-hidden="true" />
                <span>{t('common.app.logout')}</span>
              </button>
            ) : null}
          </div>
        </div>
      </Drawer>

      {/* Main viewport column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-13 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/95 px-3 backdrop-blur-xs md:h-12 md:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={t('common.app.openNavigation')}
              aria-expanded={mobileMenuOpen}
              className="inline-flex min-h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-fg transition-colors hover:bg-subtle md:hidden"
            >
              <Menu className="size-4" aria-hidden="true" />
            </button>
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                disabled={!canGoBack}
                aria-label={t('common.app.goBack')}
                title={t('common.app.goBack')}
                className="inline-flex min-h-8 min-w-8 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md border border-border bg-surface text-fg-muted transition-colors hover:border-border-strong hover:bg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-border disabled:hover:bg-surface disabled:hover:text-fg-muted disabled:active:scale-100 md:min-w-0 md:px-2"
              >
                <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden text-xs font-medium md:inline">{t('common.app.back')}</span>
              </button>
            ) : null}
            <div className="min-w-0">
              <span className="block truncate text-sm font-semibold text-fg md:hidden">
                {activeNav?.label ?? serviceName}
              </span>
              <span className="hidden truncate text-xs font-medium text-fg-muted md:block">
                {serviceName} <span className="mx-1 text-fg-subtle">/</span>{' '}
                <span className="text-fg">{activeNav?.label ?? serviceName}</span>
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {headerExtra ? <div className="flex items-center">{headerExtra}</div> : null}
            <LocaleToggle variant="compact" />
            <ThemeToggle variant="compact" />
            {onLogout ? (
              <button
                type="button"
                onClick={onLogout}
                aria-label={t('common.app.logout')}
                title={t('common.app.logout')}
                className="hidden min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-md border border-border bg-surface text-fg-muted transition-colors hover:border-border-strong hover:bg-subtle hover:text-fg md:inline-flex"
              >
                <LogOut className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </header>

        <main
          id="main-content"
          className="min-w-0 flex-1 px-4 py-4 [--mg-main-max-h:calc(100dvh-5.5rem)] md:px-6 md:py-5 md:[--mg-main-max-h:calc(100dvh-5.75rem)]"
        >
          <div key={pageKey} className="mg-enter mx-auto w-full max-w-6xl min-w-0">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
