import {
  DEFAULT_EXPORT_SECTION_IDS,
  MIN_BACKUP_PASSPHRASE_LENGTH,
  getBackupPassphraseChecks,
  type BackupSectionId,
  type BackupSectionSummaryItem,
} from '@mg/shared/contracts';
import {
  Badge,
  Button,
  FormField,
  SecretInput,
  Skeleton,
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../../api';
import { errorMessage } from '../../shared/error-message';
import { BackupSectionChecklist } from './BackupSectionChecklist';

export interface BackupExportCardProps {
  summary: BackupSectionSummaryItem[];
  loading: boolean;
}

export function BackupExportCard({ summary, loading }: BackupExportCardProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [selected, setSelected] = useState<Set<BackupSectionId>>(
    () => new Set(DEFAULT_EXPORT_SECTION_IDS),
  );
  const [passphrase, setPassphrase] = useState('');

  const passphraseChecks = useMemo(() => getBackupPassphraseChecks(passphrase), [passphrase]);
  const passphraseValid =
    passphraseChecks.length &&
    passphraseChecks.upper &&
    passphraseChecks.lower &&
    passphraseChecks.digit &&
    passphraseChecks.symbol;

  const exportSubmission = useFormSubmission<[], void>({
    allowCleanSubmit: true,
    onSubmit: async () => {
      if (selected.size === 0) {
        exportSubmission.setError(t('hub.backup.emptySelection'));
        return;
      }
      if (!passphraseValid) {
        exportSubmission.setError(t('hub.backup.passphrase.weak'));
        return;
      }
      const { blob, filename } = await api.backup.exportBackup({
        sections: [...selected],
        passphrase,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.notify({
        tone: 'success',
        title: t('hub.backup.exportSuccess', { filename }),
      });
    },
    onError: errorMessage,
  });

  const toggle = (id: BackupSectionId, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    exportSubmission.setError(null);
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Download className="size-4 text-fg-muted" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-fg">{t('hub.backup.exportTitle')}</h2>
          </div>
          <p className="mt-1 text-xs text-fg-muted">{t('hub.backup.exportDesc')}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSelected(new Set(summary.map((s) => s.id)))}
          >
            {t('hub.backup.action.selectAll')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSelected(new Set(DEFAULT_EXPORT_SECTION_IDS))}
          >
            {t('hub.backup.action.selectDefaults')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            {t('hub.backup.action.selectNone')}
          </Button>
        </div>
      </div>

      {loading ? (
        <Skeleton className="h-44 w-full" />
      ) : (
        <BackupSectionChecklist
          items={summary}
          selected={selected}
          onToggle={toggle}
          className="bg-subtle/20"
          renderBadges={(item) => (
            <>
              {item.dependsOnHost ? (
                <Badge tone="warning">{t('hub.backup.hostBadge')}</Badge>
              ) : null}
              {item.containsSecrets ? (
                <Badge tone="accent">{t('hub.backup.secretBadge')}</Badge>
              ) : null}
            </>
          )}
        />
      )}

      <FormField
        label={t('hub.backup.passphrase.label')}
        hint={t('hub.backup.passphrase.hint')}
        required
      >
        {({ id, describedBy }) => (
          <div className="flex flex-col gap-1.5">
            <SecretInput
              id={id}
              aria-describedby={describedBy}
              minLength={MIN_BACKUP_PASSPHRASE_LENGTH}
              value={passphrase}
              onChange={(event) => {
                setPassphrase(event.target.value);
                exportSubmission.setError(null);
              }}
              placeholder={t('hub.backup.passphrase.placeholder')}
              className="max-w-md"
            />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
              {(
                [
                  ['length', passphraseChecks.length],
                  ['upper', passphraseChecks.upper],
                  ['lower', passphraseChecks.lower],
                  ['digit', passphraseChecks.digit],
                  ['symbol', passphraseChecks.symbol],
                ] as const
              ).map(([key, met]) => (
                <span
                  key={key}
                  className={met ? 'inline-flex items-center gap-1 text-success' : 'text-fg-muted'}
                >
                  <span aria-hidden="true">{met ? '✓' : '○'}</span>
                  {t(`hub.backup.passphrase.req.${key}`)}
                </span>
              ))}
            </div>
          </div>
        )}
      </FormField>

      {exportSubmission.error ? (
        <p role="alert" className="text-xs text-danger">
          {exportSubmission.error}
        </p>
      ) : null}

      <div>
        <Button
          size="sm"
          loading={exportSubmission.submitting}
          disabled={loading || selected.size === 0 || !passphraseValid}
          leadingIcon={<Download className="size-3.5" />}
          onClick={() => void exportSubmission.submit()}
        >
          {t('hub.backup.action.export')}
        </Button>
      </div>
    </section>
  );
}
