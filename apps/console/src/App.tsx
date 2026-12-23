import type { AuthStatus } from '@mg/shared/contracts';
import { api, setUnauthorizedListener } from './api';
import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION } from '@mg/shared/version';
import {
  AppShell,
  FirstRunSetupView,
  LoginView,
  MgUiProvider,
  SessionLoader,
  clearDrawerDrafts,
  sectionPath,
  useI18n,
  useSectionRoute,
  type NavItem,
} from '@mg/ui';
import { Bot, FileSearch, GitBranch, MapPin, Settings, Webhook } from 'lucide-react';
import { ServerEventsProvider } from './api/events';
import { AiReadinessProvider } from './features/ai/ai-readiness';
import { AiPage } from './pages/AiPage';
import { AuditsPage } from './pages/AuditsPage';
import { DestinationsPage } from './pages/DestinationsPage';
import { DryRunPage, type DryRunSeed } from './pages/DryRunPage';
import { RoutingPage } from './pages/RoutingPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  readCachedSettingsTab,
  resolveSettingsTabFromPath,
  settingsTabPath,
  writeCachedSettingsTab,
  type SettingsTab,
} from './pages/settings-tabs';
import { SourcesPage } from './pages/SourcesPage';
import { getConsoleBasePath, stripConsoleBasePath, withConsoleBasePath } from './shared/base-path';

const HUB_SECTIONS = [
  'sources',
  'destinations',
  'routing',
  'audits',
  'ai',
  'settings',
  'dryRun',
] as const;

type HubSection = (typeof HUB_SECTIONS)[number];

function resolveHubSection(pathname: string): HubSection {
  const segments = pathname.split('/').filter(Boolean);
  const first = (segments[0] ?? '').toLowerCase();
  if (first === 'settings' || first === 'redaction') return 'settings';
  for (const candidate of HUB_SECTIONS) {
    if (candidate.toLowerCase() === first) return candidate;
  }
  return 'sources';
}

