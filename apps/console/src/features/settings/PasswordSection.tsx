import { MIN_ADMIN_PASSWORD_LENGTH } from '@mg/shared/defaults';
import { Button, FormField, SecretInput, useFormSubmission, useI18n, useToast } from '@mg/ui';
import { KeyRound } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { api } from '../../api';

export function PasswordSection() {
  const { t } = useI18n();
  const toast = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const passwordForm = useFormSubmission<[], void>({
    allowCleanSubmit: true,
    onSubmit: async () => {
      if (newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
        passwordForm.setError(
          t('common.auth.passwordTooShort', { minLength: MIN_ADMIN_PASSWORD_LENGTH }),
        );
        return;
      }
      if (newPassword !== confirmPassword) {
        passwordForm.setError(t('common.auth.passwordMismatch'));
        return;
      }
      await api.auth.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.notify({ tone: 'success', title: t('hub.settings.passwordChanged') });
    },
  });

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void passwordForm.submit();
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <KeyRound className="size-4 text-fg-muted" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-fg">{t('hub.settings.securityTitle')}</h2>
      </div>
      <p className="text-xs text-fg-muted">{t('hub.settings.securityDesc')}</p>
      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        <FormField label={t('hub.settings.currentPassword')} required>
          {({ id }) => (
            <SecretInput
              id={id}
              allowPasswordManager
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          )}
        </FormField>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('hub.settings.newPassword')} required>
            {({ id }) => (
              <SecretInput
                id={id}
                allowPasswordManager
                autoComplete="new-password"
                value={newPassword}
                minLength={MIN_ADMIN_PASSWORD_LENGTH}
                onChange={(event) => setNewPassword(event.target.value)}
              />
            )}
          </FormField>
          <FormField label={t('hub.settings.confirmPassword')} required>
            {({ id }) => (
              <SecretInput
                id={id}
                allowPasswordManager
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            )}
          </FormField>
        </div>
        {passwordForm.error ? (
          <p role="alert" className="text-xs text-danger">
            {passwordForm.error}
          </p>
        ) : null}
        <div>
          <Button type="submit" size="sm" loading={passwordForm.submitting}>
            {t('hub.settings.changePassword')}
          </Button>
        </div>
      </form>
    </section>
  );
}
