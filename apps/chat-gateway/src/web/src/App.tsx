import { useState } from 'react';
import { APP_VERSION } from '@mg/shared/version';
import {
  AppShell,
  Badge,
  EmptyState,
  LocaleToggle,
  MgUiProvider,
  PageHeader,
  StatCard,
  ThemeToggle,
  useI18n,
  type NavItem,
} from '@mg/ui';
import {
  AlertTriangle,
  Gauge,
  Hash,
  LayoutDashboard,
  MessageSquare,
  RefreshCw,
  Send,
  Settings,
} from 'lucide-react';

type GatewaySection = 'overview' | 'providers' | 'channels' | 'deliveries' | 'settings';

function GatewayConsole() {
  const { t } = useI18n();
  const [section, setSection] = useState<GatewaySection>('overview');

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
      : (navItems.find((item) => item.id === section)?.label ?? t('gateway.service.name'));

  return (
    <AppShell
      serviceId="gateway"
      serviceName={t('gateway.service.name')}
      serviceIcon={<Send className="size-4" />}
      version={APP_VERSION}
      navItems={navItems}
      activeNavId={section}
      onSelectNav={(id) => setSection(id as GatewaySection)}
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
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label={t('gateway.overview.deliveredToday')}
              value="0"
              mono
              icon={<Send className="size-4" />}
            />
            <StatCard
              label={t('gateway.overview.retrying')}
              value="0"
              mono
              icon={<RefreshCw className="size-4" />}
            />
            <StatCard
              label={t('gateway.overview.deadLetter')}
              value="0"
              mono
              icon={<AlertTriangle className="size-4" />}
            />
            <StatCard
              label={t('gateway.overview.qqDailyQuota')}
              value="0 / 1000"
              mono
              icon={<Gauge className="size-4" />}
            />
          </div>

          <EmptyState
            icon={<Send className="size-4" />}
            title={t('gateway.service.name')}
            description={t('gateway.overview.readyHint')}
          />
        </div>
      ) : null}

      {section !== 'overview' && section !== 'settings' ? (
        <EmptyState title={activeTitle} description={t('gateway.overview.readyHint')} />
      ) : null}

      {section === 'settings' ? (
        <div className="grid max-w-2xl grid-cols-1 gap-3">
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
            <span className="text-sm font-medium text-fg">{t('common.theme.label')}</span>
            <ThemeToggle variant="segmented" />
          </section>
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
            <span className="text-sm font-medium text-fg">{t('common.locale.label')}</span>
            <LocaleToggle variant="segmented" />
          </section>
        </div>
      ) : null}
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
