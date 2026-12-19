import { Tabs, useI18n } from '@mg/ui';
import { LogsPage } from '../mail/LogsPage';
import { MessageHistory } from '../chat/MessageHistory';

export interface AuditsPageProps {
  onImportAudit: (seed: { auditId: string; sourceKey: string }) => void;
}

export function AuditsPage({ onImportAudit }: AuditsPageProps) {
  const { t } = useI18n();
  return (
    <div className="flex max-h-[calc(100dvh-5.5rem)] flex-col overflow-hidden md:max-h-[calc(100dvh-5.75rem)]">
      <Tabs
        fill
        items={[
          {
            value: 'messages',
            label: t('gateway.deliveries.title'),
            content: <MessageHistory onImportAudit={onImportAudit} />,
          },
          {
            value: 'mail',
            label: t('collector.logs.title'),
            content: <LogsPage embedded />,
          },
        ]}
      />
    </div>
  );
}
