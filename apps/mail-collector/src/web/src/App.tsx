import { useCallback, useEffect, useState } from 'react';
import { APP_VERSION } from '@mg/shared/version';
import {
  AppShell,
  FirstRunSetupView,
  LoginView,
  MgUiProvider,
  Skeleton,
  sectionPath,
  useI18n,
  useSectionRoute,
  type NavItem,
} from '@mg/ui';
import { Activity, LayoutDashboard, Mail, Settings } from 'lucide-react';
import { collectorApi, setUnauthorizedListener, type AuthStatus } from './api';
import { AccountsPage } from './pages/AccountsPage';
import { LogsPage } from './pages/LogsPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';

const COLLECTOR_SECTIONS = ['overview', 'accounts', 'logs', 'settings'] as const;

type CollectorSection = (typeof COLLECTOR_SECTIONS)[number];

function CollectorConsole() {
  const { t } = useI18n();
  const { section, navigate } = useSectionRoute(COLLECTOR_SECTIONS, 'overview');
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    setUnauthorizedListener(() => {
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
    return () => setUnauthorizedListener(null);
  }, []);

  useEffect(() => {
    let active = true;
    collectorApi
      .getAuthStatus()
      .then((response) => {
        if (active) setAuthStatus(response);
      })
      .catch(() => {
        if (active) {
          setAuthStatus({
            ok: true,
            authenticated: false,
            needsPasswordSetup: false,
            mode: 'production',
          });
        }
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const navItems: NavItem[] = [
    {
      id: 'overview',
      label: t('collector.nav.overview'),
      icon: <LayoutDashboard className="size-4" />,
      href: sectionPath('overview'),
    },
    {
      id: 'accounts',
      label: t('collector.nav.accounts'),
      icon: <Mail className="size-4" />,
      href: sectionPath('accounts'),
    },
    {
      id: 'logs',
      label: t('collector.nav.logs'),
      icon: <Activity className="size-4" />,
      href: sectionPath('logs'),
    },
    {
      id: 'settings',
      label: t('collector.nav.settings'),
      icon: <Settings className="size-4" />,
      href: sectionPath('settings'),
    },
  ];

  const activeTitle =
    section === 'overview'
      ? t('collector.overview.title')
      : (navItems.find((item) => item.id === section)?.label ?? t('collector.service.name'));

  useEffect(() => {
    document.title = `${activeTitle} · ${t('collector.service.name')}`;
  }, [activeTitle, t]);

  const handleSetupPassword = async (password: string) => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await collectorApi.setupPassword(password);
      setAuthStatus({
        ok: true,
        authenticated: true,
        needsPasswordSetup: false,
        mode: authStatus?.mode ?? 'local',
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogin = async (password: string) => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await collectorApi.login(password);
      setAuthStatus({
        ok: true,
        authenticated: true,
        needsPasswordSetup: false,
        mode: authStatus?.mode ?? 'production',
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = useCallback(() => {
    void collectorApi.logout().finally(() => {
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
  }, []);

  if (authLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6">
        <div className="flex w-full max-w-sm flex-col gap-3">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-40 w-full" />
        </div>
      </div>
    );
  }

  if (authStatus?.needsPasswordSetup) {
    return (
      <FirstRunSetupView
        serviceName={t('collector.service.name')}
        serviceIcon={<Mail className="size-4" />}
        version={APP_VERSION}
        loading={authSubmitting}
        error={authError}
        onSubmit={handleSetupPassword}
      />
    );
  }

  if (!authStatus?.authenticated) {
    return (
      <LoginView
        serviceName={t('collector.service.name')}
        serviceIcon={<Mail className="size-4" />}
        version={APP_VERSION}
        loading={authSubmitting}
        error={authError}
        onSubmit={handleLogin}
      />
    );
  }

  return (
    <AppShell
      serviceId="collector"
      serviceName={t('collector.service.name')}
      serviceIcon={<Mail className="size-4" />}
      version={APP_VERSION}
      navItems={navItems}
      activeNavId={section}
      onSelectNav={(id) => {
        navigate(id as CollectorSection);
      }}
      onLogout={handleLogout}
    >
      {section === 'overview' ? (
        <OverviewPage
          onNavigate={(next) => {
            navigate(next);
          }}
        />
      ) : null}
      {section === 'accounts' ? <AccountsPage /> : null}
      {section === 'logs' ? <LogsPage /> : null}
      {section === 'settings' ? <SettingsPage /> : null}
    </AppShell>
  );
}

export function App() {
  return (
    <MgUiProvider>
      <CollectorConsole />
    </MgUiProvider>
  );
}
