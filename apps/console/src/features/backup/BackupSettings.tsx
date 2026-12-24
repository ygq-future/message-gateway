import type { BackupSectionSummaryItem } from '@mg/shared/contracts';
import { useI18n, useToast } from '@mg/ui';
import { useCallback, useEffect } from 'react';
import { api } from '../../api';
import { useAsyncResource } from '../../shared/use-async-resource';
import { BackupExportCard } from './BackupExportCard';
import { BackupImportCard } from './BackupImportCard';

export interface BackupSettingsProps {
  currentGlobalProxyUrl?: string | null;
  currentGlobalProxyUnhealthy?: boolean;
}

export function BackupSettings({
  currentGlobalProxyUrl,
  currentGlobalProxyUnhealthy,
}: BackupSettingsProps = {}) {
  const { t } = useI18n();
  const toast = useToast();

  const summaryResource = useAsyncResource<BackupSectionSummaryItem[]>(async () => {
    const response = await api.backup.getSummary();
    return response.sections;
  });

  useEffect(() => {
    if (summaryResource.error) {
      toast.notify({
        tone: 'error',
        title: t('hub.backup.loadFailed', { message: summaryResource.error }),
      });
    }
  }, [summaryResource.error, t, toast]);

  const reloadSummary = summaryResource.reload;
  const handleImported = useCallback(async () => {
    await reloadSummary();
  }, [reloadSummary]);

  return (
    <div className="flex flex-col gap-4">
      <BackupExportCard summary={summaryResource.data ?? []} loading={summaryResource.loading} />
      <BackupImportCard
        onImported={handleImported}
        currentGlobalProxyUrl={currentGlobalProxyUrl}
        currentGlobalProxyUnhealthy={currentGlobalProxyUnhealthy}
      />
    </div>
  );
}
