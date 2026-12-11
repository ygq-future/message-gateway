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
  sectionPath,
  useI18n,
  useSectionRoute,
  type NavItem,
} from '@mg/ui';
import { Activity, Clock, Inbox, LayoutDashboard, Mail, Settings } from 'lucide-react';

const COLLECTOR_SECTIONS = ['overview', 'accounts', 'logs', 'settings'] as const;

type CollectorSection = (typeof COLLECTOR_SECTIONS)[number];

function CollectorConsole() {
  const { t } = useI18n();
  const { section, navigate } = useSectionRoute(COLLECTOR_SECTIONS, 'overview');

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

  return (
    <AppShell
      serviceId="collector"
      serviceName={t('collector.service.name')}
      serviceIcon={<Mail className="size-4" />}
      version={APP_VERSION}
      navItems={navItems}
      activeNavId={section}
      onSelectNav={(id) => navigate(id as CollectorSection)}
    >
      <PageHeader
        title={activeTitle}
        meta={
          <>
            <Badge tone="success" dot>
              {t('common.status.ready')}
            </Badge>
            <Badge tone="neutral" mono>
              {t('collector.service.port')}
            </Badge>
          </>
        }
      />

      {section === 'overview' ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label={t('collector.overview.activeAccounts')}
              value="0"
              mono
              icon={<Mail className="size-4" />}
            />
            <StatCard
              label={t('collector.overview.outboxPending')}
              value="0"
              mono
              icon={<Inbox className="size-4" />}
            />
            <StatCard
              label={t('collector.overview.hubStatus')}
              value={t('common.status.ready')}
              icon={<Activity className="size-4" />}
              badge={
                <Badge tone="info" dot>
                  HTTP
                </Badge>
              }
            />
            <StatCard
              label={t('collector.overview.pollInterval')}
              value="60s"
              mono
              icon={<Clock className="size-4" />}
            />
          </div>

          <EmptyState
            icon={<Mail className="size-4" />}
            title={t('collector.service.name')}
            description={t('collector.overview.readyHint')}
          />
        </div>
      ) : null}

      {section === 'accounts' || section === 'logs' ? (
        <EmptyState title={activeTitle} description={t('collector.overview.readyHint')} />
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
      <CollectorConsole />
    </MgUiProvider>
  );
}
