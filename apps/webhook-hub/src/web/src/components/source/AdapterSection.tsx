import { CodeBlock, FormField, Input, RadioGroup, useI18n, type RadioOption } from '@mg/ui';
import type { SourceAdapterType } from '../../api';
import { ANDROID_SAMPLE, type SourceDraft } from './model';

export interface AdapterPickerProps {
  value: SourceAdapterType;
  onChange: (value: SourceAdapterType) => void;
}

/** Compact payload-format selector for the primary create flow. */
export function AdapterPicker({ value, onChange }: AdapterPickerProps) {
  const { t } = useI18n();
  const options: RadioOption<SourceAdapterType>[] = [
    { value: 'android_income_sms_gateway_webhook', label: t('hub.sources.format.android') },
    { value: 'generic_json', label: t('hub.sources.format.json') },
    { value: 'generic_form', label: t('hub.sources.format.form') },
    { value: 'generic_text', label: t('hub.sources.format.text') },
  ];
  return (
    <RadioGroup
      value={value}
      options={options}
      aria-label={t('hub.sources.field.format')}
      onValueChange={onChange}
    />
  );
}

export interface AdapterSectionProps {
  draft: SourceDraft;
  patch: (next: Partial<SourceDraft>) => void;
  patchMapping: (next: Partial<SourceDraft['mapping']>) => void;
  hookUrl: string;
}

/** Adapter-specific guide and field mapping, shown in the basic configuration area. */
export function AdapterSection({ draft, patchMapping, hookUrl }: AdapterSectionProps) {
  const { t } = useI18n();
  const showMapping = draft.adapterType === 'generic_json' || draft.adapterType === 'generic_form';
  if (draft.adapterType !== 'android_income_sms_gateway_webhook' && !showMapping) return null;

  return (
    <section className="flex flex-col gap-3">
      {draft.adapterType === 'android_income_sms_gateway_webhook' ? (
        <CodeBlock
          label={t('hub.sources.guide.title')}
          code={t('hub.sources.guide.android', { url: hookUrl, sample: ANDROID_SAMPLE })}
          language="text"
        />
      ) : null}

      {showMapping ? (
        <div className="flex flex-col gap-3">
          <div>
            <h3 className="text-xs font-semibold text-fg">{t('hub.sources.mapping.title')}</h3>
            <p className="mt-0.5 text-[11px] text-fg-muted">{t('hub.sources.mapping.hint')}</p>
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
                  mono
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
                  mono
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
                  mono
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
                  mono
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
                  mono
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
                  mono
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
                  mono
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
                  mono
                />
              )}
            </FormField>
          </div>
        </div>
      ) : null}
    </section>
  );
}
