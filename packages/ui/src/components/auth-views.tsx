import { MIN_ADMIN_PASSWORD_LENGTH } from '@mg/shared/defaults';
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { AutoHeight } from './motion';
import { cn } from '../cn';
import { LocaleToggle, useI18n } from '../i18n';
import { ThemeToggle } from '../theme';
import { Button, FormField, Input, SecretInput } from './forms';

export function SessionLoader<T>({
  load,
  onLoaded,
}: {
  load: () => Promise<T>;
  onLoaded: (status: T) => void;
}) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void load().then(
      (status) => {
        if (active) onLoaded(status);
      },
      () => {
        if (!active) return;
        setFailed(true);
        timer = setTimeout(() => setAttempt((n) => n + 1), Math.min(1000 * 2 ** attempt, 15000));
      },
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attempt, load, onLoaded]);
  return (
    <main className="flex min-h-dvh items-center justify-center gap-3 bg-canvas p-6 text-sm text-fg-muted">
      <span role="status" className="mg-fade inline-flex items-center gap-2">
        <Loader2 aria-hidden="true" className="mg-motion-spin size-4" />
        {t(failed ? 'common.status.reconnecting' : 'common.status.loading')}
      </span>
      {failed && (
        <Button
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          {t('common.action.retry')}
        </Button>
      )}
    </main>
  );
}

interface AuthShellProps {
  serviceName: string;
  serviceIcon?: ReactNode;
  version: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
}

function AuthShell({
  serviceName,
  serviceIcon,
  version,
  title,
  subtitle,
  children,
  className,
}: AuthShellProps) {
  const { t } = useI18n();

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-fg">
      <header className="flex h-12 items-center justify-between px-4">
        <span className="font-mono text-xs text-fg-subtle tabular-nums">
          {t('common.app.brand')} · {t('common.app.version', { version })}
        </span>
        <div className="flex items-center gap-1.5">
          <LocaleToggle variant="compact" />
          <ThemeToggle variant="compact" />
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-8">
        <section
          className={cn(
            'mg-enter w-full max-w-sm rounded-lg border border-border bg-surface p-5',
            className,
          )}
        >
          <div className="mb-4 flex items-center gap-2.5">
            <span
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-subtle text-accent"
              aria-hidden="true"
            >
              {serviceIcon ?? <ShieldCheck className="size-4" />}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-fg-muted">{serviceName}</p>
              <h1 className="truncate text-base font-semibold tracking-tight text-fg">{title}</h1>
            </div>
          </div>
          {subtitle ? (
            <p className="mb-4 text-xs leading-relaxed text-fg-muted">{subtitle}</p>
          ) : null}
          <AutoHeight>{children}</AutoHeight>
        </section>
      </main>
    </div>
  );
}

export interface LoginViewProps {
  serviceName: string;
  serviceIcon?: ReactNode;
  version: string;
  onSubmit: (password: string) => void | Promise<void>;
  mfaRequired?: boolean;
  onVerifyMfa?: (code: string) => void | Promise<void>;
  onCancelMfa?: () => void;
  error?: string | null;
  loading?: boolean;
}

