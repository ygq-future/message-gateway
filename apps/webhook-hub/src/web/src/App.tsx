import { useCallback, useEffect, useState } from 'react';
import { APP_VERSION } from '@mg/shared/version';
import {
  AppShell,
  FirstRunSetupView,
  LoginView,
  MgUiProvider,
  ModuleConnectionsDialog,
  SessionLoader,
  clearDrawerDrafts,
  sectionPath,
  useI18n,
  useModuleConnections,
  useSectionRoute,
  type NavItem,
} from '@mg/ui';
import { Bot, FileSearch, GitBranch, MapPin, Settings, Webhook } from 'lucide-react';
import { hubApi, setUnauthorizedListener, type AuthStatus } from './api';
import { AiReadinessProvider } from './ai-readiness';
import { AiPage } from './pages/AiPage';
import { AuditsPage } from './pages/AuditsPage';
import { DestinationsPage } from './pages/DestinationsPage';
import { DryRunPage, type DryRunSeed } from './pages/DryRunPage';
import { OverviewPage } from './pages/OverviewPage';
import { RedactionPage } from './pages/RedactionPage';
import { RoutingPage } from './pages/RoutingPage';
import { SettingsPage } from './pages/SettingsPage';
import { SourcesPage } from './pages/SourcesPage';

const HUB_SECTIONS = [
  'overview',
  'status',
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
  const { section: route, navigate } = useSectionRoute(HUB_SECTIONS, 'sources');
  const section = route === 'overview' ? 'sources' : route;
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [dryRunSeed, setDryRunSeed] = useState<DryRunSeed | null>(null);
  const [routingInitialRuleId, setRoutingInitialRuleId] = useState<string | null>(null);
  const [settingsTab, setSettingsTab] = useState<'privacy' | 'network' | 'diagnostics'>('privacy');
  const [connectionsOpen, setConnectionsOpen] = useState(false);

  const connections = useModuleConnections({
    currentId: 'webhook-hub',
    enabled: authStatus?.authenticated === true,
    onSignedOut: (result) => {
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
      setAuthError(
        result.unreachable.length > 0
          ? t('common.shell.signedOutPartial', { count: result.unreachable.length })
          : null,
      );
    },
    onUnauthorized: () => {
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    },
  });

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
    section === 'status'
      ? t('hub.overview.title')
      : section === 'redaction'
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
      await hubApi.login(password);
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
    void hubApi.logout().finally(() => {
      clearDrawerDrafts();
      setAuthError(null);
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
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
        onSubmit={handleLogin}
      />
    );
  }

  return (
    <AiReadinessProvider authenticated={authStatus?.authenticated === true}>
      <AppShell
        serviceId="webhook-hub"
        serviceName={t('hub.service.name')}
        serviceIcon={<Webhook className="size-4" />}
        version={APP_VERSION}
        navItems={navItems}
        activeNavId={
          section === 'redaction' || section === 'dryRun' || section === 'status'
            ? 'settings'
            : section
        }
        onSelectNav={(id) => {
          if (id === 'routing') setRoutingInitialRuleId(null);
          navigate(id as HubSection);
        }}
        modules={connections.modules}
        onManageModules={() => setConnectionsOpen(true)}
        onLogout={handleLogout}
      >
        {section === 'status' ? (
          <OverviewPage
            onNavigate={(target) => {
              if (target === 'settings') setSettingsTab('diagnostics');
              navigate(target);
            }}
          />
        ) : null}
        {section === 'sources' ? (
          <SourcesPage
            onNavigate={(target) => {
              if (target === 'settings') setSettingsTab('diagnostics');
              navigate(target);
            }}
            onOpenRule={(ruleId) => {
              setRoutingInitialRuleId(ruleId);
              navigate('routing');
            }}
          />
        ) : null}
        {section === 'destinations' ? (
          <DestinationsPage
            onOpenSettings={() => {
              setSettingsTab('diagnostics');
              navigate('settings');
            }}
          />
        ) : null}
        {section === 'redaction' ? <RedactionPage /> : null}
        {section === 'ai' ? <AiPage /> : null}
        {section === 'routing' ? (
          <RoutingPage
            key={routingInitialRuleId ?? 'all'}
            initialRuleId={routingInitialRuleId ?? undefined}
          />
        ) : null}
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
            key={settingsTab}
            initialTab={settingsTab}
            onOpenDryRun={() => navigate('dryRun')}
            onOpenStatus={() => navigate('status')}
          />
        ) : null}
      </AppShell>
      <ModuleConnectionsDialog
        open={connectionsOpen}
        onOpenChange={setConnectionsOpen}
        currentId="webhook-hub"
        controller={connections}
      />
    </AiReadinessProvider>
  );
}

export function App() {
  return (
    <MgUiProvider>
      <HubConsole />
    </MgUiProvider>
  );
}
