import { useCallback, useEffect, useState } from 'react';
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
import { hubApi, setUnauthorizedListener, type AuthStatus } from './api';
import { ServerEventsProvider } from './api/events';
import { AiReadinessProvider } from './features/ai/ai-readiness';
import { AiPage } from './pages/AiPage';
import { AuditsPage } from './pages/AuditsPage';
import { DestinationsPage } from './pages/DestinationsPage';
import { DryRunPage, type DryRunSeed } from './pages/DryRunPage';
import { RedactionPage } from './pages/RedactionPage';
import { RoutingPage } from './pages/RoutingPage';
import { SettingsPage } from './pages/SettingsPage';
import { SourcesPage } from './pages/SourcesPage';

const HUB_SECTIONS = [
  'sources',
  'destinations',
  'routing',
  'audits',
  'ai',
  'settings',
  'redaction',
  'dryRun',
] as const;

type HubSection = (typeof HUB_SECTIONS)[number];

function HubConsole() {
  const { t } = useI18n();
  const { section, navigate, canGoBack, goBack } = useSectionRoute(HUB_SECTIONS, 'sources');
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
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
      href: sectionPath('sources'),
    },
    {
      id: 'destinations',
      label: t('hub.nav.destinations'),
      icon: <MapPin className="size-4" />,
      href: sectionPath('destinations'),
    },
    {
      id: 'routing',
      label: t('hub.nav.routing'),
      icon: <GitBranch className="size-4" />,
      href: sectionPath('routing'),
    },
    {
      id: 'audits',
      label: t('hub.nav.audits'),
      icon: <FileSearch className="size-4" />,
      href: sectionPath('audits'),
    },
    {
      id: 'ai',
      label: t('hub.nav.ai'),
      icon: <Bot className="size-4" />,
      href: sectionPath('ai'),
    },
    {
      id: 'settings',
      label: t('hub.nav.settings'),
      icon: <Settings className="size-4" />,
      href: sectionPath('settings'),
    },
  ];

  const activeTitle =
    section === 'redaction'
      ? t('hub.nav.redaction')
      : section === 'dryRun'
        ? t('hub.nav.dryRun')
        : (navItems.find((item) => item.id === section)?.label ?? t('hub.service.name'));

  useEffect(() => {
    document.title = `${activeTitle} · ${t('hub.service.name')}`;
  }, [activeTitle, t]);

  const handleSetupPassword = async (password: string) => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await hubApi.setupPassword(password);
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
      const res = await hubApi.login(password);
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
      setAuthSubmitting(false);
    }
  };

  const handleVerifyMfa = async (code: string) => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await hubApi.verifyMfa(code);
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
      setAuthSubmitting(false);
    }
  };

  const handleCancelMfa = () => {
    void hubApi.logout().finally(() => {
      setAuthError(null);
      setAuthStatus((prev) =>
        prev ? { ...prev, authenticated: false, mfaRequired: false } : prev,
      );
    });
  };

  const handleLogout = useCallback(() => {
    void hubApi.logout().finally(() => {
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
    return <SessionLoader load={hubApi.getAuthStatus} onLoaded={setAuthStatus} />;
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
          activeNavId={section === 'redaction' || section === 'dryRun' ? 'settings' : section}
          onSelectNav={(id) => navigate(id as HubSection)}
          onBack={goBack}
          canGoBack={canGoBack}
          onLogout={handleLogout}
        >
          {section === 'sources' ? <SourcesPage onNavigate={navigate} /> : null}
          {section === 'destinations' ? <DestinationsPage /> : null}
          {section === 'redaction' ? <RedactionPage /> : null}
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
