import { CodeBlock, FormField, Input, Select, useI18n, type SelectOption } from '@mg/ui';
import type { SourceAdapterType } from '../../api';
import { ANDROID_SAMPLE, type SourceDraft } from './model';

export interface AdapterSectionProps {
  draft: SourceDraft;
  patch: (next: Partial<SourceDraft>) => void;
  patchMapping: (next: Partial<SourceDraft['mapping']>) => void;
  hookUrl: string;
}

export function AdapterSection({ draft, patch, patchMapping, hookUrl }: AdapterSectionProps) {
  const { t } = useI18n();
  const adapterOptions: SelectOption<SourceAdapterType>[] = [
    { value: 'android_income_sms_gateway_webhook', label: t('hub.sources.adapter.android') },
    { value: 'generic_json', label: t('hub.sources.adapter.genericJson') },
    { value: 'generic_form', label: t('hub.sources.adapter.genericForm') },
    { value: 'generic_text', label: t('hub.sources.adapter.genericText') },
  ];
  const showMapping = draft.adapterType === 'generic_json' || draft.adapterType === 'generic_form';

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
      <FormField label={t('hub.sources.field.adapter')} hint={t('hub.sources.field.adapterHint')}>
        {({ id }) => (
          <Select
            id={id}
            value={draft.adapterType}
            options={adapterOptions}
            onValueChange={(value) => patch({ adapterType: value })}
          />
        )}
      </FormField>

      {draft.adapterType === 'android_income_sms_gateway_webhook' ? (
        <CodeBlock
          label={t('hub.sources.guide.title')}
          code={t('hub.sources.guide.android', { url: hookUrl, sample: ANDROID_SAMPLE })}
          language="text"
        />
      ) : null}

      {showMapping ? (
        <div className="flex flex-col gap-3 border-t border-border/70 pt-3">
          <div>
            <h3 className="text-sm font-semibold text-fg">{t('hub.sources.mapping.title')}</h3>
            <p className="mt-0.5 text-xs text-fg-muted">{t('hub.sources.mapping.hint')}</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              label={t('hub.sources.mapping.content')}
              htmlFor="source-mapping-content"
              required
            >
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.contentPath}
                  onChange={(event) => patchMapping({ contentPath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.titleField')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.titlePath ?? ''}
                  onChange={(event) => patchMapping({ titlePath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.senderName')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.senderNamePath ?? ''}
                  onChange={(event) => patchMapping({ senderNamePath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.senderAddress')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.senderAddressPath ?? ''}
                  onChange={(event) => patchMapping({ senderAddressPath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.senderPlatformId')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.senderPlatformIdPath ?? ''}
                  onChange={(event) => patchMapping({ senderPlatformIdPath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.occurredAt')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.occurredAtPath ?? ''}
                  onChange={(event) => patchMapping({ occurredAtPath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.tags')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.tagsPath ?? ''}
                  onChange={(event) => patchMapping({ tagsPath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
            <FormField label={t('hub.sources.mapping.metadata')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={draft.mapping.metadataPath ?? ''}
                  onChange={(event) => patchMapping({ metadataPath: event.target.value })}
                  placeholder={t('hub.sources.mapping.placeholder')}
                  className="font-mono"
                />
              )}
            </FormField>
          </div>
        </div>
      ) : null}
    </section>
  );
}
