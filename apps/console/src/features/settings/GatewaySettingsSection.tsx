import type { GatewaySettings } from '@mg/shared/contracts';
import { Button, FormField, Input, useFormSubmission, useI18n, useToast } from '@mg/ui';
import { Network } from 'lucide-react';
import { useState, type SubmitEvent } from 'react';
import { api } from '../../api';

export interface GatewaySettingsSectionProps {
  settings: GatewaySettings | null;
  initialError?: string | null;
  onSettingsChange: (next: GatewaySettings) => void;
}

export function GatewaySettingsSection({
  settings,
  initialError = null,
  onSettingsChange,
}: GatewaySettingsSectionProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [qqLimitDraft, setQqLimitDraft] = useState<string | null>(null);
  const [qqWarningDraft, setQqWarningDraft] = useState<string | null>(null);
  const [httpTimeoutDraft, setHttpTimeoutDraft] = useState<string | null>(null);

  const qqLimit = qqLimitDraft ?? String(settings?.qqDailyQuotaLimit ?? 1000);
  const qqWarning = qqWarningDraft ?? String(settings?.qqDailyQuotaWarningThreshold ?? 800);
  const httpTimeout = httpTimeoutDraft ?? String(settings?.httpTimeoutMs ?? 15000);

  const dirty =
    settings !== null &&
    (qqLimit.trim() !== String(settings.qqDailyQuotaLimit) ||
      qqWarning.trim() !== String(settings.qqDailyQuotaWarningThreshold) ||
      httpTimeout.trim() !== String(settings.httpTimeoutMs));

  const chatForm = useFormSubmission<[], void>({
    isDirty: dirty,
    allowCleanSubmit: false,
    onSubmit: async () => {
      const limit = Number(qqLimit.trim());
      const warning = Number(qqWarning.trim());
      const timeout = Number(httpTimeout.trim());
      if (!Number.isInteger(limit) || !Number.isInteger(warning) || !Number.isInteger(timeout)) {
        chatForm.setError(t('gateway.settings.invalidNumber'));
        return;
      }
      if (warning > limit) {
        chatForm.setError(t('gateway.settings.thresholdError'));
        return;
      }
      const res = await api.chat.updateSettings({
        qqDailyQuotaLimit: limit,
        qqDailyQuotaWarningThreshold: warning,
        httpTimeoutMs: timeout,
      });
      onSettingsChange(res.settings);
      setQqLimitDraft(null);
      setQqWarningDraft(null);
      setHttpTimeoutDraft(null);
      toast.notify({ tone: 'success', title: t('gateway.settings.savedToast') });
    },
  });

  const error = chatForm.error ?? initialError;

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void chatForm.submit();
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center gap-2">
        <Network className="size-4 text-fg-muted" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-fg">{t('gateway.settings.networkSection')}</h2>
      </div>
      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <FormField label={t('gateway.settings.field.qqDailyLimit')} required>
            {({ id }) => (
              <Input
                id={id}
                type="numeric"
                mono
                value={qqLimit}
                onChange={(event) => setQqLimitDraft(event.target.value)}
                disabled={!settings}
              />
            )}
          </FormField>
          <FormField label={t('gateway.settings.field.qqWarningThreshold')} required>
            {({ id }) => (
              <Input
                id={id}
                type="numeric"
                mono
                value={qqWarning}
                onChange={(event) => setQqWarningDraft(event.target.value)}
                disabled={!settings}
              />
            )}
          </FormField>
          <FormField label={t('gateway.settings.field.httpTimeoutMs')} required>
            {({ id }) => (
              <Input
                id={id}
                type="numeric"
                mono
                value={httpTimeout}
                onChange={(event) => setHttpTimeoutDraft(event.target.value)}
                disabled={!settings}
              />
            )}
          </FormField>
        </div>
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        <div>
          <Button
            type="submit"
            size="sm"
            loading={chatForm.submitting}
            disabled={!settings || !chatForm.canSubmit}
          >
            {t('common.action.save')}
          </Button>
        </div>
      </form>
    </section>
  );
}
