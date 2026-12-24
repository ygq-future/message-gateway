import type { TwoFactorSetupResponse, TwoFactorStatus } from '@mg/shared/contracts';
import { api } from '../../api';
import { useRef, useState, type SubmitEvent } from 'react';
import {
  Badge,
  Button,
  ConfirmDialog,
  FormField,
  Input,
  SecretInput,
  useI18n,
  useToast,
} from '@mg/ui';
import { Copy, LogOut, ShieldCheck } from 'lucide-react';
import { IngressQr } from '../network/IngressQr';
import { errorMessage } from '../../shared/error-message';
import { useAsyncResource } from '../../shared/use-async-resource';

type PanelMode = 'idle' | 'setup' | 'disable' | 'regen';

export function TwoFactorSection({ onSignedOutAll }: { onSignedOutAll?: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [mode, setMode] = useState<PanelMode>('idle');
  const [setupData, setSetupData] = useState<TwoFactorSetupResponse | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inFlightRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [logoutAllOpen, setLogoutAllOpen] = useState(false);

  useAsyncResource(() => api.auth.getTwoFactorStatus(), { onSuccess: setStatus });

  const resetForm = () => {
    setMode('idle');
    setSetupData(null);
    setCurrentPassword('');
    setCode('');
    setError(null);
  };

  const handleStartSetup = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.auth.setupTwoFactor(currentPassword);
      setSetupData(res);
      setCode('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleConfirmSetup = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.auth.confirmTwoFactor(code.trim());
      setStatus({
        ok: true,
        enabled: true,
        enabledAt: new Date().toISOString(),
        remainingRecoveryCodes: res.remainingRecoveryCodes,
      });
      setRecoveryCodes(res.recoveryCodes);
      resetForm();
      toast.notify({ tone: 'success', title: t('hub.settings.twoFactor.enabledToast') });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDisable = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      await api.auth.disableTwoFactor(currentPassword, code.trim());
      setStatus({ ok: true, enabled: false, enabledAt: null, remainingRecoveryCodes: 0 });
      setRecoveryCodes(null);
      resetForm();
      toast.notify({ tone: 'success', title: t('hub.settings.twoFactor.disabledToast') });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRegen = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.auth.regenerateRecoveryCodes(currentPassword, code.trim());
      setStatus((prev) =>
        prev ? { ...prev, remainingRecoveryCodes: res.remainingRecoveryCodes } : prev,
      );
      setRecoveryCodes(res.recoveryCodes);
      resetForm();
      toast.notify({ tone: 'success', title: t('hub.settings.twoFactor.regenToast') });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      toast.notify({ tone: 'success', title: t('common.action.copied') });
    });
  };

  const [logoutAllBusy, setLogoutAllBusy] = useState(false);
  const logoutAllInFlightRef = useRef(false);

  const confirmLogoutAll = async () => {
    if (logoutAllInFlightRef.current) return;
    logoutAllInFlightRef.current = true;
    setLogoutAllBusy(true);
    try {
      await api.auth.logoutAll();
      setLogoutAllOpen(false);
      toast.notify({ tone: 'success', title: t('hub.settings.logoutAllDone') });
      onSignedOutAll?.();
    } catch (err) {
      toast.notify({ tone: 'error', title: errorMessage(err) });
    } finally {
      logoutAllInFlightRef.current = false;
      setLogoutAllBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-fg-muted" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-fg">{t('hub.settings.twoFactor.title')}</h2>
          {status ? (
            <Badge tone={status.enabled ? 'success' : 'neutral'}>
              {t(
                status.enabled
                  ? 'hub.settings.twoFactor.enabled'
                  : 'hub.settings.twoFactor.disabled',
              )}
            </Badge>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          leadingIcon={<LogOut className="size-3.5" />}
          onClick={() => setLogoutAllOpen(true)}
        >
          {t('hub.settings.logoutAll')}
        </Button>
      </div>

      {status?.enabled ? (
        <p className="text-xs text-fg-muted">
          {t('hub.settings.twoFactor.recoveryRemaining', {
            count: status.remainingRecoveryCodes,
          })}
        </p>
      ) : null}

      {recoveryCodes ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-subtle p-3">
          <p className="text-xs font-semibold text-fg">
            {t('hub.settings.twoFactor.recoveryTitle')}
          </p>
          <p className="text-xs text-fg-muted">{t('hub.settings.twoFactor.recoveryHint')}</p>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-fg sm:grid-cols-4">
            {recoveryCodes.map((entry) => (
              <span
                key={entry}
                className="rounded border border-border bg-surface px-2 py-1 text-center tabular-nums"
              >
                {entry}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<Copy className="size-3.5" />}
              onClick={() => copyText(recoveryCodes.join('\n'))}
            >
              {t('hub.settings.twoFactor.recoveryCopy')}
            </Button>
            <Button type="button" size="sm" onClick={() => setRecoveryCodes(null)}>
              {t('hub.settings.twoFactor.recoveryDone')}
            </Button>
          </div>
        </div>
      ) : null}

      {mode === 'idle' && status ? (
        <div className="flex flex-wrap gap-2">
          {!status.enabled ? (
            <Button type="button" size="sm" variant="primary" onClick={() => setMode('setup')}>
              {t('hub.settings.twoFactor.enableBtn')}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setError(null);
                  setMode('regen');
                }}
              >
                {t('hub.settings.twoFactor.regenBtn')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setError(null);
                  setMode('disable');
                }}
              >
                {t('hub.settings.twoFactor.disableBtn')}
              </Button>
            </>
          )}
        </div>
      ) : null}

      {mode === 'setup' && !setupData ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void handleStartSetup(event);
          }}
        >
          <FormField label={t('hub.settings.currentPassword')} required>
            {({ id }) => (
              <SecretInput
                id={id}
                allowPasswordManager
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                required
              />
            )}
          </FormField>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="primary" loading={submitting}>
              {t('hub.settings.twoFactor.startSetup')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={resetForm}
            >
              {t('common.action.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {mode === 'setup' && setupData ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void handleConfirmSetup(event);
          }}
        >
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
            <IngressQr value={setupData.otpauthUri} />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="text-xs text-fg-muted">
                {t('hub.settings.twoFactor.secretLabel')}
              </span>
              <div className="flex items-center gap-2">
                <code className="truncate rounded border border-border bg-subtle px-2 py-1 font-mono text-xs text-fg">
                  {setupData.secret}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  leadingIcon={<Copy className="size-3.5" />}
                  onClick={() => copyText(setupData.secret)}
                >
                  {t('common.action.copy')}
                </Button>
              </div>
              <FormField label={t('hub.settings.twoFactor.verifyCode')} required>
                {({ id }) => (
                  <Input
                    id={id}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    mono
                    value={code}
                    placeholder={t('hub.settings.twoFactor.totpPlaceholder')}
                    onChange={(event) => setCode(event.target.value)}
                    required
                  />
                )}
              </FormField>
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="primary" loading={submitting}>
              {t(
                submitting
                  ? 'hub.settings.twoFactor.enabling'
                  : 'hub.settings.twoFactor.confirmEnable',
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={resetForm}
            >
              {t('common.action.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {mode === 'disable' || mode === 'regen' ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            void (mode === 'disable' ? handleDisable(event) : handleRegen(event));
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('hub.settings.currentPassword')} required>
              {({ id }) => (
                <SecretInput
                  id={id}
                  allowPasswordManager
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  required
                />
              )}
            </FormField>
            <FormField label={t('hub.settings.twoFactor.verifyCode')} required>
              {({ id }) => (
                <Input
                  id={id}
                  autoComplete="one-time-code"
                  mono
                  value={code}
                  placeholder={t('hub.settings.twoFactor.verifyPlaceholder')}
                  onChange={(event) => setCode(event.target.value)}
                  required
                />
              )}
            </FormField>
          </div>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              variant={mode === 'disable' ? 'danger' : 'primary'}
              loading={submitting}
            >
              {t(
                mode === 'disable'
                  ? submitting
                    ? 'hub.settings.twoFactor.disabling'
                    : 'hub.settings.twoFactor.confirmDisable'
                  : submitting
                    ? 'hub.settings.twoFactor.regenerating'
                    : 'hub.settings.twoFactor.confirmRegen',
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={resetForm}
            >
              {t('common.action.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={logoutAllOpen}
        onOpenChange={(next) => {
          if (!logoutAllBusy) setLogoutAllOpen(next);
        }}
        loading={logoutAllBusy}
        title={t('hub.settings.logoutAll')}
        description={t('hub.settings.logoutAllConfirm')}
        confirmLabel={t('common.action.confirm')}
        cancelLabel={t('common.action.cancel')}
        onConfirm={() => confirmLogoutAll()}
      />
    </section>
  );
}
