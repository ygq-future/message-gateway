import type {
  BackupCompatibilitySkipReason,
  BackupImportMode,
  BackupImportResponse,
  BackupPreviewResponse,
  BackupProxyTestResponse,
  BackupSectionId,
  BackupSectionWarning,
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
  useFormSubmission,
  useI18n,
  useToast,
} from '@mg/ui';
import { CheckCircle2, FileUp, Lock, Network, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { api, formatTimestamp, HubApiError } from '../../api';
import { errorMessage } from '../../shared/error-message';
import { useConfirmAction } from '../../shared/use-confirm-action';
import { useProxyProbe } from '../../shared/use-proxy-probe';
import { detectBackupEnvelope, shouldKeepCurrentProxyOnMerge } from './backup-envelope';
import { BackupSectionChecklist } from './BackupSectionChecklist';

export interface BackupImportCardProps {
  onImported: () => Promise<void>;
  currentGlobalProxyUrl?: string | null;
  currentGlobalProxyUnhealthy?: boolean;
}

export function BackupImportCard({
  onImported,
  currentGlobalProxyUrl,
  currentGlobalProxyUnhealthy = false,
}: BackupImportCardProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewInFlightRef = useRef(false);
  const startImportInFlightRef = useRef(false);
  const previewSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const importModeRef = useRef<BackupImportMode>('merge');
  const userTouchedProxyReconfigRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewSeqRef.current += 1;
    };
  }, []);

  const [fileName, setFileName] = useState<string | null>(null);
  const [rawPayload, setRawPayload] = useState<string | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [passphraseDialogOpen, setPassphraseDialogOpen] = useState(false);
  const [passphraseDialogError, setPassphraseDialogError] = useState<string | null>(null);
  const [preview, setPreview] = useState<BackupPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [importSelected, setImportSelected] = useState<Set<BackupSectionId>>(() => new Set());
  const [importMode, setImportMode] = useState<BackupImportMode>('merge');
  const [backupProxyChecking, setBackupProxyChecking] = useState(false);
  const [backupProxyStatus, setBackupProxyStatus] = useState<BackupProxyTestResponse | null>(null);
  const [proxyReconfigEnabled, setProxyReconfigEnabled] = useState(false);
  const [importGlobalProxyUrl, setImportGlobalProxyUrl] = useState('');
  const [normalizeCustomProxies, setNormalizeCustomProxies] = useState(true);
  const [importResult, setImportResult] = useState<BackupImportResponse | null>(null);
  const [dragging, setDragging] = useState(false);

  const proxyProbe = useProxyProbe({ probeFn: (url) => api.backup.testProxy(url) });
  const resetProxyProbe = proxyProbe.reset;

  const effectiveCurrentProxy =
    currentGlobalProxyUrl ?? preview?.proxySummary?.currentGlobalProxyUrl ?? null;
  const keepCurrentProxyInMerge = shouldKeepCurrentProxyOnMerge({
    mode: importMode,
    backupProxyOk: backupProxyStatus ? backupProxyStatus.ok : null,
    currentGlobalProxyUrl: effectiveCurrentProxy,
    currentGlobalProxyUnhealthy,
  });

  const importSubmission = useFormSubmission<[], void>({
    allowCleanSubmit: true,
    onSubmit: async () => {
      if (!rawPayload || importSelected.size === 0) return;
      setPreviewError(null);
      const trimmedProxy = importGlobalProxyUrl.trim();
      const proxyOverride = proxyReconfigEnabled
        ? {
            globalProxyUrl: trimmedProxy.length > 0 ? trimmedProxy : null,
            normalizeCustomToGlobal: normalizeCustomProxies,
          }
        : keepCurrentProxyInMerge
          ? {
              keepCurrentGlobal: true,
              normalizeCustomToGlobal: false,
            }
          : undefined;
      const result = await api.backup.importBackup({
        payload: rawPayload,
        sections: [...importSelected],
        mode: importMode,
        ...(importPassphrase ? { passphrase: importPassphrase } : {}),
        ...(proxyOverride ? { proxyOverride } : {}),
      });
      setImportResult(result);
      toast.notify({
        tone: result.restartRequired ? 'warning' : 'success',
        title: t('hub.backup.importSuccess'),
      });
      await onImported();
    },
    onError: (err) => {
      const msg = errorMessage(err);
      setPreviewError(msg);
      return msg;
    },
  });
  const importing = importSubmission.submitting;

  const replaceConfirm = useConfirmAction<true>({
    closeOnError: true,
    onConfirm: async () => {
      await importSubmission.submit();
    },
  });

  const proxyFailConfirm = useConfirmAction<true>({
    closeOnError: true,
    onConfirm: async () => {
      if (importMode === 'replace') {
        replaceConfirm.request(true);
        return;
      }
      await importSubmission.submit();
    },
  });

  const toggleImport = (id: BackupSectionId, checked: boolean) => {
    setImportSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const clearImportFile = useCallback(() => {
    previewSeqRef.current += 1;
    previewInFlightRef.current = false;
    setPreviewLoading(false);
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
    userTouchedProxyReconfigRef.current = false;
    setProxyReconfigEnabled(false);
    setImportGlobalProxyUrl('');
    setNormalizeCustomProxies(true);
    resetProxyProbe();
    proxyFailConfirm.cancel();
    replaceConfirm.cancel();
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [proxyFailConfirm, replaceConfirm, resetProxyProbe]);

  const runPreview = useCallback(
    async (payload: string, passphrase?: string, fromDialog = false) => {
      if (previewInFlightRef.current) return;
      const seq = ++previewSeqRef.current;
      previewInFlightRef.current = true;
      setPreviewLoading(true);
      setPreviewError(null);
      setPassphraseDialogError(null);
      setImportResult(null);
      try {
        const result = await api.backup.previewBackup(payload, passphrase);
        if (!mountedRef.current || previewSeqRef.current !== seq) return;
        setPreview(result);
        setPassphraseDialogOpen(false);
        setPassphraseDialogError(null);
        setImportSelected(
          new Set(result.sections.filter((section) => section.compatible).map((s) => s.id)),
        );
        setImportGlobalProxyUrl('');
        setNormalizeCustomProxies(true);
        resetProxyProbe();
        userTouchedProxyReconfigRef.current = false;
        setProxyReconfigEnabled(false);
        setBackupProxyStatus(null);
        const shouldAutoReconfig = (probeOk: boolean): boolean =>
          !probeOk &&
          !shouldKeepCurrentProxyOnMerge({
            mode: importModeRef.current,
            backupProxyOk: probeOk,
            currentGlobalProxyUrl:
              currentGlobalProxyUrl ?? result.proxySummary?.currentGlobalProxyUrl ?? null,
            currentGlobalProxyUnhealthy,
          });
        if (result.proxySummary?.globalProxyUrl) {
          setBackupProxyChecking(true);
          void api.backup
            .testBackupProxy(payload, passphrase)
            .then((probe) => {
              if (!mountedRef.current || previewSeqRef.current !== seq) return;
              setBackupProxyStatus(probe);
              if (!userTouchedProxyReconfigRef.current) {
                setProxyReconfigEnabled(shouldAutoReconfig(probe.ok));
              }
            })
            .catch((probeErr: unknown) => {
              if (!mountedRef.current || previewSeqRef.current !== seq) return;
              setBackupProxyStatus({
                ok: false,
                proxyUrl: result.proxySummary?.globalProxyUrl ?? '',
                reachable: false,
                latencyMs: 0,
                error: errorMessage(probeErr),
              });
              if (!userTouchedProxyReconfigRef.current) {
                setProxyReconfigEnabled(shouldAutoReconfig(false));
              }
            })
            .finally(() => {
              if (mountedRef.current && previewSeqRef.current === seq)
                setBackupProxyChecking(false);
            });
        } else {
          setBackupProxyChecking(false);
        }
      } catch (err) {
        if (!mountedRef.current || previewSeqRef.current !== seq) return;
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
          const message = errorMessage(err);
          if (fromDialog) {
            setPassphraseDialogError(message);
          } else {
            setPassphraseDialogOpen(false);
            setPreviewError(message);
          }
        }
      } finally {
        if (previewSeqRef.current === seq) {
          previewInFlightRef.current = false;
          if (mountedRef.current) setPreviewLoading(false);
        }
      }
    },
    [currentGlobalProxyUnhealthy, currentGlobalProxyUrl, resetProxyProbe, t],
  );

  const loadBackupFile = async (file: File) => {
    const seq = ++previewSeqRef.current;
    previewInFlightRef.current = false;
    setPreviewLoading(false);
    setBackupProxyChecking(false);
    setBackupProxyStatus(null);
    resetProxyProbe();
    const text = await file.text();
    if (!mountedRef.current || previewSeqRef.current !== seq) return;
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

  const onClickImport = async () => {
    if (startImportInFlightRef.current || importSubmission.isInFlight()) return;
    if (importSelected.size === 0) {
      setPreviewError(t('hub.backup.importEmptySelection'));
      return;
    }
    startImportInFlightRef.current = true;
    try {
      const trimmedProxy = importGlobalProxyUrl.trim();
      if (proxyReconfigEnabled && trimmedProxy.length > 0) {
        const cachedOk = proxyProbe.resultFor(trimmedProxy)?.ok === true;
        if (!cachedOk) {
          const result = await proxyProbe.probe(trimmedProxy);
          if (!mountedRef.current) return;
          if (!result?.ok) {
            proxyFailConfirm.request(true);
            return;
          }
        }
      }
      if (importMode === 'replace') {
        replaceConfirm.request(true);
        return;
      }
      await importSubmission.submit();
    } finally {
      startImportInFlightRef.current = false;
    }
  };

  const activeProxyResult = proxyProbe.resultFor(importGlobalProxyUrl);
  const skipLabel = (reason: BackupCompatibilitySkipReason, detail?: string) =>
    t(`hub.backup.skipReason.${reason}`, { detail: detail ?? '' });
  const warningLabel = (warning: BackupSectionWarning) => t(`hub.backup.warning.${warning}`);

  return (
    <>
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

            <BackupSectionChecklist
              items={preview.sections}
              selected={importSelected}
              onToggle={toggleImport}
              isDisabled={(item) => !item.compatible}
              className="bg-surface"
              renderBadges={(item) =>
                !item.compatible ? (
                  <Badge tone="warning">{t('hub.backup.incompatibleBadge')}</Badge>
                ) : item.warning ? (
                  <Badge tone="warning">{t('hub.backup.warningBadge')}</Badge>
                ) : null
              }
              renderNote={(item) =>
                !item.compatible && item.skipReason ? (
                  <p className="pl-6 text-[11px] text-warning">
                    {skipLabel(item.skipReason, item.skipDetail)}
                  </p>
                ) : item.warning ? (
                  <p className="pl-6 text-[11px] text-warning">{warningLabel(item.warning)}</p>
                ) : null
              }
            />

            <div className="flex flex-col gap-2.5 rounded-md border border-border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5">
                  <Checkbox
                    checked={proxyReconfigEnabled}
                    onCheckedChange={(checked) => {
                      userTouchedProxyReconfigRef.current = true;
                      setProxyReconfigEnabled(checked);
                    }}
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
                    backupProxyStatus.ok || (keepCurrentProxyInMerge && !proxyReconfigEnabled)
                      ? 'text-success'
                      : 'text-warning'
                  }`}
                >
                  {backupProxyStatus.ok
                    ? t('hub.backup.proxy.backupOk', { ms: backupProxyStatus.latencyMs })
                    : keepCurrentProxyInMerge && !proxyReconfigEnabled && effectiveCurrentProxy
                      ? t('hub.backup.proxy.keepCurrent', { url: effectiveCurrentProxy })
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
                            resetProxyProbe();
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
                          loading={proxyProbe.testing}
                          disabled={importGlobalProxyUrl.trim().length === 0}
                          onClick={() => void proxyProbe.probe(importGlobalProxyUrl)}
                        >
                          {t(
                            proxyProbe.testing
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

                  {activeProxyResult ? (
                    <p
                      role="status"
                      className={`text-xs ${activeProxyResult.ok ? 'text-success' : 'text-danger'}`}
                    >
                      {activeProxyResult.ok
                        ? t('hub.backup.proxy.testOk', { ms: activeProxyResult.latencyMs })
                        : t('hub.backup.proxy.testFailed', {
                            error: activeProxyResult.error ?? 'Unknown error',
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
                onValueChange={(value) => {
                  importModeRef.current = value;
                  setImportMode(value);
                  if (
                    !userTouchedProxyReconfigRef.current &&
                    backupProxyStatus &&
                    !backupProxyStatus.ok
                  ) {
                    setProxyReconfigEnabled(
                      !shouldKeepCurrentProxyOnMerge({
                        mode: value,
                        backupProxyOk: backupProxyStatus.ok,
                        currentGlobalProxyUrl: effectiveCurrentProxy,
                        currentGlobalProxyUnhealthy,
                      }),
                    );
                  }
                }}
                aria-label={t('hub.backup.importMode.label')}
              />
            </div>

            <div>
              <Button
                size="sm"
                loading={importing || proxyProbe.testing}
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
        open={proxyFailConfirm.target !== null}
        onOpenChange={(open) => {
          if (!open) proxyFailConfirm.cancel();
        }}
        title={t('hub.backup.proxy.confirmContinueTitle')}
        description={t('hub.backup.proxy.confirmContinueDesc', {
          error: proxyProbe.result?.error ?? 'Unknown error',
        })}
        confirmLabel={t('hub.backup.proxy.confirmContinueAction')}
        variant="danger"
        loading={importing || proxyFailConfirm.busy}
        onConfirm={async () => {
          await proxyFailConfirm.confirm();
        }}
      />

      <ConfirmDialog
        open={replaceConfirm.target !== null}
        onOpenChange={(open) => {
          if (!open) replaceConfirm.cancel();
        }}
        title={t('hub.backup.confirmReplaceTitle')}
        description={t('hub.backup.confirmReplaceDesc')}
        variant="danger"
        loading={importing || replaceConfirm.busy}
        onConfirm={async () => {
          await replaceConfirm.confirm();
        }}
      />
    </>
  );
}
