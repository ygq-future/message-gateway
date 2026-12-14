import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, LogOut, Menu } from 'lucide-react';
import { m } from 'motion/react';
import { cn } from '../cn';
import { openModule, requestModuleDirectoryRefresh } from '../federation/registry';
import type { ModulePeerSource, ModulePeerStatus } from '../federation/types';
import { LocaleToggle, useI18n } from '../i18n';
import { ThemeToggle } from '../theme';
import { Drawer, Popover } from './overlays';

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

export interface ModuleLink {
  id: string;
  label: string;
  href: string;
  portLabel?: string;
  /** Broker label when this module is reachable through a directly paired hub. */
  viaLabel?: string;
  status?: ModulePeerStatus;
  source?: ModulePeerSource;
}

export interface ModuleSwitcherProps {
  modules?: ReadonlyArray<ModuleLink>;
  currentModuleId: string;
  variant?: 'popover' | 'list';
  onManageModules?: () => void;
  /** Whether the containing mobile drawer is visible; list variant requests a snapshot when it becomes active. */
  active?: boolean;
  className?: string;
}

function moduleStatusDotClass(status: ModulePeerStatus | undefined): string {
  if (status === 'online') return 'bg-success';
  if (status === 'offline') return 'bg-danger';
  return 'bg-border-strong';
}

