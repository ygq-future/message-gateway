import { useState } from 'react';
import type { AdminSource } from '@mg/shared/contracts';
import { Button, CodeBlock, FormField, Input, Select, Textarea, useI18n } from '@mg/ui';
import { ChevronDown, Info, QrCode } from 'lucide-react';
import { AdapterSection } from './AdapterSection';
import { AuthSection } from './AuthSection';
import { sourceFormat, type SourceDraft } from './model';

export function WebhookSettings({
  draft,
  patch,
  source,
  hookUrl,
  openAdvanced = false,
  setKeyTouched,
  followNameKey,
  regenerateKey,
  setQrOpen,
}: {
  draft: SourceDraft;
  patch: (data: Partial<SourceDraft>) => void;
  source: AdminSource | null;
  hookUrl: string;
  openAdvanced?: boolean;
  setKeyTouched: (value: boolean) => void;
  followNameKey: () => void;
  regenerateKey: () => void;
  setQrOpen: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [advancedOpen, setAdvancedOpen] = useState(openAdvanced);
  const patchHmac = (data: Partial<SourceDraft['hmac']>) =>
    patch({ hmac: { ...draft.hmac, ...data } });
  const patchMapping = (data: Partial<SourceDraft['mapping']>) =>
    patch({ mapping: { ...draft.mapping, ...data } });
  return (
    <>
      <section className="flex flex-col gap-3">
        <AdapterSection draft={draft} patch={patch} patchMapping={patchMapping} hookUrl={hookUrl} />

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
          <div
            role="note"
            className="flex items-start gap-2 rounded-md border border-info/30 bg-info-soft/50 px-3 py-2 text-xs text-fg"
          >
            <Info className="mt-0.5 size-3.5 shrink-0 text-info" aria-hidden="true" />
            <p className="leading-relaxed">
              {t(
                !source || !source.hasAuthSecret
                  ? 'hub.sources.shoutrrr.create'
                  : sourceFormat(source) === 'shoutrrr'
                    ? 'hub.sources.shoutrrr.edit'
                    : 'hub.sources.shoutrrr.convert',
              )}
            </p>
          </div>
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

      <details
        open={advancedOpen || undefined}
        onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        className="group/advanced rounded-lg border border-border bg-subtle/40"
      >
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
              hint={
                source
                  ? t(
                      draft.adapterType === 'shoutrrr'
                        ? 'hub.sources.field.keyEditHintShoutrrr'
                        : 'hub.sources.field.keyEditHint',
                    )
                  : t('hub.sources.field.keyAuto')
              }
              required
            >
              {({ id }) => (
                <div className="flex items-center gap-2">
                  <Input
                    id={id}
                    value={draft.key}
                    mono
                    className="min-w-0 flex-1"
                    onChange={(event) => {
                      setKeyTouched(true);
                      patch({ key: event.target.value });
                    }}
                    placeholder={t('hub.sources.field.keyPlaceholder')}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={!draft.name.trim()}
                    onClick={followNameKey}
                  >
                    {t('hub.sources.field.followName')}
                  </Button>
                  {!source ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={regenerateKey}
                    >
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
        </div>
      </details>
    </>
  );
}