export function LoginView({
  serviceName,
  serviceIcon,
  version,
  onSubmit,
  mfaRequired = false,
  onVerifyMfa,
  onCancelMfa,
  error: externalError,
  loading = false,
}: LoginViewProps) {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mfaInputRef = useRef<HTMLInputElement | null>(null);
  const inFlightRef = useRef(false);

  const displayError = localError ?? externalError ?? undefined;

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || inFlightRef.current) return;
    if (!password.trim()) {
      setLocalError(t('common.auth.passwordRequired'));
      inputRef.current?.focus();
      return;
    }
    setLocalError(null);
    inFlightRef.current = true;
    try {
      await onSubmit(password);
    } finally {
      inFlightRef.current = false;
    }
  }

  async function handleMfaSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || inFlightRef.current) return;
    if (!mfaCode.trim()) {
      setLocalError(t('common.auth.mfaCodeRequired'));
      mfaInputRef.current?.focus();
      return;
    }
    setLocalError(null);
    inFlightRef.current = true;
    try {
      await onVerifyMfa?.(mfaCode.trim());
    } finally {
      inFlightRef.current = false;
    }
  }

  if (mfaRequired && onVerifyMfa) {
    return (
      <AuthShell
        serviceName={serviceName}
        serviceIcon={serviceIcon}
        version={version}
        title={t('common.auth.mfaTitle')}
      >
        <form
          method="post"
          noValidate
          onSubmit={(event) => {
            void handleMfaSubmit(event);
          }}
          className="flex flex-col gap-4"
        >
          <FormField
            label={t(useRecovery ? 'common.auth.mfaRecoveryLabel' : 'common.auth.mfaCodeLabel')}
            error={displayError}
            required
          >
            {({ id, describedBy, invalid }) => (
              <Input
                ref={mfaInputRef}
                id={id}
                name="code"
                type="text"
                inputMode={useRecovery ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                enterKeyHint="done"
                autoFocus
                mono
                value={mfaCode}
                invalid={invalid}
                aria-describedby={describedBy}
                placeholder={t(
                  useRecovery
                    ? 'common.auth.mfaRecoveryPlaceholder'
                    : 'common.auth.mfaCodePlaceholder',
                )}
                onChange={(event) => {
                  setMfaCode(event.target.value);
                  if (localError) setLocalError(null);
                }}
                required
              />
            )}
          </FormField>

          <Button type="submit" variant="primary" loading={loading} className="w-full">
            {t('common.auth.mfaVerifySubmit')}
          </Button>

          <div className="flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              className="text-fg-muted transition-colors hover:text-fg"
              onClick={() => {
                setUseRecovery((prev) => !prev);
                setMfaCode('');
                setLocalError(null);
              }}
            >
              {t(useRecovery ? 'common.auth.mfaUseTotp' : 'common.auth.mfaUseRecovery')}
            </button>
            {onCancelMfa ? (
              <button
                type="button"
                className="text-fg-muted transition-colors hover:text-fg"
                onClick={() => {
                  setMfaCode('');
                  setUseRecovery(false);
                  setLocalError(null);
                  onCancelMfa();
                }}
              >
                {t('common.auth.mfaBackToLogin')}
              </button>
            ) : null}
          </div>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      serviceName={serviceName}
      serviceIcon={serviceIcon}
      version={version}
      title={t('common.auth.loginTitle')}
    >
      <form
        method="post"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="flex flex-col gap-4"
      >
        <FormField label={t('common.auth.passwordLabel')} error={displayError} required>
          {({ id, describedBy, invalid }) => (
            <SecretInput
              ref={inputRef}
              id={id}
              name="password"
              allowPasswordManager
              autoComplete="current-password"
              enterKeyHint="done"
              value={password}
              invalid={invalid}
              aria-describedby={describedBy}
              placeholder={t('common.auth.passwordPlaceholder')}
              onChange={(event) => {
                setPassword(event.target.value);
                if (localError) setLocalError(null);
              }}
              required
            />
          )}
        </FormField>

        <Button type="submit" variant="primary" loading={loading} className="w-full">
          {t('common.auth.loginSubmit')}
        </Button>
      </form>
    </AuthShell>
  );
}

export interface FirstRunSetupViewProps {
  serviceName: string;
  serviceIcon?: ReactNode;
  version: string;
  minLength?: number;
  onSubmit: (password: string) => void | Promise<void>;
  error?: string | null;
  loading?: boolean;
}

export function FirstRunSetupView({
  serviceName,
  serviceIcon,
  version,
  minLength = MIN_ADMIN_PASSWORD_LENGTH,
  onSubmit,
  error: externalError,
  loading = false,
}: FirstRunSetupViewProps) {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLInputElement | null>(null);
  const inFlightRef = useRef(false);

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || inFlightRef.current) return;
    if (password.length < minLength) {
      setFieldErrors({ password: t('common.auth.passwordTooShort', { minLength }) });
      passwordRef.current?.focus();
      return;
    }
    if (password !== confirm) {
      setFieldErrors({ confirm: t('common.auth.passwordMismatch') });
      confirmRef.current?.focus();
      return;
    }
    setFieldErrors({});
    inFlightRef.current = true;
    try {
      await onSubmit(password);
    } finally {
      inFlightRef.current = false;
    }
  }

  return (
    <AuthShell
      serviceName={serviceName}
      serviceIcon={serviceIcon}
      version={version}
      title={t('common.auth.setupTitle')}
      subtitle={t('common.auth.setupSubtitle', { minLength })}
    >
      <form
        method="post"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="flex flex-col gap-3.5"
      >
        <FormField label={t('common.auth.newPasswordLabel')} error={fieldErrors.password} required>
          {({ id, describedBy, invalid }) => (
            <SecretInput
              ref={passwordRef}
              id={id}
              name="new-password"
              allowPasswordManager
              autoComplete="new-password"
              enterKeyHint="next"
              minLength={minLength}
              value={password}
              invalid={invalid}
              aria-describedby={describedBy}
              onChange={(event) => {
                setPassword(event.target.value);
                if (fieldErrors.password) setFieldErrors({});
              }}
              required
            />
          )}
        </FormField>

        <FormField
          label={t('common.auth.confirmPasswordLabel')}
          error={fieldErrors.confirm ?? externalError ?? undefined}
          required
        >
          {({ id, describedBy, invalid }) => (
            <SecretInput
              ref={confirmRef}
              id={id}
              name="confirm-password"
              allowPasswordManager
              autoComplete="new-password"
              enterKeyHint="done"
              minLength={minLength}
              value={confirm}
              invalid={invalid}
              aria-describedby={describedBy}
              onChange={(event) => {
                setConfirm(event.target.value);
                if (fieldErrors.confirm) setFieldErrors({});
              }}
              required
            />
          )}
        </FormField>

        <Button type="submit" variant="primary" loading={loading} className="mt-1 w-full">
          {t('common.auth.setupSubmit')}
        </Button>
      </form>
    </AuthShell>
  );
}