export function ModuleSwitcher({
  modules,
  currentModuleId,
  variant = 'popover',
  onManageModules,
  active = true,
  className,
}: ModuleSwitcherProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (variant === 'list' ? active : open) requestModuleDirectoryRefresh();
  }, [active, variant, open]);

  const manageButton = onManageModules ? (
    <button
      type="button"
      onClick={() => {
        setOpen(false);
        onManageModules();
      }}
      className="flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-[13px] text-fg-muted transition-colors hover:bg-subtle hover:text-fg"
    >
      <span>{t('common.shell.manage')}</span>
      <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
    </button>
  ) : null;

  if (!modules || modules.length === 0) {
    if (!onManageModules) return null;
    if (variant === 'list') {
      return (
        <div className={cn('flex flex-col gap-1', className)}>
          <span className="px-2 text-[11px] font-medium text-fg-subtle">
            {t('common.shell.title')}
          </span>
          {manageButton}
        </div>
      );
    }
    return (
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        trigger={
          <button
            type="button"
            aria-label={t('common.shell.manage')}
            className={cn(
              'inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-subtle',
              className,
            )}
          >
            <span className="max-w-28 truncate">{t('common.shell.title')}</span>
            <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          </button>
        }
      >
        <div className="flex w-56 flex-col gap-0.5">{manageButton}</div>
      </Popover>
    );
  }

  const current = modules.find((item) => item.id === currentModuleId) ?? modules[0];

  const statusLabel = (status: ModulePeerStatus | undefined): string =>
    status === 'online'
      ? t('common.shell.status.online')
      : status === 'offline'
        ? t('common.shell.status.offline')
        : t('common.shell.status.unknown');

  const locationLabel = (mod: ModuleLink): string | undefined =>
    mod.source
      ? mod.source === 'pair'
        ? t('common.shell.remote')
        : t('common.shell.local')
      : mod.viaLabel
        ? t('common.shell.via', { name: mod.viaLabel })
        : mod.portLabel;

  const handleSelect = (event: MouseEvent<HTMLAnchorElement>, mod: ModuleLink) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    setOpen(false);
    if (mod.id !== currentModuleId && mod.status !== 'offline') {
      openModule(mod.id);
    }
  };

  if (variant === 'list') {
    return (
      <div className={cn('flex flex-col gap-1', className)}>
        <span className="px-2 text-[11px] font-medium text-fg-subtle">
          {t('common.app.switchModule')}
        </span>
        {modules.map((mod) => {
          const isCurrent = mod.id === currentModuleId;
          const isOffline = !isCurrent && mod.status === 'offline';
          return (
            <a
              key={mod.id}
              href={mod.href}
              onClick={(event) => handleSelect(event, mod)}
              aria-current={isCurrent ? 'page' : undefined}
              aria-disabled={isOffline ? true : undefined}
              title={isOffline ? t('common.shell.openOfflineHint') : undefined}
              className={cn(
                'flex min-h-8 items-center justify-between gap-2 rounded-md px-2.5 text-[13px] transition-colors',
                isCurrent
                  ? 'bg-accent-soft font-medium text-accent'
                  : isOffline
                    ? 'cursor-not-allowed text-fg-muted opacity-60'
                    : 'text-fg-muted hover:bg-subtle hover:text-fg',
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', moduleStatusDotClass(mod.status))}
                />
                <span className="truncate">{mod.label}</span>
                <span className="sr-only">{statusLabel(mod.status)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-fg-subtle">
                {locationLabel(mod)}
                {!isCurrent ? <ArrowUpRight className="size-3" aria-hidden="true" /> : null}
              </span>
            </a>
          );
        })}
        {manageButton ? (
          <div className="mt-0.5 border-t border-border pt-1">{manageButton}</div>
        ) : null}
      </div>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <button
          type="button"
          aria-label={t('common.app.switchModule')}
          className={cn(
            'inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-subtle',
            className,
          )}
        >
          <span
            aria-hidden="true"
            className={cn('size-1.5 shrink-0 rounded-full', moduleStatusDotClass(current?.status))}
          />
          <span className="max-w-28 truncate">{current?.label}</span>
          <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
        </button>
      }
    >
      <div className="flex w-56 flex-col gap-0.5">
        <div className="px-2 py-1 text-[11px] font-medium text-fg-subtle">
          {t('common.app.switchModule')}
        </div>
        {modules.map((mod) => {
          const isCurrent = mod.id === currentModuleId;
          const isOffline = !isCurrent && mod.status === 'offline';
          return (
            <a
              key={mod.id}
              href={mod.href}
              onClick={(event) => handleSelect(event, mod)}
              aria-current={isCurrent ? 'page' : undefined}
              aria-disabled={isOffline ? true : undefined}
              title={isOffline ? t('common.shell.openOfflineHint') : undefined}
              className={cn(
                'flex min-h-8 items-center justify-between gap-2 rounded px-2 py-1.5 text-xs transition-colors',
                isCurrent
                  ? 'bg-accent-soft font-medium text-accent'
                  : isOffline
                    ? 'cursor-not-allowed text-fg-muted opacity-60'
                    : 'text-fg hover:bg-subtle',
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 shrink-0 rounded-full', moduleStatusDotClass(mod.status))}
                />
                <span className="truncate">{mod.label}</span>
                <span className="sr-only">{statusLabel(mod.status)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-fg-muted">
                {locationLabel(mod)}
                {!isCurrent ? <ArrowUpRight className="size-3" aria-hidden="true" /> : null}
              </span>
            </a>
          );
        })}
        {manageButton ? (
          <div className="mt-0.5 border-t border-border pt-1">{manageButton}</div>
        ) : null}
      </div>
    </Popover>
  );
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
  serviceId: string;
  serviceIcon?: ReactNode;
  version: string;
  navItems: ReadonlyArray<NavItem>;
  activeNavId: string;
  onSelectNav: (id: string) => void;
  modules?: ReadonlyArray<ModuleLink>;
  onManageModules?: () => void;
  headerExtra?: ReactNode;
  onLogout?: () => void;
  children: ReactNode;
}

export function AppShell({
  serviceName,
  serviceId,
  serviceIcon,
  version,
  navItems,
  activeNavId,
  onSelectNav,
  modules,
  onManageModules,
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
                  'relative z-10 inline-flex shrink-0 items-center justify-center',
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
                      'relative z-10 min-w-0 flex-1 truncate',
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
          collapsed ? 'w-16' : 'w-16 lg:w-[220px]',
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
            className="pointer-events-none absolute top-12 left-1/2 inline-flex size-6 -translate-x-1/2 -translate-y-1/2 scale-90 items-center justify-center rounded-full border border-border-strong bg-surface text-fg-muted opacity-0 shadow-xs transition-all duration-150 group-hover/rail:scale-100 group-hover/rail:bg-elevated group-hover/rail:text-fg group-hover/rail:opacity-100 group-focus-visible/rail:scale-100 group-focus-visible/rail:bg-elevated group-focus-visible/rail:text-fg group-focus-visible/rail:opacity-100 group-focus-visible/rail:ring-2 group-focus-visible/rail:ring-accent group-focus-visible/rail:ring-offset-2 group-focus-visible/rail:ring-offset-canvas"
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
        <div className="-mx-4 -my-4 flex min-h-full flex-col justify-between">
          {renderNavList('mobile', () => setMobileMenuOpen(false))}
          <div className="flex flex-col gap-3 border-t border-border p-3">
            <ModuleSwitcher
              modules={modules}
              currentModuleId={serviceId}
              variant="list"
              active={mobileMenuOpen}
              onManageModules={onManageModules}
            />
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
            <div className="hidden sm:flex">
              <ModuleSwitcher
                modules={modules}
                currentModuleId={serviceId}
                onManageModules={onManageModules}
              />
            </div>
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

        <main id="main-content" className="min-w-0 flex-1 px-4 py-4 md:px-6 md:py-5">
          <div className="mx-auto w-full max-w-6xl min-w-0">{children}</div>
        </main>
      </div>
    </div>
  );
}
