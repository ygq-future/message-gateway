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
  Switch,
  ThemeToggle,
  sectionPath,
  useI18n,
  useSectionRoute,
  type NavItem,
} from '@mg/ui';
import {
  Bot,
  FileSearch,
  FlaskConical,
  GitBranch,
  Globe,
  LayoutDashboard,
  Lock,
  Settings,
  Shield,
  Webhook,
} from 'lucide-react';

const HUB_SECTIONS = [
  'overview',
  'sources',
  'redaction',
  'ai',
  'routing',
  'dryRun',
  'audits',
  'settings',
] as const;

type HubSection = (typeof HUB_SECTIONS)[number];

function HubConsole() {
  const { t } = useI18n();
  const { section, navigate } = useSectionRoute(HUB_SECTIONS, 'overview');
  const [aiMasterEnabled, setAiMasterEnabled] = useState(true);

  const navItems: NavItem[] = [
    {
      id: 'overview',
      label: t('hub.nav.overview'),
      icon: <LayoutDashboard className="size-4" />,
      href: sectionPath('overview'),
    },
    {
      id: 'sources',
      label: t('hub.nav.sources'),
      icon: <Webhook className="size-4" />,
      href: sectionPath('sources'),
    },
    {
      id: 'redaction',
      label: t('hub.nav.redaction'),
      icon: <Shield className="size-4" />,
      href: sectionPath('redaction'),
    },
    {
      id: 'ai',
      label: t('hub.nav.ai'),
      icon: <Bot className="size-4" />,
      href: sectionPath('ai'),
    },
    {
      id: 'routing',
      label: t('hub.nav.routing'),
      icon: <GitBranch className="size-4" />,
      href: sectionPath('routing'),
    },
    {
      id: 'dryRun',
      label: t('hub.nav.dryRun'),
      icon: <FlaskConical className="size-4" />,
      href: sectionPath('dryRun'),
    },
    {
      id: 'audits',
      label: t('hub.nav.audits'),
      icon: <FileSearch className="size-4" />,
      href: sectionPath('audits'),
    },
    {
      id: 'settings',
      label: t('hub.nav.settings'),
      icon: <Settings className="size-4" />,
      href: sectionPath('settings'),
    },
  ];

  const activeTitle =
    section === 'overview'
      ? t('hub.overview.title')
      : (navItems.find((item) => item.id === section)?.label ?? t('hub.service.name'));

  return (
    <AppShell
      serviceId="hub"
      serviceName={t('hub.service.name')}
      serviceIcon={<Webhook className="size-4" />}
      version={APP_VERSION}
      navItems={navItems}
      activeNavId={section}
      onSelectNav={(id) => navigate(id as HubSection)}
    >
      <PageHeader
        title={activeTitle}
        meta={
          <>
            <Badge tone="success" dot>
              {t('common.status.ready')}
            </Badge>
            <Badge tone="neutral" mono>
              {t('hub.service.port')}
            </Badge>
          </>
        }
      />

      {section === 'overview' ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label={t('hub.overview.publicPort')}
              value=":3000"
              mono
              icon={<Globe className="size-4" />}
              badge={<Badge tone="info">Ingress</Badge>}
            />
            <StatCard
              label={t('hub.overview.adminPort')}
              value=":3001"
              mono
              icon={<Lock className="size-4" />}
              badge={<Badge tone="neutral">Internal</Badge>}
            />
            <StatCard
              label={t('hub.overview.aiMasterSwitch')}
              value={aiMasterEnabled ? t('common.status.enabled') : t('common.status.disabled')}
              icon={<Bot className="size-4" />}
              badge={
                <Switch
                  checked={aiMasterEnabled}
                  onCheckedChange={setAiMasterEnabled}
                  aria-label={t('hub.overview.aiMasterSwitch')}
                />
              }
            />
            <StatCard
              label={t('hub.overview.privacyFirewall')}
              value="HMAC-SHA256"
              mono
              icon={<Shield className="size-4" />}
              badge={
                <Badge tone="success" dot>
                  {t('common.status.ready')}
                </Badge>
              }
            />
          </div>

          <EmptyState
            icon={<Webhook className="size-4" />}
            title={t('hub.service.name')}
            description={t('hub.overview.readyHint')}
          />
        </div>
      ) : null}

      {section !== 'overview' && section !== 'settings' ? (
        <EmptyState title={activeTitle} description={t('hub.overview.readyHint')} />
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
      <HubConsole />
    </MgUiProvider>
  );
}
