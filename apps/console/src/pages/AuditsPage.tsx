import { Tabs, useI18n } from '@mg/ui';
import { LogsPage } from '../features/mail/LogsPage';
import { MessageHistory } from '../features/chat/MessageHistory';

export interface AuditsPageProps {
  onImportAudit: (seed: { auditId: string; sourceKey: string }) => void;
}

export function AuditsPage({ onImportAudit }: AuditsPageProps) {
  const { t } = useI18n();
  return (
    <div className="flex max-h-(--mg-main-max-h) flex-col overflow-hidden">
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
            content: <LogsPage embedded onImportAudit={onImportAudit} />,
          },
        ]}
      />
    </div>
  );
}
