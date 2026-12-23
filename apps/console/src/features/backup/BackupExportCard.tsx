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
  Checkbox,
  FormField,
  SecretInput,
  Skeleton,
  useI18n,
  useToast,
} from '@mg/ui';
import { Download } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { errorMessage } from '../../shared/error-message';
import { groupItems } from './backup-envelope';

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
  const [exporting, setExporting] = useState(false);
  const exportInFlightRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const exportGroups = useMemo(() => groupItems(summary), [summary]);
  const passphraseChecks = useMemo(() => getBackupPassphraseChecks(passphrase), [passphrase]);
  const passphraseValid =
    passphraseChecks.length &&
    passphraseChecks.upper &&
    passphraseChecks.lower &&
    passphraseChecks.digit &&
    passphraseChecks.symbol;

  const toggle = (id: BackupSectionId, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setError(null);
  };

  const handleExport = async () => {
    if (exportInFlightRef.current) return;
    if (selected.size === 0) {
      setError(t('hub.backup.emptySelection'));
      return;
    }
    if (!passphraseValid) {
      setError(t('hub.backup.passphrase.weak'));
      return;
    }
    exportInFlightRef.current = true;
    setError(null);
    setExporting(true);
    try {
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
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      exportInFlightRef.current = false;
      setExporting(false);
    }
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
        <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-subtle/20">
          {exportGroups.map(({ group, items }) => (
            <div
              key={group}
              className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-start sm:gap-4"
            >
              <span className="w-24 shrink-0 pt-0.5 text-[11px] font-semibold tracking-wide text-fg-muted">
                {t(`hub.backup.group.${group}`)}
              </span>
              <div className="flex min-w-0 flex-1 flex-col divide-y divide-border/50">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 py-1 first:pt-0 last:pb-0"
                  >
                    <Checkbox
                      checked={selected.has(item.id)}
                      onCheckedChange={(checked) => toggle(item.id, checked)}
                      label={t(`hub.backup.section.${item.id}`)}
                    />
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.dependsOnHost ? (
                        <Badge tone="warning">{t('hub.backup.hostBadge')}</Badge>
                      ) : null}
                      {item.containsSecrets ? (
                        <Badge tone="accent">{t('hub.backup.secretBadge')}</Badge>
                      ) : null}
                      <Badge tone="neutral" mono className="min-w-12 justify-center">
                        {t('hub.backup.itemCount', { count: item.count })}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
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
                setError(null);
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

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <div>
        <Button
          size="sm"
          loading={exporting}
          disabled={loading || selected.size === 0 || !passphraseValid}
          leadingIcon={<Download className="size-3.5" />}
          onClick={() => void handleExport()}
        >
          {t('hub.backup.action.export')}
        </Button>
      </div>
    </section>
  );
}