function HubConsole() {
  const { t } = useI18n();
  const basePath = getConsoleBasePath();
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(() => {
    if (typeof window === 'undefined') return 'privacy';
    const fromPath = resolveSettingsTabFromPath(stripConsoleBasePath(window.location.pathname));
    if (fromPath) {
      writeCachedSettingsTab(fromPath);
      return fromPath;
    }
    return readCachedSettingsTab();
  });
  const { section, navigate, setSubPath, canGoBack, goBack } = useSectionRoute(
    HUB_SECTIONS,
    'sources',
    {
      basePath,
      resolvePath: resolveHubSection,
      formatPath: (target) =>
        target === 'settings' ? settingsTabPath(settingsTab) : sectionPath(target),
      onPopState: (pathname, nextSection) => {
        if (nextSection !== 'settings') return;
        const fromPath = resolveSettingsTabFromPath(pathname);
        if (fromPath) {
          writeCachedSettingsTab(fromPath);
          setSettingsTab(fromPath);
        } else {
          setSettingsTab(readCachedSettingsTab());
        }
      },
    },
  );
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const authInFlightRef = useRef(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [dryRunSeed, setDryRunSeed] = useState<DryRunSeed | null>(null);

  useEffect(() => {
    setUnauthorizedListener(() => {
      clearDrawerDrafts();
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
    return () => setUnauthorizedListener(null);
  }, []);

  const navItems: NavItem[] = [
    {
      id: 'sources',
      label: t('hub.nav.sources'),
      icon: <Webhook className="size-4" />,
      href: withConsoleBasePath(sectionPath('sources')),
    },
    {
      id: 'destinations',
      label: t('hub.nav.destinations'),
      icon: <MapPin className="size-4" />,
      href: withConsoleBasePath(sectionPath('destinations')),
    },
    {
      id: 'routing',
      label: t('hub.nav.routing'),
      icon: <GitBranch className="size-4" />,
      href: withConsoleBasePath(sectionPath('routing')),
    },
    {
      id: 'audits',
      label: t('hub.nav.audits'),
      icon: <FileSearch className="size-4" />,
      href: withConsoleBasePath(sectionPath('audits')),
    },
    {
      id: 'ai',
      label: t('hub.nav.ai'),
      icon: <Bot className="size-4" />,
      href: withConsoleBasePath(sectionPath('ai')),
    },
    {
      id: 'settings',
      label: t('hub.nav.settings'),
      icon: <Settings className="size-4" />,
      href: withConsoleBasePath(settingsTabPath(settingsTab)),
    },
  ];

  const activeTitle =
    section === 'settings' && settingsTab === 'redaction'
      ? t('hub.nav.redaction')
      : section === 'dryRun'
        ? t('hub.nav.dryRun')
        : (navItems.find((item) => item.id === section)?.label ?? t('hub.service.name'));

  useEffect(() => {
    document.title = `${activeTitle} · ${t('hub.service.name')}`;
  }, [activeTitle, t]);

  const handleSetupPassword = async (password: string) => {
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await api.auth.setupPassword(password);
      setAuthStatus({
        ok: true,
        authenticated: true,
        needsPasswordSetup: false,
        mode: authStatus?.mode ?? 'local',
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      authInFlightRef.current = false;
      setAuthSubmitting(false);
    }
  };

  const handleLogin = async (password: string) => {
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await api.auth.login(password);
      if (res.mfaRequired) {
        setAuthStatus((prev) => ({
          ok: true,
          authenticated: false,
          needsPasswordSetup: false,
          mode: prev?.mode ?? 'production',
          mfaRequired: true,
        }));
        return;
      }
      setAuthStatus({
        ok: true,
        authenticated: true,
        needsPasswordSetup: false,
        mode: authStatus?.mode ?? 'production',
        mfaRequired: false,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      authInFlightRef.current = false;
      setAuthSubmitting(false);
    }
  };

  const handleVerifyMfa = async (code: string) => {
    if (authInFlightRef.current) return;
    authInFlightRef.current = true;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await api.auth.verifyMfa(code);
      setAuthStatus({
        ok: true,
        authenticated: true,
        needsPasswordSetup: false,
        mode: authStatus?.mode ?? 'production',
        mfaRequired: false,
        mfaEnabled: true,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      authInFlightRef.current = false;
      setAuthSubmitting(false);
    }
  };

  const handleCancelMfa = () => {
    void api.auth.logout().finally(() => {
      setAuthError(null);
      setAuthStatus((prev) =>
        prev ? { ...prev, authenticated: false, mfaRequired: false } : prev,
      );
    });
  };

  const handleLogout = useCallback(() => {
    void api.auth.logout().finally(() => {
      clearDrawerDrafts();
      setAuthError(null);
      setAuthStatus((prev) =>
        prev ? { ...prev, authenticated: false, mfaRequired: false } : prev,
      );
    });
  }, []);

  const handleSignedOutAll = useCallback(() => {
    clearDrawerDrafts();
    setAuthError(null);
    setAuthStatus((prev) => (prev ? { ...prev, authenticated: false, mfaRequired: false } : prev));
  }, []);

  if (!authStatus) {
    return <SessionLoader load={api.auth.getStatus} onLoaded={setAuthStatus} />;
  }

  if (authStatus?.needsPasswordSetup) {
    return (
      <FirstRunSetupView
        serviceName={t('hub.service.name')}
        serviceIcon={<Webhook className="size-4" />}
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
        serviceName={t('hub.service.name')}
        serviceIcon={<Webhook className="size-4" />}
        version={APP_VERSION}
        loading={authSubmitting}
        error={authError}
        mfaRequired={authStatus?.mfaRequired === true}
        onSubmit={handleLogin}
        onVerifyMfa={handleVerifyMfa}
        onCancelMfa={handleCancelMfa}
      />
    );
  }

  return (
    <ServerEventsProvider authenticated={authStatus?.authenticated === true}>
      <AiReadinessProvider authenticated={authStatus?.authenticated === true}>
        <AppShell
          serviceName={t('hub.service.name')}
          serviceIcon={<Webhook className="size-4" />}
          version={APP_VERSION}
          navItems={navItems}
          pageKey={section}
          activeNavId={section === 'dryRun' ? 'settings' : section}
          onSelectNav={(id) => {
            if (id === 'settings') {
              const targetTab = readCachedSettingsTab();
              setSettingsTab(targetTab);
              navigate('settings', settingsTabPath(targetTab));
              return;
            }
            navigate(id as HubSection);
          }}
          onBack={goBack}
          canGoBack={canGoBack}
          onLogout={handleLogout}
        >
          {section === 'sources' ? <SourcesPage onNavigate={navigate} /> : null}
          {section === 'destinations' ? <DestinationsPage /> : null}
          {section === 'ai' ? <AiPage /> : null}
          {section === 'routing' ? <RoutingPage /> : null}
          {section === 'dryRun' ? (
            <DryRunPage key={dryRunSeed?.nonce ?? 'fresh'} seed={dryRunSeed} />
          ) : null}
          {section === 'audits' ? (
            <AuditsPage
              onImportAudit={(seed) => {
                setDryRunSeed({ ...seed, nonce: Date.now() });
                navigate('dryRun');
              }}
            />
          ) : null}
          {section === 'settings' ? (
            <SettingsPage
              activeTab={settingsTab}
              onTabChange={(nextTab) => {
                setSettingsTab(nextTab);
                setSubPath(settingsTabPath(nextTab));
              }}
              onOpenDryRun={() => navigate('dryRun')}
              onSignedOutAll={handleSignedOutAll}
            />
          ) : null}
        </AppShell>
      </AiReadinessProvider>
    </ServerEventsProvider>
  );
}

export function App() {
  return (
    <MgUiProvider>
      <HubConsole />
    </MgUiProvider>
  );
}
