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
import { Hash, LayoutDashboard, MessageSquare, Send, Settings } from 'lucide-react';
import {
  gatewayApi,
  setUnauthorizedListener,
  type AuthStatusResponse,
  type ProviderAccount,
} from './api';
import { ChannelsPage } from './pages/ChannelsPage';
import { DeliveriesPage } from './pages/DeliveriesPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { SettingsPage } from './pages/SettingsPage';

const GATEWAY_SECTIONS = ['overview', 'providers', 'channels', 'deliveries', 'settings'] as const;

type GatewaySection = (typeof GATEWAY_SECTIONS)[number];

function GatewayConsole() {
  const { t } = useI18n();
  const { section, navigate } = useSectionRoute(GATEWAY_SECTIONS, 'overview');
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [deadLetterCount, setDeadLetterCount] = useState(0);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [wizardRequest, setWizardRequest] = useState<{
    account?: ProviderAccount;
    nonce: number;
  } | null>(null);

  const connections = useModuleConnections({
    currentId: 'chat-gateway',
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
      id: 'overview',
      label: t('gateway.nav.overview'),
      icon: <LayoutDashboard className="size-4" />,
      href: sectionPath('overview'),
    },
    {
      id: 'providers',
      label: t('gateway.nav.providers'),
      icon: <MessageSquare className="size-4" />,
      href: sectionPath('providers'),
    },
    {
      id: 'channels',
      label: t('gateway.nav.channels'),
      icon: <Hash className="size-4" />,
      href: sectionPath('channels'),
    },
    {
      id: 'deliveries',
      label: t('gateway.nav.deliveries'),
      icon: <Send className="size-4" />,
      href: sectionPath('deliveries'),
      ...(deadLetterCount > 0 ? { badge: deadLetterCount } : {}),
    },
    {
      id: 'settings',
      label: t('gateway.nav.settings'),
      icon: <Settings className="size-4" />,
      href: sectionPath('settings'),
    },
  ];

  const activeTitle =
    section === 'overview'
      ? t('gateway.overview.title')
      : section === 'providers'
        ? t('gateway.providers.title')
        : section === 'channels'
          ? t('gateway.channels.title')
          : section === 'deliveries'
            ? t('gateway.deliveries.title')
            : t('gateway.settings.title');

  useEffect(() => {
    document.title = `${activeTitle} · ${t('gateway.service.name')}`;
  }, [activeTitle, t]);

  const handleSetupPassword = async (password: string) => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await gatewayApi.setupPassword(password);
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
      await gatewayApi.login(password);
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
    void gatewayApi.logout().finally(() => {
      clearDrawerDrafts();
      setAuthError(null);
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
  }, []);

  const handleStartWizard = useCallback(
    (account?: ProviderAccount) => {
      navigate('providers');
      setWizardRequest({ account, nonce: Date.now() });
    },
    [navigate],
  );

  if (!authStatus) {
    return <SessionLoader load={gatewayApi.getAuthStatus} onLoaded={setAuthStatus} />;
  }

  if (authStatus?.needsPasswordSetup) {
    return (
      <FirstRunSetupView
        serviceName={t('gateway.service.name')}
        serviceIcon={<Send className="size-4" />}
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
        serviceName={t('gateway.service.name')}
        serviceIcon={<Send className="size-4" />}
        version={APP_VERSION}
        loading={authSubmitting}
        error={authError}
        onSubmit={handleLogin}
      />
    );
  }

  return (
    <>
      <AppShell
        serviceId="chat-gateway"
        serviceName={t('gateway.service.name')}
        serviceIcon={<Send className="size-4" />}
        version={APP_VERSION}
        navItems={navItems}
        activeNavId={section}
        onSelectNav={(id) => {
          navigate(id as GatewaySection);
        }}
        modules={connections.modules}
        onManageModules={() => setConnectionsOpen(true)}
        onLogout={handleLogout}
      >
        {section === 'overview' ? (
          <OverviewPage
            onNavigate={navigate}
            onStartWizard={handleStartWizard}
            onSummaryChange={setDeadLetterCount}
          />
        ) : null}

        {section === 'providers' ? <ProvidersPage initialWizardRequest={wizardRequest} /> : null}

        {section === 'channels' ? <ChannelsPage /> : null}

        {section === 'deliveries' ? (
          <DeliveriesPage onDeadLetterCountChange={setDeadLetterCount} />
        ) : null}

        {section === 'settings' ? <SettingsPage /> : null}
      </AppShell>
      <ModuleConnectionsDialog
        open={connectionsOpen}
        onOpenChange={setConnectionsOpen}
        currentId="chat-gateway"
        controller={connections}
      />
    </>
  );
}

export function App() {
  return (
    <MgUiProvider>
      <GatewayConsole />
    </MgUiProvider>
  );
}
