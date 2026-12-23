import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  DEFAULT_EXPORT_SECTION_IDS,
  MIN_BACKUP_PASSPHRASE_LENGTH,
  getBackupPassphraseChecks,
  type BackupCompatibilitySkipReason,
  type BackupImportMode,
  type BackupImportResponse,
  type BackupPreviewResponse,
  type BackupProxyTestResponse,
  type BackupSectionGroup,
  type BackupSectionId,
  type BackupSectionSummaryItem,
  type BackupSectionWarning,
} from '@mg/shared/contracts';
import {
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  FormField,
  Input,
  PASSWORD_MANAGER_IGNORE,
  RadioGroup,
  SecretInput,
  Skeleton,
  useI18n,
  useToast,
} from '@mg/ui';
import { CheckCircle2, Download, FileUp, Lock, Network, Upload } from 'lucide-react';
import { backupApi } from '../../api/backup';
import { HubApiError, formatTimestamp } from '../../api/http';

const GROUP_ORDER: readonly BackupSectionGroup[] = [
  'ingress',
  'delivery',
  'pipeline',
  'system',
  'host',
  'security',
  'history',
];

function groupItems<T extends { group: BackupSectionGroup }>(
  items: readonly T[],
): Array<{ group: BackupSectionGroup; items: T[] }> {
  const map = new Map<BackupSectionGroup, T[]>();
  for (const item of items) {
    const bucket = map.get(item.group) ?? [];
    bucket.push(item);
    map.set(item.group, bucket);
  }
  return GROUP_ORDER.filter((group) => map.has(group)).map((group) => ({
    group,
    items: map.get(group) ?? [],
  }));
}

type DetectedBackupEnvelope =
  | { kind: 'encrypted' }
  | { kind: 'plain' }
  | { kind: 'invalid' }
  | { kind: 'unsupported_version'; version: string };

/** Inspects backup JSON envelope locally so encrypted files prompt before any network request. */
function detectBackupEnvelope(rawText: string): DetectedBackupEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { kind: 'invalid' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { kind: 'invalid' };
  }
  const record = parsed as Record<string, unknown>;
  if (record.format !== BACKUP_FORMAT) return { kind: 'invalid' };
  if (record.version !== BACKUP_VERSION) {
    const version =
      typeof record.version === 'string' || typeof record.version === 'number'
        ? String(record.version)
        : 'unknown';
    return { kind: 'unsupported_version', version };
  }
  if (record.encrypted === true) {
    const validEncrypted =
      typeof record.kdf === 'object' &&
      record.kdf !== null &&
      typeof record.cipher === 'string' &&
      typeof record.iv === 'string' &&
      typeof record.tag === 'string' &&
      typeof record.ciphertext === 'string';
    return validEncrypted ? { kind: 'encrypted' } : { kind: 'invalid' };
  }
  if (record.encrypted === false && typeof record.data === 'object' && record.data !== null) {
    return { kind: 'plain' };
  }
  return { kind: 'invalid' };
}

