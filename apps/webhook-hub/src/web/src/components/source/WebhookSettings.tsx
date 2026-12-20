import { Button, CodeBlock, FormField, Input, Select, Switch, Textarea, useI18n } from '@mg/ui';
import { ChevronDown, QrCode } from 'lucide-react';
import type { AdminSource, SourceType } from '../../api';
import { AdapterSection } from './AdapterSection';
import { AuthSection } from './AuthSection';
import type { SourceDraft } from './model';

export function WebhookSettings({
  draft,
  patch,
  source,
  hookUrl,
  setKeyTouched,
  regenerateKey,
  setQrOpen,
}: {
  draft: SourceDraft;
  patch: (data: Partial<SourceDraft>) => void;
  source: AdminSource | null;
  hookUrl: string;
  setKeyTouched: (value: boolean) => void;
  regenerateKey: () => void;
  setQrOpen: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const patchHmac = (data: Partial<SourceDraft['hmac']>) =>
    patch({ hmac: { ...draft.hmac, ...data } });
  const patchMapping = (data: Partial<SourceDraft['mapping']>) =>
    patch({ mapping: { ...draft.mapping, ...data } });
  const sourceTypeOptions: Array<{ value: SourceType; label: string }> = [
    { value: 'webhook', label: t('hub.sources.type.webhook') },
    { value: 'sms', label: t('hub.sources.type.sms') },
    { value: 'email', label: t('hub.sources.type.email') },
    { value: 'custom', label: t('hub.sources.type.custom') },
  ];
  return (
    <>
      <section className="flex flex-col gap-3">
        <AdapterSection draft={draft} patch={patch} patchMapping={patchMapping} hookUrl={hookUrl} />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label={t('hub.sources.field.sourceType')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.sourceType}
                options={sourceTypeOptions}
                onValueChange={(value) => patch({ sourceType: value })}
              />
            )}
          </FormField>
          <FormField label={t('hub.sources.field.mode')} hint={t('hub.sources.modeHint')}>
            {({ id }) => (
              <Select
                id={id}
                value={draft.mode}
                options={[
                  { value: 'pipeline', label: t('hub.sources.mode.pipeline') },
                  { value: 'reply', label: t('hub.sources.mode.reply') },
                ]}
                onValueChange={(value) => patch({ mode: value })}
              />
            )}
          </FormField>
        </div>

        {draft.mode === 'reply' ? (
          <section className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-fg">{t('hub.sources.reply.title')}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label={t('hub.sources.reply.status')} htmlFor="source-reply-status">
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.replyStatus}
                    inputMode="numeric"
                    mono
                    onChange={(event) => patch({ replyStatus: event.target.value })}
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.reply.bodyType')}>
                {({ id }) => (
                  <Select
                    id={id}
                    value={draft.replyBodyType}
                    options={[
                      { value: 'json', label: t('hub.sources.reply.bodyType.json') },
                      { value: 'text', label: t('hub.sources.reply.bodyType.text') },
                    ]}
                    onValueChange={(value) => patch({ replyBodyType: value })}
                  />
                )}
              </FormField>
            </div>
            <FormField
              label={t('hub.sources.reply.body')}
              htmlFor="source-reply-body"
              hint={t('hub.sources.reply.bodyHint')}
            >
              {({ id }) => (
                <Textarea
                  id={id}
                  value={draft.replyBody}
                  onChange={(event) => patch({ replyBody: event.target.value })}
                  rows={4}
                  className="min-h-20 font-mono text-xs"
                />
              )}
            </FormField>
          </section>
        ) : null}

        {draft.adapterType === 'shoutrrr' ? (
          <p className="text-xs text-fg-muted">
            {t(source ? 'hub.sources.shoutrrr.edit' : 'hub.sources.shoutrrr.create')}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <CodeBlock
              label={t('hub.sources.guide.urlLabel')}
              code={hookUrl}
              language="url"
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              leadingIcon={<QrCode className="size-3.5" />}
              onClick={() => setQrOpen(true)}
            >
              {t('hub.network.qr')}
            </Button>
          </div>
        )}
      </section>

      <details className="group/advanced rounded-lg border border-border bg-subtle/40">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg select-none [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span>{t('hub.sources.advanced')}</span>
            <span className="ml-2 font-normal text-fg-muted">{t('hub.sources.advancedHint')}</span>
          </span>
          <ChevronDown
            className="size-3.5 shrink-0 text-fg-muted transition-transform group-open/advanced:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        <div className="flex flex-col gap-4 border-t border-border p-3">
          <section className="flex flex-col gap-3">
            <FormField
              label={t('hub.sources.field.key')}
              htmlFor="source-key"
              hint={source ? undefined : t('hub.sources.field.keyAuto')}
              required={!source}
            >
              {({ id }) => (
                <div className="flex items-center gap-2">
                  <Input
                    id={id}
                    value={draft.key}
                    disabled={Boolean(source)}
                    mono
                    onChange={(event) => {
                      setKeyTouched(true);
                      patch({ key: event.target.value });
                    }}
                    placeholder={t('hub.sources.field.keyPlaceholder')}
                  />
                  {!source ? (
                    <Button type="button" size="sm" variant="outline" onClick={regenerateKey}>
                      {t('hub.sources.field.regenerateKey')}
                    </Button>
                  ) : null}
                </div>
              )}
            </FormField>
          </section>

          <AuthSection draft={draft} isEdit={Boolean(source)} patch={patch} patchHmac={patchHmac} />

          <section className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-fg">{t('hub.sources.rate.title')}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label={t('hub.sources.rate.limit')} htmlFor="source-rate-limit">
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.rateLimit}
                    inputMode="numeric"
                    mono
                    onChange={(event) => patch({ rateLimit: event.target.value })}
                  />
                )}
              </FormField>
              <FormField label={t('hub.sources.rate.window')} htmlFor="source-rate-window">
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.rateWindow}
                    inputMode="numeric"
                    mono
                    onChange={(event) => patch({ rateWindow: event.target.value })}
                  />
                )}
              </FormField>
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-fg">{t('hub.sources.dedup.title')}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label={t('hub.sources.dedup.window')} htmlFor="source-dedup-window">
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.dedupWindow}
                    inputMode="numeric"
                    mono
                    onChange={(event) => patch({ dedupWindow: event.target.value })}
                  />
                )}
              </FormField>
              <FormField
                label={t('hub.sources.dedup.header')}
                hint={t('hub.sources.dedup.headerHint')}
              >
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.dedupHeaderName}
                    mono
                    onChange={(event) => patch({ dedupHeaderName: event.target.value })}
                  />
                )}
              </FormField>
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-fg">{t('hub.sources.retain.title')}</h3>
            <Switch
              checked={draft.retainRawPayload}
              onCheckedChange={(checked) => patch({ retainRawPayload: checked })}
              label={t('hub.sources.retain.enabled')}
              description={t('hub.sources.retain.enabledHint')}
            />
            {draft.retainRawPayload ? (
              <FormField label={t('hub.sources.retain.days')} htmlFor="source-retention-days">
                {({ id }) => (
                  <Input
                    id={id}
                    value={draft.rawRetentionDays}
                    inputMode="numeric"
                    mono
                    onChange={(event) => patch({ rawRetentionDays: event.target.value })}
                  />
                )}
              </FormField>
            ) : null}
          </section>
        </div>
      </details>
    </>
  );
}
