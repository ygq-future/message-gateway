import { useCallback, useEffect, useState } from 'react';
import { APP_VERSION } from '@mg/shared/version';
import {
  AppShell,
  Badge,
  FirstRunSetupView,
  LoginView,
  MgUiProvider,
  PageHeader,
  Skeleton,
  useI18n,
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

type GatewaySection = 'overview' | 'providers' | 'channels' | 'deliveries' | 'settings';

function GatewayConsole() {
  const { t } = useI18n();
  const [section, setSection] = useState<GatewaySection>('overview');
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [deadLetterCount, setDeadLetterCount] = useState(0);
  const [wizardRequest, setWizardRequest] = useState<{
    account?: ProviderAccount;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    setUnauthorizedListener(() => {
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
    return () => setUnauthorizedListener(null);
  }, []);

  useEffect(() => {
    let active = true;
    gatewayApi
      .getAuthStatus()
      .then((res) => {
        if (active) setAuthStatus(res);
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
      label: t('gateway.nav.overview'),
      icon: <LayoutDashboard className="size-4" />,
    },
    {
      id: 'providers',
      label: t('gateway.nav.providers'),
      icon: <MessageSquare className="size-4" />,
    },
    {
      id: 'channels',
      label: t('gateway.nav.channels'),
      icon: <Hash className="size-4" />,
    },
    {
      id: 'deliveries',
      label: t('gateway.nav.deliveries'),
      icon: <Send className="size-4" />,
      ...(deadLetterCount > 0 ? { badge: deadLetterCount } : {}),
    },
    {
      id: 'settings',
      label: t('gateway.nav.settings'),
      icon: <Settings className="size-4" />,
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
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false } : prev));
    });
  }, []);

  const handleStartWizard = useCallback((account?: ProviderAccount) => {
    setSection('providers');
    setWizardRequest({ account, nonce: Date.now() });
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
    <AppShell
      serviceId="gateway"
      serviceName={t('gateway.service.name')}
      serviceIcon={<Send className="size-4" />}
      version={APP_VERSION}
      navItems={navItems}
      activeNavId={section}
      onSelectNav={(id) => {
        setSection(id as GatewaySection);
      }}
      onLogout={handleLogout}
    >
      <PageHeader
        title={activeTitle}
        meta={
          <>
            <Badge tone="success" dot>
              {t('common.status.ready')}
            </Badge>
            <Badge tone="neutral" mono>
              {t('gateway.service.port')}
            </Badge>
          </>
        }
      />

      {section === 'overview' ? (
        <OverviewPage
          onNavigate={(next) => setSection(next)}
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
  );
}

export function App() {
  return (
    <MgUiProvider>
      <GatewayConsole />
    </MgUiProvider>
  );
}