export function BackupSettings() {
  const { t, locale } = useI18n();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [summary, setSummary] = useState<BackupSectionSummaryItem[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [exportSelected, setExportSelected] = useState<Set<BackupSectionId>>(
    () => new Set(DEFAULT_EXPORT_SECTION_IDS),
  );
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exporting, setExporting] = useState(false);
  const exportInFlightRef = useRef(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [rawPayload, setRawPayload] = useState<string | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [passphraseDialogOpen, setPassphraseDialogOpen] = useState(false);
  const [passphraseDialogError, setPassphraseDialogError] = useState<string | null>(null);
  const [preview, setPreview] = useState<BackupPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewInFlightRef = useRef(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [importSelected, setImportSelected] = useState<Set<BackupSectionId>>(() => new Set());
  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const [importing, setImporting] = useState(false);
  const importInFlightRef = useRef(false);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);
  const [confirmProxyFailOpen, setConfirmProxyFailOpen] = useState(false);
  const previewSeqRef = useRef(0);
  const [backupProxyChecking, setBackupProxyChecking] = useState(false);
  const [backupProxyStatus, setBackupProxyStatus] = useState<BackupProxyTestResponse | null>(null);
  const [proxyReconfigEnabled, setProxyReconfigEnabled] = useState(false);
  const [importGlobalProxyUrl, setImportGlobalProxyUrl] = useState('');
  const [normalizeCustomProxies, setNormalizeCustomProxies] = useState(true);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{
    testedUrl: string;
    response: BackupProxyTestResponse;
  } | null>(null);
  const [importResult, setImportResult] = useState<BackupImportResponse | null>(null);
  const [dragging, setDragging] = useState(false);

  const loadSummary = useCallback(async () => {
    try {
      const response = await backupApi.getSummary();
      setSummary(response.sections);
    } catch (err) {
      toast.notify({
        tone: 'error',
        title: t('hub.backup.loadFailed', {
          message: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      setLoadingSummary(false);
    }
  }, [t, toast]);

  useEffect(() => {
    let active = true;
    backupApi
      .getSummary()
      .then((response) => {
        if (active) setSummary(response.sections);
      })
      .catch((err: unknown) => {
        if (active) {
          toast.notify({
            tone: 'error',
            title: t('hub.backup.loadFailed', {
              message: err instanceof Error ? err.message : String(err),
            }),
          });
        }
      })
      .finally(() => {
        if (active) setLoadingSummary(false);
      });
    return () => {
      active = false;
    };
  }, [t, toast]);

  const exportGroups = useMemo(() => groupItems(summary), [summary]);
  const previewGroups = useMemo(() => groupItems(preview?.sections ?? []), [preview]);
  const passphraseChecks = useMemo(
    () => getBackupPassphraseChecks(exportPassphrase),
    [exportPassphrase],
  );
  const passphraseValid =
    passphraseChecks.length &&
    passphraseChecks.upper &&
    passphraseChecks.lower &&
    passphraseChecks.digit &&
    passphraseChecks.symbol;

  const toggleExport = (id: BackupSectionId, checked: boolean) => {
    setExportSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setExportError(null);
  };

  const toggleImport = (id: BackupSectionId, checked: boolean) => {
    setImportSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleExport = async () => {
    if (exportInFlightRef.current) return;
    if (exportSelected.size === 0) {
      setExportError(t('hub.backup.emptySelection'));
      return;
    }
    if (!passphraseValid) {
      setExportError(t('hub.backup.passphrase.weak'));
      return;
    }
    exportInFlightRef.current = true;
    setExportError(null);
    setExporting(true);
    try {
      const { blob, filename } = await backupApi.exportBackup({
        sections: [...exportSelected],
        passphrase: exportPassphrase,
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
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      exportInFlightRef.current = false;
      setExporting(false);
    }
  };

  const clearImportFile = useCallback(() => {
    previewSeqRef.current += 1;
    setFileName(null);
    setRawPayload(null);
    setImportPassphrase('');
    setPassphraseDialogOpen(false);
    setPassphraseDialogError(null);
    setPreview(null);
    setPreviewError(null);
    setImportSelected(new Set());
    setImportResult(null);
    setBackupProxyChecking(false);
    setBackupProxyStatus(null);
    setProxyReconfigEnabled(false);
    setImportGlobalProxyUrl('');
    setNormalizeCustomProxies(true);
    setProxyTestResult(null);
    setConfirmProxyFailOpen(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const runPreview = useCallback(
    async (payload: string, passphrase?: string, fromDialog = false) => {
      if (previewInFlightRef.current) return;
      previewInFlightRef.current = true;
      setPreviewLoading(true);
      setPreviewError(null);
      setPassphraseDialogError(null);
      setImportResult(null);
      try {
        const result = await backupApi.previewBackup(payload, passphrase);
        setPreview(result);
        setPassphraseDialogOpen(false);
        setPassphraseDialogError(null);
        setImportSelected(
          new Set(result.sections.filter((section) => section.compatible).map((s) => s.id)),
        );
        const seq = ++previewSeqRef.current;
        setImportGlobalProxyUrl('');
        setNormalizeCustomProxies(true);
        setProxyTestResult(null);
        setProxyReconfigEnabled(false);
        setBackupProxyStatus(null);
        if (result.proxySummary?.globalProxyUrl) {
          setBackupProxyChecking(true);
          void backupApi
            .testBackupProxy(payload, passphrase)
            .then((probe) => {
              if (previewSeqRef.current !== seq) return;
              setBackupProxyStatus(probe);
              setProxyReconfigEnabled(!probe.ok);
            })
            .catch((probeErr: unknown) => {
              if (previewSeqRef.current !== seq) return;
              setBackupProxyStatus({
                ok: false,
                proxyUrl: result.proxySummary?.globalProxyUrl ?? '',
                reachable: false,
                latencyMs: 0,
                error: probeErr instanceof Error ? probeErr.message : String(probeErr),
              });
              setProxyReconfigEnabled(true);
            })
            .finally(() => {
              if (previewSeqRef.current === seq) setBackupProxyChecking(false);
            });
        } else {
          setBackupProxyChecking(false);
        }
      } catch (err) {
        if (err instanceof HubApiError && err.code === 'passphrase_required') {
          setPreview(null);
          setPassphraseDialogOpen(true);
          setPassphraseDialogError(null);
        } else if (err instanceof HubApiError && err.code === 'invalid_passphrase') {
          setPreview(null);
          setPassphraseDialogOpen(true);
          setPassphraseDialogError(t('hub.backup.passphrase.invalid'));
        } else {
          setPreview(null);
          const message = err instanceof Error ? err.message : String(err);
          if (fromDialog) {
            setPassphraseDialogError(message);
          } else {
            setPassphraseDialogOpen(false);
            setPreviewError(message);
          }
        }
      } finally {
        previewInFlightRef.current = false;
        setPreviewLoading(false);
      }
    },
    [t],
  );

  const loadBackupFile = async (file: File) => {
    const text = await file.text();
    const detected = detectBackupEnvelope(text);
    setPreview(null);
    setImportSelected(new Set());
    setImportResult(null);
    setImportPassphrase('');
    setPassphraseDialogError(null);
    if (detected.kind === 'invalid') {
      setFileName(null);
      setRawPayload(null);
      setPassphraseDialogOpen(false);
      setPreviewError(t('hub.backup.invalidFile'));
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (detected.kind === 'unsupported_version') {
      setFileName(null);
      setRawPayload(null);
      setPassphraseDialogOpen(false);
      setPreviewError(t('hub.backup.unsupportedVersion', { version: detected.version }));
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setPreviewError(null);
    setFileName(file.name);
    setRawPayload(text);
    if (detected.kind === 'encrypted') {
      setPassphraseDialogOpen(true);
      return;
    }
    await runPreview(text);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void loadBackupFile(file);
  };

  const runProxyTest = async (urlToTest: string): Promise<BackupProxyTestResponse | null> => {
    const trimmed = urlToTest.trim();
    if (!trimmed) {
      setProxyTestResult(null);
      return null;
    }
    setTestingProxy(true);
    try {
      const response = await backupApi.testProxy(trimmed);
      setProxyTestResult({ testedUrl: trimmed, response });
      return response;
    } catch (err) {
      const response: BackupProxyTestResponse = {
        ok: false,
        proxyUrl: trimmed,
        reachable: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      };
      setProxyTestResult({ testedUrl: trimmed, response });
      return response;
    } finally {
      setTestingProxy(false);
    }
  };

  const performImport = async () => {
    if (!rawPayload || importSelected.size === 0 || importInFlightRef.current) return;
    importInFlightRef.current = true;
    setImporting(true);
    setPreviewError(null);
    const trimmedProxy = importGlobalProxyUrl.trim();
    try {
      const result = await backupApi.importBackup({
        payload: rawPayload,
        sections: [...importSelected],
        mode: importMode,
        ...(importPassphrase ? { passphrase: importPassphrase } : {}),
        ...(proxyReconfigEnabled
          ? {
              proxyOverride: {
                globalProxyUrl: trimmedProxy.length > 0 ? trimmedProxy : null,
                normalizeCustomToGlobal: normalizeCustomProxies,
              },
            }
          : {}),
      });
      setImportResult(result);
      toast.notify({
        tone: result.restartRequired ? 'warning' : 'success',
        title: t('hub.backup.importSuccess'),
      });
      await loadSummary();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      importInFlightRef.current = false;
      setImporting(false);
      setConfirmReplaceOpen(false);
      setConfirmProxyFailOpen(false);
    }
  };

  const continueImportAfterProxyCheck = () => {
    if (importMode === 'replace') {
      setConfirmReplaceOpen(true);
      return;
    }
    void performImport();
  };

  const onClickImport = async () => {
    if (importSelected.size === 0) {
      setPreviewError(t('hub.backup.importEmptySelection'));
      return;
    }
    const trimmedProxy = importGlobalProxyUrl.trim();
    if (proxyReconfigEnabled && trimmedProxy.length > 0) {
      const cachedOk =
        proxyTestResult?.testedUrl === trimmedProxy && proxyTestResult.response.ok === true;
      if (!cachedOk) {
        const result = await runProxyTest(trimmedProxy);
        if (!result?.ok) {
          setConfirmProxyFailOpen(true);
          return;
        }
      }
    }
    continueImportAfterProxyCheck();
  };

  const skipLabel = (reason: BackupCompatibilitySkipReason, detail?: string) =>
    t(`hub.backup.skipReason.${reason}`, { detail: detail ?? '' });

  const warningLabel = (warning: BackupSectionWarning) => t(`hub.backup.warning.${warning}`);

  return (
    <div className="flex flex-col gap-4">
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
              onClick={() => setExportSelected(new Set(summary.map((s) => s.id)))}
            >
              {t('hub.backup.action.selectAll')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setExportSelected(new Set(DEFAULT_EXPORT_SECTION_IDS))}
            >
              {t('hub.backup.action.selectDefaults')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setExportSelected(new Set())}>
              {t('hub.backup.action.selectNone')}
            </Button>
          </div>
        </div>

        {loadingSummary ? (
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
                        checked={exportSelected.has(item.id)}
                        onCheckedChange={(checked) => toggleExport(item.id, checked)}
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
                value={exportPassphrase}
                onChange={(event) => {
                  setExportPassphrase(event.target.value);
                  setExportError(null);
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
                    className={
                      met ? 'inline-flex items-center gap-1 text-success' : 'text-fg-muted'
                    }
                  >
                    <span aria-hidden="true">{met ? '✓' : '○'}</span>
                    {t(`hub.backup.passphrase.req.${key}`)}
                  </span>
                ))}
              </div>
            </div>
          )}
        </FormField>

        {exportError ? (
          <p role="alert" className="text-xs text-danger">
            {exportError}
          </p>
        ) : null}

        <div>
          <Button
            size="sm"
            loading={exporting}
            disabled={loadingSummary || exportSelected.size === 0 || !passphraseValid}
            leadingIcon={<Download className="size-3.5" />}
            onClick={() => void handleExport()}
          >
            {t('hub.backup.action.export')}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Upload className="size-4 text-fg-muted" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-fg">{t('hub.backup.importTitle')}</h2>
          </div>
          <p className="mt-1 text-xs text-fg-muted">{t('hub.backup.importDesc')}</p>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void loadBackupFile(file);
          }}
        />

        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed px-4 py-3 transition-colors ${
            dragging ? 'border-accent bg-accent-soft/40' : 'border-border-strong bg-subtle/30'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <FileUp className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="truncate text-xs text-fg-muted">
              {fileName
                ? t('hub.backup.selectedFile', { name: fileName })
                : t('hub.backup.dropHint')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={previewLoading}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('hub.backup.action.chooseFile')}
            </Button>
            {rawPayload ? (
              <Button size="sm" variant="ghost" onClick={clearImportFile}>
                {t('hub.backup.action.clearFile')}
              </Button>
            ) : null}
          </div>
        </div>

        {previewError ? (
          <p role="alert" className="text-xs text-danger">
            {previewError}
          </p>
        ) : null}

        {preview ? (
          <div className="flex flex-col gap-3 rounded-md border border-border bg-subtle/20 p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <Badge tone={preview.encrypted ? 'success' : 'warning'}>
                {preview.encrypted ? t('hub.backup.encryptedBadge') : t('hub.backup.plainBadge')}
              </Badge>
              <Badge tone="neutral" mono>
                {t('hub.backup.metaVersion', { version: preview.appVersion })}
              </Badge>
              <span>
                {t('hub.backup.metaTime', {
                  time: formatTimestamp(preview.exportedAt, locale),
                })}
              </span>
            </div>

            <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-surface">
              {previewGroups.map(({ group, items }) => (
                <div
                  key={group}
                  className="flex flex-col gap-1.5 px-3 py-2 sm:flex-row sm:items-start sm:gap-4"
                >
                  <span className="w-24 shrink-0 pt-0.5 text-[11px] font-semibold tracking-wide text-fg-muted">
                    {t(`hub.backup.group.${group}`)}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col divide-y divide-border/50">
                    {items.map((item) => (
                      <div key={item.id} className="flex flex-col gap-1 py-1 first:pt-0 last:pb-0">
                        <div className="flex items-center justify-between gap-2">
                          <Checkbox
                            checked={item.compatible && importSelected.has(item.id)}
                            disabled={!item.compatible}
                            onCheckedChange={(checked) => toggleImport(item.id, checked)}
                            label={t(`hub.backup.section.${item.id}`)}
                          />
                          <div className="flex shrink-0 items-center gap-1.5">
                            {!item.compatible ? (
                              <Badge tone="warning">{t('hub.backup.incompatibleBadge')}</Badge>
                            ) : item.warning ? (
                              <Badge tone="warning">{t('hub.backup.warningBadge')}</Badge>
                            ) : null}
                            <Badge tone="neutral" mono className="min-w-12 justify-center">
                              {t('hub.backup.itemCount', { count: item.count })}
                            </Badge>
                          </div>
                        </div>
                        {!item.compatible && item.skipReason ? (
                          <p className="pl-6 text-[11px] text-warning">
                            {skipLabel(item.skipReason, item.skipDetail)}
                          </p>
                        ) : item.warning ? (
                          <p className="pl-6 text-[11px] text-warning">
                            {warningLabel(item.warning)}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-2.5 rounded-md border border-border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5">
                  <Checkbox
                    checked={proxyReconfigEnabled}
                    onCheckedChange={setProxyReconfigEnabled}
                    label={t('hub.backup.proxy.title')}
                  />
                  <Network className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
                </div>
                {(preview.proxySummary?.totalCustomCount ?? 0) > 0 ? (
                  <Badge tone="warning">
                    {t('hub.backup.proxy.customBadge', {
                      count: preview.proxySummary?.totalCustomCount ?? 0,
                    })}
                  </Badge>
                ) : null}
              </div>

              {backupProxyChecking ? (
                <p role="status" className="pl-6 text-xs text-fg-muted">
                  {t('hub.backup.proxy.checkingBackup')}
                </p>
              ) : backupProxyStatus ? (
                <p
                  role="status"
                  className={`pl-6 text-xs ${
                    backupProxyStatus.ok ? 'text-success' : 'text-warning'
                  }`}
                >
                  {backupProxyStatus.ok
                    ? t('hub.backup.proxy.backupOk', { ms: backupProxyStatus.latencyMs })
                    : t('hub.backup.proxy.backupFailed', {
                        error: backupProxyStatus.error ?? 'Unknown error',
                      })}
                </p>
              ) : null}

              {proxyReconfigEnabled ? (
                <div className="flex flex-col gap-2.5 pl-6">
                  <FormField
                    label={t('hub.backup.proxy.globalUrlLabel')}
                    hint={t('hub.backup.proxy.globalUrlHint')}
                  >
                    {({ id, describedBy }) => (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          id={id}
                          type="url"
                          mono
                          aria-describedby={describedBy}
                          value={importGlobalProxyUrl}
                          onChange={(event) => {
                            setImportGlobalProxyUrl(event.target.value);
                            setProxyTestResult(null);
                          }}
                          placeholder={t('hub.backup.proxy.globalUrlPlaceholder')}
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          className="min-w-60 flex-1"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          loading={testingProxy}
                          disabled={importGlobalProxyUrl.trim().length === 0}
                          onClick={() => void runProxyTest(importGlobalProxyUrl)}
                        >
                          {t(
                            testingProxy
                              ? 'hub.backup.proxy.testingBtn'
                              : 'hub.backup.proxy.testBtn',
                          )}
                        </Button>
                      </div>
                    )}
                  </FormField>

                  {preview.proxySummary?.globalProxyUrl ? (
                    <p className="font-mono text-[11px] text-fg-muted">
                      {t('hub.backup.proxy.backupHint', {
                        url: preview.proxySummary.globalProxyUrl,
                      })}
                    </p>
                  ) : null}

                  {proxyTestResult && proxyTestResult.testedUrl === importGlobalProxyUrl.trim() ? (
                    <p
                      role="status"
                      className={`text-xs ${
                        proxyTestResult.response.ok ? 'text-success' : 'text-danger'
                      }`}
                    >
                      {proxyTestResult.response.ok
                        ? t('hub.backup.proxy.testOk', {
                            ms: proxyTestResult.response.latencyMs,
                          })
                        : t('hub.backup.proxy.testFailed', {
                            error: proxyTestResult.response.error ?? 'Unknown error',
                          })}
                    </p>
                  ) : null}

                  <Checkbox
                    checked={normalizeCustomProxies}
                    onCheckedChange={setNormalizeCustomProxies}
                    label={t('hub.backup.proxy.normalizeLabel')}
                  />
                </div>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-fg">
                {t('hub.backup.importMode.label')}
              </span>
              <RadioGroup
                value={importMode}
                options={[
                  { value: 'merge', label: t('hub.backup.importMode.merge') },
                  { value: 'replace', label: t('hub.backup.importMode.replace') },
                ]}
                onValueChange={(value) => setImportMode(value)}
                aria-label={t('hub.backup.importMode.label')}
              />
            </div>

            <div>
              <Button
                size="sm"
                loading={importing || testingProxy}
                disabled={importSelected.size === 0}
                leadingIcon={<Upload className="size-3.5" />}
                onClick={() => void onClickImport()}
              >
                {t('hub.backup.action.import')}
              </Button>
            </div>
          </div>
        ) : null}

        {importResult ? (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle/40 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-fg">
              <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
              <span>{t('hub.backup.resultTitle')}</span>
            </div>
            {importResult.restartRequired ? (
              <p className="text-xs text-warning">{t('hub.backup.restartRequired')}</p>
            ) : null}
            {(importResult.normalizedCustomProxyCount ?? 0) > 0 ? (
              <p className="text-xs text-fg-muted">
                {t('hub.backup.proxy.normalizedSummary', {
                  count: importResult.normalizedCustomProxyCount ?? 0,
                })}
              </p>
            ) : null}
            <div className="flex flex-col gap-1.5">
              {importResult.outcomes.map((outcome) => (
                <div
                  key={outcome.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="text-fg">{t(`hub.backup.section.${outcome.id}`)}</span>
                  <div className="flex items-center gap-1.5">
                    {outcome.status === 'skipped' ? (
                      <Badge tone="warning">
                        {outcome.skipReason
                          ? skipLabel(outcome.skipReason, outcome.skipDetail)
                          : t('hub.backup.result.skipped')}
                      </Badge>
                    ) : outcome.status === 'warning' ? (
                      <Badge tone="warning">
                        {t('hub.backup.result.warning', { count: outcome.importedCount })}
                      </Badge>
                    ) : (
                      <Badge tone="success">
                        {t('hub.backup.result.imported', { count: outcome.importedCount })}
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <Dialog
        open={passphraseDialogOpen && rawPayload !== null}
        onOpenChange={(open) => {
          if (!open && !previewLoading) clearImportFile();
        }}
        title={t('hub.backup.passphrase.dialogTitle')}
        description={t('hub.backup.passphrase.dialogDesc', { name: fileName ?? '' })}
        size="sm"
        footer={
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={previewLoading}
              onClick={clearImportFile}
            >
              {t('common.action.cancel')}
            </Button>
            <Button
              type="submit"
              form="backup-decrypt-form"
              size="sm"
              loading={previewLoading}
              disabled={importPassphrase.length === 0}
              leadingIcon={<Lock className="size-3.5" />}
            >
              {t('hub.backup.action.decryptPreview')}
            </Button>
          </>
        }
      >
        <form
          id="backup-decrypt-form"
          {...PASSWORD_MANAGER_IGNORE}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (rawPayload && importPassphrase.length > 0) {
              void runPreview(rawPayload, importPassphrase, true);
            }
          }}
        >
          <FormField label={t('hub.backup.passphrase.importLabel')}>
            {({ id }) => (
              <SecretInput
                id={id}
                autoFocus
                value={importPassphrase}
                onChange={(event) => {
                  setImportPassphrase(event.target.value);
                  if (passphraseDialogError) setPassphraseDialogError(null);
                }}
                placeholder={t('hub.backup.passphrase.placeholder')}
              />
            )}
          </FormField>
          {passphraseDialogError ? (
            <p role="alert" className="text-xs text-danger">
              {passphraseDialogError}
            </p>
          ) : null}
        </form>
      </Dialog>

      <ConfirmDialog
        open={confirmProxyFailOpen}
        onOpenChange={setConfirmProxyFailOpen}
        title={t('hub.backup.proxy.confirmContinueTitle')}
        description={t('hub.backup.proxy.confirmContinueDesc', {
          error: proxyTestResult?.response.error ?? 'Unknown error',
        })}
        confirmLabel={t('hub.backup.proxy.confirmContinueAction')}
        variant="danger"
        loading={importing}
        onConfirm={() => {
          setConfirmProxyFailOpen(false);
          continueImportAfterProxyCheck();
        }}
      />

      <ConfirmDialog
        open={confirmReplaceOpen}
        onOpenChange={setConfirmReplaceOpen}
        title={t('hub.backup.confirmReplaceTitle')}
        description={t('hub.backup.confirmReplaceDesc')}
        variant="danger"
        loading={importing}
        onConfirm={() => performImport()}
      />
    </div>
  );
}
